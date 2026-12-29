package server

import (
	"context"
	"encoding/xml"
	"fmt"
	"math"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/danielgtaylor/huma/v2"
)

// GPX 1.1 export of everything saved in user.sqlite: field waypoints plus the
// waypoints, routes, and tracks inside each stored GPX document. Extension
// elements (cadence, heart rate, and similar) are not carried over.

const gpxExportNamespace = "http://www.topografix.com/GPX/1/1"

type gpxInPoint struct {
	Lat  float64 `xml:"lat,attr"`
	Lon  float64 `xml:"lon,attr"`
	Ele  string  `xml:"ele"`
	Time string  `xml:"time"`
	Name string  `xml:"name"`
	Desc string  `xml:"desc"`
	Type string  `xml:"type"`
}

// elevation returns nil when <ele> is missing or not a finite number. Some
// devices write "--" or nothing, which must not make the track unreadable.
func (p gpxInPoint) elevation() *float64 {
	v, err := strconv.ParseFloat(strings.TrimSpace(p.Ele), 64)
	if err != nil || math.IsNaN(v) || math.IsInf(v, 0) {
		return nil
	}
	return &v
}

type gpxInDoc struct {
	Waypoints []gpxInPoint `xml:"wpt"`
	Routes    []struct {
		Name   string       `xml:"name"`
		Desc   string       `xml:"desc"`
		Points []gpxInPoint `xml:"rtept"`
	} `xml:"rte"`
	Tracks []struct {
		Name     string `xml:"name"`
		Desc     string `xml:"desc"`
		Segments []struct {
			Points []gpxInPoint `xml:"trkpt"`
		} `xml:"trkseg"`
	} `xml:"trk"`
}

type gpxOutPoint struct {
	Lat  string `xml:"lat,attr"`
	Lon  string `xml:"lon,attr"`
	Ele  string `xml:"ele,omitempty"`
	Time string `xml:"time,omitempty"`
	Name string `xml:"name,omitempty"`
	Desc string `xml:"desc,omitempty"`
	Type string `xml:"type,omitempty"`
}

type gpxOutRoute struct {
	Name   string        `xml:"name,omitempty"`
	Desc   string        `xml:"desc,omitempty"`
	Points []gpxOutPoint `xml:"rtept"`
}

type gpxOutSegment struct {
	Points []gpxOutPoint `xml:"trkpt"`
}

type gpxOutTrack struct {
	Name     string          `xml:"name,omitempty"`
	Desc     string          `xml:"desc,omitempty"`
	Segments []gpxOutSegment `xml:"trkseg"`
}

type gpxOutDoc struct {
	XMLName  xml.Name `xml:"gpx"`
	Xmlns    string   `xml:"xmlns,attr"`
	Version  string   `xml:"version,attr"`
	Creator  string   `xml:"creator,attr"`
	Metadata struct {
		Name string `xml:"name"`
		Time string `xml:"time"`
	} `xml:"metadata"`
	Waypoints []gpxOutPoint `xml:"wpt"`
	Routes    []gpxOutRoute `xml:"rte"`
	Tracks    []gpxOutTrack `xml:"trk"`
}

func gpxCoord(v float64) string { return strconv.FormatFloat(v, 'f', -1, 64) }

// sanitizeXMLCommentText ensures text placed inside an XML 1.0 comment never
// contains "--" or ends with "-", which would break XML well-formedness.
func sanitizeXMLCommentText(raw string) string {
	s := strings.NewReplacer("\r", " ", "\n", " ").Replace(strings.TrimSpace(raw))
	for strings.Contains(s, "--") {
		s = strings.ReplaceAll(s, "--", "-")
	}
	return strings.TrimRight(s, "-")
}

// gpxTime keeps only valid dateTime values. GPX times are UTC, so one without
// an offset, which some devices write, is read as UTC.
func gpxTime(raw string) string {
	for _, layout := range []string{time.RFC3339, "2006-01-02T15:04:05"} {
		if t, err := time.Parse(layout, strings.TrimSpace(raw)); err == nil {
			return t.UTC().Format(time.RFC3339Nano)
		}
	}
	return ""
}

func toGPXOutPoint(p gpxInPoint) gpxOutPoint {
	out := gpxOutPoint{Lat: gpxCoord(p.Lat), Lon: gpxCoord(p.Lon), Time: gpxTime(p.Time), Name: p.Name, Desc: p.Desc, Type: p.Type}
	if ele := p.elevation(); ele != nil {
		out.Ele = gpxCoord(*ele)
	}
	return out
}

func toGPXOutPoints(in []gpxInPoint) []gpxOutPoint {
	out := make([]gpxOutPoint, 0, len(in))
	for _, p := range in {
		if !validWGS84Point(p.Lat, p.Lon) {
			continue
		}
		out = append(out, toGPXOutPoint(p))
	}
	return out
}

