package server

import (
	"encoding/json"
	"errors"
	"io"
)

const overlayLimit = 32 << 20

// Pilot overlays are small RFC 7946 feature collections. Keep the publisher's
// properties intact and derive coverage from the installed coordinates.
func overlayBounds(file io.ReaderAt, size int64) ([4]float64, error) {
	var collection struct {
		Type     string
		Features []struct {
			Type     string
			Geometry *struct {
				Type        string
				Coordinates json.RawMessage
			}
		}
	}
	bounds := [4]float64{180, 90, -180, -90}
	if size > overlayLimit {
		return bounds, errors.New("GeoJSON overlays are limited to 32 MiB")
	}
	decoder := json.NewDecoder(io.NewSectionReader(file, 0, size))
	if err := decoder.Decode(&collection); err != nil {
		return bounds, err
	}
	if decoder.Decode(new(json.RawMessage)) != io.EOF || collection.Type != "FeatureCollection" || len(collection.Features) == 0 {
		return bounds, errors.New("expected one nonempty GeoJSON FeatureCollection")
	}
	depths := map[string]int{"Point": 0, "MultiPoint": 1, "LineString": 1, "MultiLineString": 2, "Polygon": 2, "MultiPolygon": 3}
	located := false
	for _, feature := range collection.Features {
		if feature.Type == "Feature" && feature.Geometry == nil {
			continue // RFC 7946 allows features without a location.
		}
		if feature.Type != "Feature" {
			return bounds, errors.New("unsupported GeoJSON feature")
		}
		located = true
		depth, ok := depths[feature.Geometry.Type]
		if !ok {
			return bounds, errors.New("unsupported GeoJSON feature geometry")
		}
		if err := extendBounds(&bounds, feature.Geometry.Coordinates, depth); err != nil {
			return bounds, err
		}
	}
	if !located {
		return bounds, errors.New("GeoJSON overlay has no feature with a geometry")
	}
	return bounds, nil
}

func extendBounds(bounds *[4]float64, coordinates json.RawMessage, depth int) error {
	if depth == 0 {
		var point []*float64
		if err := json.Unmarshal(coordinates, &point); err != nil || len(point) < 2 || point[0] == nil || point[1] == nil || !(*point[0] >= -180 && *point[0] <= 180 && *point[1] >= -90 && *point[1] <= 90) {
			return errors.New("invalid WGS84 GeoJSON position")
		}
		bounds[0] = min(bounds[0], *point[0])
		bounds[1] = min(bounds[1], *point[1])
		bounds[2] = max(bounds[2], *point[0])
		bounds[3] = max(bounds[3], *point[1])
		return nil
	}
	var parts []json.RawMessage
	if err := json.Unmarshal(coordinates, &parts); err != nil || len(parts) == 0 {
		return errors.New("empty or invalid GeoJSON coordinate array")
	}
	for _, part := range parts {
		if err := extendBounds(bounds, part, depth-1); err != nil {
			return err
		}
	}
	return nil
}

func (item entry) filename() string {
	if item.Format == "geojson" {
		return "overlay.geojson"
	}
	return "archive.pmtiles"
}

func (item entry) coverage(file io.ReaderAt) ([4]float64, error) {
	if item.Format == "geojson" {
		return overlayBounds(file, item.Bytes)
	}
	return archiveBounds(file, item.Bytes)
}