// buildGPXExport merges saved waypoints and tracks into one GPX 1.1 document.
// A stored track that no longer parses is skipped and listed in the returned
// slice instead of failing the export.
func buildGPXExport(waypoints []UserWaypoint, tracks []UserTrack, now time.Time) (gpxOutDoc, []string) {
	doc := gpxOutDoc{Xmlns: gpxExportNamespace, Version: "1.1", Creator: "Talus"}
	doc.Metadata.Name = "Talus export"
	doc.Metadata.Time = now.UTC().Format(time.RFC3339)
	doc.Waypoints = []gpxOutPoint{}
	doc.Routes = []gpxOutRoute{}
	doc.Tracks = []gpxOutTrack{}
	for _, w := range waypoints {
		if !validWGS84Point(w.Lat, w.Lon) {
			continue
		}
		doc.Waypoints = append(doc.Waypoints, gpxOutPoint{
			Lat: gpxCoord(w.Lat), Lon: gpxCoord(w.Lon), Time: gpxTime(w.CreatedAt), Name: w.Name, Desc: w.Notes, Type: w.Category,
		})
	}
	var skipped []string
	for _, tr := range tracks {
		var in gpxInDoc
		if err := xml.Unmarshal([]byte(tr.GPX), &in); err != nil {
			skipped = append(skipped, tr.ID)
			continue
		}
		doc.Waypoints = append(doc.Waypoints, toGPXOutPoints(in.Waypoints)...)
		for _, r := range in.Routes {
			doc.Routes = append(doc.Routes, gpxOutRoute{Name: r.Name, Desc: r.Desc, Points: toGPXOutPoints(r.Points)})
		}
		for _, t := range in.Tracks {
			out := gpxOutTrack{Name: t.Name, Desc: t.Desc}
			for _, seg := range t.Segments {
				out.Segments = append(out.Segments, gpxOutSegment{Points: toGPXOutPoints(seg.Points)})
			}
			if out.Name == "" {
				out.Name = tr.Name
			}
			doc.Tracks = append(doc.Tracks, out)
		}
	}
	return doc, skipped
}

func reversed[T any](items []T) []T {
	out := make([]T, len(items))
	for i, item := range items {
		out[len(items)-1-i] = item
	}
	return out
}

func registerGPXExportRoute(api huma.API, store *userStore, now func() time.Time) {
	if now == nil {
		now = time.Now
	}
	huma.Get(api, "/api/user/export.gpx", func(ctx context.Context, _ *struct{}) (*huma.StreamResponse, error) {
		waypoints, err := store.listWaypoints(ctx)
		if err != nil {
			return nil, mapUserStoreError(err)
		}
		tracks, err := store.listTracks(ctx)
		if err != nil {
			return nil, mapUserStoreError(err)
		}
		// Lists are newest-first; export chronologically.
		stamp := now().UTC()
		doc, skipped := buildGPXExport(reversed(waypoints), reversed(tracks), stamp)
		payload, err := xml.MarshalIndent(doc, "", "  ")
		if err != nil {
			return nil, huma.Error500InternalServerError("Unable to encode GPX export")
		}
		body := []byte(xml.Header)
		body = append(body, payload...)
		for _, id := range skipped {
			safeID := sanitizeXMLCommentText(id)
			if safeID == "" {
				safeID = "unknown"
			}
			body = append(body, []byte(fmt.Sprintf("\n<!-- skipped unreadable track %s -->", safeID))...)
		}
		body = append(body, '\n')
		return &huma.StreamResponse{
			Body: func(hctx huma.Context) {
				hctx.SetHeader("Content-Type", "application/gpx+xml")
				hctx.SetHeader("Content-Disposition", `attachment; filename="talus-export.gpx"`)
				hctx.SetHeader("Content-Length", strconv.Itoa(len(body)))
				hctx.SetHeader("X-Content-Type-Options", "nosniff")
				hctx.SetHeader("Cache-Control", "no-store")
				hctx.SetStatus(http.StatusOK)
				if hctx.Method() != http.MethodHead {
					_, _ = hctx.BodyWriter().Write(body)
				}
			},
		}, nil
	}, func(op *huma.Operation) {
		op.OperationID = "exportUserGPX"
		op.Summary = "Export saved waypoints and GPX tracks as one GPX 1.1 attachment"
		op.Errors = []int{http.StatusServiceUnavailable}
		op.Responses = map[string]*huma.Response{
			"200": {
				Description: "GPX 1.1 document with every saved waypoint, route, and track",
				Headers: map[string]*huma.Param{
					"Content-Disposition": {Description: `attachment; filename="talus-export.gpx"`, Schema: &huma.Schema{Type: "string"}},
				},
				Content: map[string]*huma.MediaType{
					"application/gpx+xml": {Schema: &huma.Schema{Type: "string"}},
				},
			},
		}
	})
}
