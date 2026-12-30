package server

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/danielgtaylor/huma/v2"
)

const (
	maxValhallaResponseBytes = 4 << 20
	valhallaErrDistanceLimit = 154
	valhallaErrNoPath        = 442
	routingTimeoutDetail     = "Local Valhalla routing timed out; try closer stops or retry"
	routingMVUMDisclaimer    = "OpenStreetMap routing does not enforce USFS Motor Vehicle Use Map (MVUM) designations, seasonal open dates, vehicle width/clearance classes, or emergency closures. Verify legal access on MVUM and BLM overlays before travel."
)

type routeWaypoint struct {
	Longitude float64 `json:"longitude" minimum:"-180" maximum:"180" doc:"WGS84 longitude"`
	Latitude  float64 `json:"latitude" minimum:"-90" maximum:"90" doc:"WGS84 latitude"`
	Name      string  `json:"name,omitempty" maxLength:"120" doc:"Optional stop label"`
}

type routeInput struct {
	Body struct {
		Waypoints []routeWaypoint `json:"waypoints" minItems:"2" maxItems:"20" doc:"Ordered WGS84 route stops"`
		Costing   string          `json:"costing,omitempty" default:"auto" enum:"auto,overland_4x4,truck,bicycle,pedestrian" doc:"Valhalla costing profile"`
	}
}

type elevationPoint struct {
	DistanceKm float64 `json:"distanceKm"`
	ElevationM float64 `json:"elevationM"`
}

type routeManeuver struct {
	Instruction     string   `json:"instruction"`
	DistanceKm      float64  `json:"distanceKm"`
	DurationSeconds float64  `json:"durationSeconds"`
	StreetNames     []string `json:"streetNames,omitempty"`
	LegIndex        int      `json:"legIndex" doc:"Zero-based index of the stop-to-stop leg this maneuver belongs to"`
}

type routeGeometry struct {
	Type        string       `json:"type" enum:"LineString"`
	Coordinates [][2]float64 `json:"coordinates"`
}

type routeBody struct {
	Costing          string           `json:"costing"`
	ProfileNote      string           `json:"profileNote"`
	Waypoints        []routeWaypoint  `json:"waypoints"`
	Geometry         routeGeometry    `json:"geometry"`
	Bounds           [4]float64       `json:"bounds" doc:"Bounding box as west, south, east and north longitude and latitude. Longitudes follow the route continuously, so a route that crosses the antimeridian keeps a tight box and its east or west value can pass 180 or -180"`
	DistanceKm       float64          `json:"distanceKm"`
	DistanceMeters   float64          `json:"distanceMeters"`
	DurationSeconds  float64          `json:"durationSeconds"`
	Maneuvers        []routeManeuver  `json:"maneuvers"`
	Legs             []routeLeg       `json:"legs" doc:"Per-leg distance, duration, ascent, and descent between consecutive stops"`
	AscentMeters     float64          `json:"ascentMeters" doc:"Cumulative climb for the whole route in meters (0 when no elevation data is available)"`
	DescentMeters    float64          `json:"descentMeters" doc:"Cumulative descent for the whole route in meters (0 when no elevation data is available)"`
	ElevationProfile []elevationPoint `json:"elevationProfile,omitempty"`
	WithinMapBounds  bool             `json:"withinMapBounds"`
	CoverageWarning  string           `json:"coverageWarning,omitempty"`
	Disclaimer       string           `json:"disclaimer"`
}

type routeResponse struct {
	CacheControl string `header:"Cache-Control"`
	Body         routeBody
}

var costingNotes = map[string]string{
	"auto":         "Standard Valhalla auto costing on OpenStreetMap roads; 4x4 high-clearance difficulty and surface conditions are unmodeled.",
	"overland_4x4": "Valhalla track-preferring 4x4 profile (use_tracks=0.9, use_highways=0.15, unpaved included); obstacle technicality, washouts, water crossings, width/clearance limits, and seasonal USFS MVUM legality are unmodeled.",
	"truck":        "Valhalla truck costing on OpenStreetMap roads; backcountry clearance and bridge weight limits may be incomplete.",
	"bicycle":      "Valhalla bicycle costing on OpenStreetMap roads and trails; verify trail bike/e-bike rules with the managing agency.",
	"pedestrian":   "Valhalla pedestrian costing on OpenStreetMap paths and roads; terrain steepness and snowpack are unmodeled.",
}

type valhallaLocation struct {
	Lat  float64 `json:"lat"`
	Lon  float64 `json:"lon"`
	Type string  `json:"type"`
}

type valhallaDirectionsOptions struct {
	Units string `json:"units"`
}

type valhallaAutoCostingOptions struct {
	UseTracks      float64 `json:"use_tracks"`
	UseHighways    float64 `json:"use_highways"`
	UseTolls       float64 `json:"use_tolls"`
	IncludeUnpaved bool    `json:"include_unpaved"`
	ExcludeUnpaved bool    `json:"exclude_unpaved"`
}

type valhallaCostingOptions struct {
	Auto *valhallaAutoCostingOptions `json:"auto,omitempty"`
}

type valhallaRouteRequest struct {
	Locations         []valhallaLocation        `json:"locations"`
	Costing           string                    `json:"costing"`
	DirectionsOptions valhallaDirectionsOptions `json:"directions_options"`
	CostingOptions    *valhallaCostingOptions   `json:"costing_options,omitempty"`
}

type valhallaLatLon struct {
	Lat float64 `json:"lat"`
	Lon float64 `json:"lon"`
}

type valhallaHeightRequest struct {
	Range bool             `json:"range"`
	Shape []valhallaLatLon `json:"shape"`
}

var overlandValhallaCostingOptions = valhallaCostingOptions{
	Auto: &valhallaAutoCostingOptions{
		UseTracks:      0.9,
		UseHighways:    0.15,
		UseTolls:       0.0,
		IncludeUnpaved: true,
		ExcludeUnpaved: false,
	},
}

func readBoundedResponse(r io.Reader, contentLength, maxBytes int64) ([]byte, bool, error) {
	if contentLength > maxBytes {
		return nil, true, nil
	}
	initCap := 4096
	if contentLength > 0 {
		// +1 lets the trailing EOF read land without triggering slice growth.
		initCap = int(contentLength) + 1
	}
	if int64(initCap) > maxBytes+1 {
		initCap = int(maxBytes + 1)
	}
	b := make([]byte, 0, initCap)
	lr := io.LimitReader(r, maxBytes+1)
	for {
		n, err := lr.Read(b[len(b):cap(b)])
		b = b[:len(b)+n]
		if err != nil {
			if err == io.EOF {
				if int64(len(b)) > maxBytes {
					return nil, true, nil
				}
				return b, false, nil
			}
			return nil, false, err
		}
		if len(b) == cap(b) {
			if int64(len(b)) > maxBytes {
				return nil, true, nil
			}
			newCap := cap(b) * 2
			if int64(newCap) > maxBytes+1 {
				newCap = int(maxBytes + 1)
			}
			grown := make([]byte, len(b), newCap)
			copy(grown, b)
			b = grown
		}
	}
}

func valhallaEndpoints(configured string) (statusURL, routeURL string, err error) {
	statusURL, routeURL, _, err = valhallaServiceURLs(configured)
	return statusURL, routeURL, err
}

func valhallaServiceURLs(configured string) (statusURL, routeURL, heightURL string, err error) {
	if strings.TrimSpace(configured) == "" {
		return "", "", "", errors.New("Valhalla URL is empty")
	}
	parsed, err := url.Parse(configured)
	if err != nil || (parsed.Scheme != "http" && parsed.Scheme != "https") || parsed.Hostname() == "" || parsed.User != nil {
		return "", "", "", errors.New("invalid Valhalla service URL")
	}
	cleanPath := strings.TrimRight(parsed.Path, "/")
	for _, suffix := range [3]string{"/status", "/route", "/height"} {
		if strings.HasSuffix(cleanPath, suffix) {
			cleanPath = strings.TrimSuffix(cleanPath, suffix)
			break
		}
	}
	statusCopy := *parsed
	statusCopy.Path = cleanPath + "/status"
	statusCopy.RawQuery = ""
	statusCopy.Fragment = ""

	routeCopy := *parsed
	routeCopy.Path = cleanPath + "/route"
	routeCopy.RawQuery = ""
	routeCopy.Fragment = ""

	heightCopy := *parsed
	heightCopy.Path = cleanPath + "/height"
	heightCopy.RawQuery = ""
	heightCopy.Fragment = ""
	return statusCopy.String(), routeCopy.String(), heightCopy.String(), nil
}

func registerRouteAPI(api huma.API, root string, services map[string]string, cfg serverConfig) {
	huma.Post(api, "/api/route", func(ctx context.Context, input *routeInput) (*routeResponse, error) {
		configured := cfg.resolveServices(services)["ROUTING"]
		if configured == "" {
			return nil, huma.Error503ServiceUnavailable("Local Valhalla routing is not configured")
		}
		_, routeURL, heightURL, err := valhallaServiceURLs(configured)
		if err != nil {
			return nil, huma.Error503ServiceUnavailable("Local Valhalla routing URL is invalid")
		}

		costing := strings.TrimSpace(input.Body.Costing)
		if costing == "" {
			costing = "auto"
		}
		profileNote, ok := costingNotes[costing]
		if !ok {
			return nil, huma.Error400BadRequest("unsupported costing profile")
		}
		if len(input.Body.Waypoints) < 2 || len(input.Body.Waypoints) > 20 {
			return nil, huma.Error400BadRequest("supply between 2 and 20 waypoints")
		}
		locations := make([]valhallaLocation, 0, len(input.Body.Waypoints))
		for _, wp := range input.Body.Waypoints {
			if math.IsNaN(wp.Longitude) || math.IsInf(wp.Longitude, 0) || math.IsNaN(wp.Latitude) || math.IsInf(wp.Latitude, 0) ||
				wp.Longitude < -180 || wp.Longitude > 180 || wp.Latitude < -90 || wp.Latitude > 90 {
				return nil, huma.Error400BadRequest("waypoints must use finite WGS84 coordinates")
			}
			locations = append(locations, valhallaLocation{Lat: wp.Latitude, Lon: wp.Longitude, Type: "break"})
		}

		routeReq := valhallaRouteRequest{
			Locations:         locations,
			Costing:           costing,
			DirectionsOptions: valhallaDirectionsOptions{Units: "kilometers"},
		}
		if costing == "overland_4x4" {
			routeReq.Costing = "auto"
			routeReq.CostingOptions = &overlandValhallaCostingOptions
		}

		payload, err := json.Marshal(routeReq)
		if err != nil {
			return nil, huma.Error500InternalServerError("failed to encode route request")
		}

		reqCtx, cancel := context.WithTimeout(ctx, 10*time.Second)
		defer cancel()
		req, err := http.NewRequestWithContext(reqCtx, http.MethodPost, routeURL, bytes.NewReader(payload))
		if err != nil {
			return nil, huma.Error503ServiceUnavailable("Local Valhalla routing is unavailable")
		}
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Accept", "application/json")

		resp, err := cfg.httpClient().Do(req)
		if errors.Is(err, context.DeadlineExceeded) {
			return nil, huma.Error503ServiceUnavailable(routingTimeoutDetail)
		}
		if err != nil {
			return nil, huma.Error503ServiceUnavailable("Local Valhalla routing engine is unreachable")
		}
		defer resp.Body.Close()
		rawBody, tooLarge, err := readBoundedResponse(resp.Body, resp.ContentLength, maxValhallaResponseBytes)
		if errors.Is(err, context.DeadlineExceeded) {
			return nil, huma.Error503ServiceUnavailable(routingTimeoutDetail)
		}
		if err != nil || tooLarge {
			return nil, huma.Error502BadGateway("Invalid response from local Valhalla routing engine")
		}

		if resp.StatusCode != http.StatusOK {
			var vErr struct {
				ErrorCode int    `json:"error_code"`
				Error     string `json:"error"`
			}
			_ = json.Unmarshal(rawBody, &vErr)
			detail := strings.TrimSpace(vErr.Error)
			if detail == "" {
				detail = fmt.Sprintf("Valhalla HTTP %d", resp.StatusCode)
			}
			if resp.StatusCode >= 500 || resp.StatusCode == http.StatusTooManyRequests {
				return nil, huma.Error503ServiceUnavailable("Local Valhalla routing engine failed: " + detail)
			}
			switch vErr.ErrorCode {
			case valhallaErrDistanceLimit:
				return nil, huma.Error422UnprocessableEntity("Route is too long for this profile; try closer stops: " + detail)
			case valhallaErrNoPath:
				return nil, huma.Error422UnprocessableEntity("No route found between these stops for this profile: " + detail)
			}
			if isValhallaCoverageError(vErr.ErrorCode, detail) {
				return nil, huma.Error422UnprocessableEntity("Requested waypoints are outside local Valhalla routing coverage: " + detail)
			}
			return nil, huma.Error400BadRequest("Valhalla could not compute route: " + detail)
		}

		var vResp struct {
			Trip struct {
				Summary struct {
					Length float64 `json:"length"`
					Time   float64 `json:"time"`
				} `json:"summary"`
				Legs []struct {
					Summary struct {
						Length float64 `json:"length"`
						Time   float64 `json:"time"`
					} `json:"summary"`
					Shape     string     `json:"shape"`
					Elevation []*float64 `json:"elevation,omitempty"`
					Maneuvers []struct {
						Instruction string   `json:"instruction"`
						Length      float64  `json:"length"`
						Time        float64  `json:"time"`
						StreetNames []string `json:"street_names"`
					} `json:"maneuvers"`
				} `json:"legs"`
			} `json:"trip"`
		}
		if err := json.Unmarshal(rawBody, &vResp); err != nil || len(vResp.Trip.Legs) == 0 {
			return nil, huma.Error502BadGateway("Malformed route payload from local Valhalla engine")
		}

		totalShapeLen := 0
		totalManeuvers := 0
		for _, leg := range vResp.Trip.Legs {
			totalShapeLen += len(leg.Shape)
			totalManeuvers += len(leg.Maneuvers)
		}
		coordinates := make([][2]float64, 0, totalShapeLen/4)
		maneuvers := make([]routeManeuver, 0, totalManeuvers)
		legInputs := make([]routeLegInput, 0, len(vResp.Trip.Legs))
		legEnds := make([]int, 0, len(vResp.Trip.Legs))
		for legIndex, leg := range vResp.Trip.Legs {
			legInput := routeLegInput{LengthKm: leg.Summary.Length, TimeSec: leg.Summary.Time, Elevation: leg.Elevation}
			var decodedCount int
			coordinates, decodedCount, err = decodePolyline6Into(coordinates, leg.Shape, legIndex > 0)
			if err != nil || decodedCount == 0 {
				return nil, huma.Error502BadGateway("Invalid route geometry from local Valhalla engine")
			}
			legEnds = append(legEnds, len(coordinates)-1)
			for _, m := range leg.Maneuvers {
				maneuvers = append(maneuvers, routeManeuver{
					Instruction:     m.Instruction,
					DistanceKm:      m.Length,
					DurationSeconds: m.Time,
					StreetNames:     m.StreetNames,
					LegIndex:        legIndex,
				})
				legInput.ManeuverKm += m.Length
				legInput.ManeuverSec += m.Time
			}
			legInputs = append(legInputs, legInput)
		}
		legs := buildRouteLegs(input.Body.Waypoints, legInputs, vResp.Trip.Summary.Length, vResp.Trip.Summary.Time)
		if len(coordinates) < 2 {
			coordinates = [][2]float64{
				{input.Body.Waypoints[0].Longitude, input.Body.Waypoints[0].Latitude},
				{input.Body.Waypoints[len(input.Body.Waypoints)-1].Longitude, input.Body.Waypoints[len(input.Body.Waypoints)-1].Latitude},
			}
		}
		routeBounds := coordinatesBounds(coordinates)
		elevationProfile := mergeInlineElevation(legs, legInputs)
		var heightDone chan []elevationPoint
		if len(elevationProfile) == 0 && heightURL != "" && len(coordinates) >= 2 {
			distances := distancesAlongRoute(coordinates, legEnds, legs)
			client := cfg.httpClient()
			heightDone = make(chan []elevationPoint, 1)
			go func() {
				heightDone <- fetchValhallaHeightProfile(ctx, client, heightURL, coordinates, distances)
			}()
		}

		withinBounds := true
		coverageWarning := ""
		if coverage := installedCoverage(root, cfg.pack); len(coverage) > 0 {
			if !routeCoveredWithBounds(coordinates, routeBounds, coverage) {
				withinBounds = false
				coverageWarning = "Route extends outside installed basemap coverage; local map tiles end at the coverage boundary."
			}
		} else {
			withinBounds = false
			coverageWarning = "No local basemap is installed to verify map coverage along this route."
		}

		if heightDone != nil {
			elevationProfile = <-heightDone
		}
		totalAscent, totalDescent := annotateLegElevation(legs, elevationProfile)
		disclaimer := routingMVUMDisclaimer
		if costing == "overland_4x4" {
			disclaimer = "High-clearance 4x4 profile favors unpaved OSM tracks (use_tracks=0.9) and does not model technical obstacles, washouts, snowdrifts, width limits, or seasonal USFS MVUM legality. " + routingMVUMDisclaimer
		}

		return &routeResponse{
			CacheControl: "no-store",
			Body: routeBody{
				Costing:          costing,
				ProfileNote:      profileNote,
				Waypoints:        input.Body.Waypoints,
				Geometry:         routeGeometry{Type: "LineString", Coordinates: coordinates},
				Bounds:           routeBounds,
				DistanceKm:       vResp.Trip.Summary.Length,
				DistanceMeters:   math.Round(vResp.Trip.Summary.Length * 1000),
				DurationSeconds:  vResp.Trip.Summary.Time,
				Maneuvers:        maneuvers,
				Legs:             legs,
				AscentMeters:     totalAscent,
				DescentMeters:    totalDescent,
				ElevationProfile: elevationProfile,
				WithinMapBounds:  withinBounds,
				CoverageWarning:  coverageWarning,
				Disclaimer:       disclaimer,
			},
		}, nil
	}, func(operation *huma.Operation) {
		operation.OperationID = "computeRoute"
		operation.Summary = "Compute an offline route through the configured local Valhalla engine"
		operation.Errors = []int{
			http.StatusBadRequest,
			http.StatusUnprocessableEntity,
			http.StatusBadGateway,
			http.StatusServiceUnavailable,
		}
	})
}

func isValhallaCoverageError(code int, detail string) bool {
	switch code {
	case 170, 171, 172, 443, 444:
		return true
	}
	lower := strings.ToLower(detail)
	return containsAny(lower, "suitable edges", "no path", "unconnected", "outside", "island", "exceeds the max distance", "no data found")
}

func nextPolylineDelta(encoded string, index int) (int64, int, error) {
	var result uint64
	var shift uint
	for {
		if index >= len(encoded) {
			return 0, index, errors.New("truncated polyline varint")
		}
		b := int(encoded[index]) - 63
		index++
		if b < 0 {
			return 0, index, errors.New("invalid polyline byte")
		}
		if shift > 60 {
			return 0, index, errors.New("polyline varint overflow")
		}
		result |= uint64(b&0x1f) << shift
		shift += 5
		if b < 0x20 {
			break
		}
	}
	if result&1 != 0 {
		return ^int64(result >> 1), index, nil
	}
	return int64(result >> 1), index, nil
}

// decodePolyline6Into appends decoded precision-6 [lon, lat] pairs directly
// into dst without per-leg intermediate slice copies. When dedupFirst is true,
// the first decoded point is omitted if it equals dst's current last point.
func decodePolyline6Into(dst [][2]float64, encoded string, dedupFirst bool) ([][2]float64, int, error) {
	if encoded == "" {
		return dst, 0, errors.New("empty polyline")
	}
	var lat, lon int64
	index := 0
	decodedCount := 0
	for index < len(encoded) {
		var dLat, dLon int64
		var err error
		dLat, index, err = nextPolylineDelta(encoded, index)
		if err != nil {
			return dst, decodedCount, err
		}
		dLon, index, err = nextPolylineDelta(encoded, index)
		if err != nil {
			return dst, decodedCount, err
		}
		lat += dLat
		lon += dLon
		if lon < -180_000_000 || lon > 180_000_000 || lat < -90_000_000 || lat > 90_000_000 {
			return dst, decodedCount, errors.New("decoded polyline coordinate out of WGS84 bounds")
		}
		pt := [2]float64{float64(lon) / 1e6, float64(lat) / 1e6}
		if decodedCount == 0 && dedupFirst && len(dst) > 0 && dst[len(dst)-1] == pt {
			decodedCount = 1
			continue
		}
		dst = append(dst, pt)
		decodedCount++
	}
	return dst, decodedCount, nil
}

// decodePolyline6 decodes a Valhalla precision-6 encoded polyline into [lon, lat] pairs.
func decodePolyline6(encoded string) ([][2]float64, error) {
	if encoded == "" {
		return nil, errors.New("empty polyline")
	}
	coords := make([][2]float64, 0, len(encoded)/4)
	coords, _, err := decodePolyline6Into(coords, encoded, false)
	if err != nil {
		return nil, err
	}
	return coords, nil
}

// jsRound rounds like JavaScript's Math.round, which breaks ties towards
// positive infinity. The web client unwraps route longitudes with Math.round,
// so the server has to agree with it exactly or the two frames drift apart.
func jsRound(x float64) float64 {
	floor := math.Floor(x)
	if x-floor >= 0.5 {
		return floor + 1
	}
	return floor
}

// unwrapLongitudes keeps a route's longitudes in one continuous frame by
// choosing, for every point, the world copy of its longitude nearest the
// previous point. It mirrors the web client's unwrapPath so the bounds the
// server reports frame the line the client draws.
func unwrapLongitudes(lons []float64) []float64 {
	unwrapped := make([]float64, len(lons))
	previous := 0.0
	for i, lon := range lons {
		if i > 0 {
			lon -= jsRound((lon-previous)/360) * 360
		}
		unwrapped[i] = lon
		previous = lon
	}
	return unwrapped
}

// coordinatesBounds returns the bounding box of a route in the continuous
// longitude frame the route is drawn in, so a route crossing the antimeridian
// keeps a tight box instead of one that spans the whole world.
func coordinatesBounds(coords [][2]float64) [4]float64 {
	if len(coords) == 0 {
		return [4]float64{180, 90, -180, -90}
	}
	previous := coords[0][0]
	bounds := [4]float64{previous, coords[0][1], previous, coords[0][1]}
	for _, pt := range coords[1:] {
		lon := pt[0]
		lon -= jsRound((lon-previous)/360) * 360
		previous = lon
		bounds[0] = min(bounds[0], lon)
		bounds[1] = min(bounds[1], pt[1])
		bounds[2] = max(bounds[2], lon)
		bounds[3] = max(bounds[3], pt[1])
	}
	return bounds
}

func boxContainsBounds(outer, inner [4]float64) bool {
	return inner[0] >= outer[0] && inner[1] >= outer[1] && inner[2] <= outer[2] && inner[3] <= outer[3]
}

func boxContainsPoint(b [4]float64, pt [2]float64) bool {
	return pt[0] >= b[0] && pt[1] >= b[1] && pt[0] <= b[2] && pt[1] <= b[3]
}

// routeCoveredWithBounds checks whether every route coordinate lies inside one
// of the installed basemap boxes. When routeBounds stayed strictly inside
// (-180, 180), no longitude unwrapping occurred, so an O(boxes) whole-box check
// handles single-region routes without scanning every polyline vertex.
func routeCoveredWithBounds(coords [][2]float64, routeBounds [4]float64, boxes [][4]float64) bool {
	if len(coords) == 0 {
		return true
	}
	if len(boxes) == 0 {
		return false
	}
	if routeBounds[0] > -180 && routeBounds[2] < 180 {
		for _, b := range boxes {
			if boxContainsBounds(b, routeBounds) {
				return true
			}
		}
		if len(boxes) == 1 {
			return false
		}
	}
	return routeCovered(coords, boxes)
}

// routeCovered reports whether every route point lies inside one of the boxes.
func routeCovered(coords [][2]float64, boxes [][4]float64) bool {
	if len(coords) == 0 {
		return true
	}
	if len(boxes) == 0 {
		return false
	}
	last := 0
	for _, pt := range coords {
		if boxContainsPoint(boxes[last], pt) {
			continue
		}
		matched := false
		for i, b := range boxes {
			if i != last && boxContainsPoint(b, pt) {
				last = i
				matched = true
				break
			}
		}
		if !matched {
			return false
		}
	}
	return true
}

func extractInlineElevationProfile(totalKm float64, elevations []*float64) []elevationPoint {
	if len(elevations) < 2 {
		return nil
	}
	out := make([]elevationPoint, 0, len(elevations))
	denom := float64(len(elevations) - 1)
	for idx, val := range elevations {
		if val == nil || math.IsNaN(*val) || math.IsInf(*val, 0) {
			continue
		}
		dist := 0.0
		if denom > 0 && totalKm > 0 {
			dist = math.Round((totalKm*float64(idx)/denom)*1000) / 1000
		}
		out = append(out, elevationPoint{
			DistanceKm: dist,
			ElevationM: math.Round(*val*10) / 10,
		})
	}
	if len(out) < 2 {
		return nil
	}
	return out
}

// fetchValhallaHeightProfile samples /height along the route. distances holds
// the route distance in km of every coordinate.
func fetchValhallaHeightProfile(ctx context.Context, client *http.Client, heightURL string, coordinates [][2]float64, distances []float64) []elevationPoint {
	if heightURL == "" || len(coordinates) < 2 {
		return nil
	}
	// Downsample dense route polylines to at most 96 points so /height remains fast and bounded.
	step := 1
	if len(coordinates) > 96 {
		step = (len(coordinates) + 95) / 96
	}
	sampleCap := min(len(coordinates), 97)
	shape := make([]valhallaLatLon, 0, sampleCap)
	sampledKm := make([]float64, 0, sampleCap)
	for i := 0; i < len(coordinates); i += step {
		shape = append(shape, valhallaLatLon{Lat: coordinates[i][1], Lon: coordinates[i][0]})
		sampledKm = append(sampledKm, distances[i])
	}
	last := coordinates[len(coordinates)-1]
	if shape[len(shape)-1].Lat != last[1] || shape[len(shape)-1].Lon != last[0] {
		shape = append(shape, valhallaLatLon{Lat: last[1], Lon: last[0]})
		sampledKm = append(sampledKm, distances[len(distances)-1])
	}

	reqBody, err := json.Marshal(valhallaHeightRequest{
		Range: true,
		Shape: shape,
	})
	if err != nil {
		return nil
	}
	hCtx, cancel := context.WithTimeout(ctx, 2*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(hCtx, http.MethodPost, heightURL, bytes.NewReader(reqBody))
	if err != nil {
		return nil
	}
	req.Header.Set("Content-Type", "application/json")
	resp, err := client.Do(req)
	if err != nil {
		return nil
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil
	}
	raw, tooLarge, err := readBoundedResponse(resp.Body, resp.ContentLength, 512<<10)
	if err != nil || tooLarge {
		return nil
	}
	var parsed struct {
		RangeHeight [][2]*float64 `json:"range_height"`
	}
	if err := json.Unmarshal(raw, &parsed); err != nil || len(parsed.RangeHeight) < 2 {
		return nil
	}
	out := make([]elevationPoint, 0, len(parsed.RangeHeight))
	// Valhalla measures range (in meters) along the downsampled shape, which cuts
	// every bend between samples. Place its one height per point at the distance
	// that point has on the real route.
	onRoute := len(parsed.RangeHeight) == len(sampledKm) && sampledKm[len(sampledKm)-1] > 0
	for i, pair := range parsed.RangeHeight {
		if pair[0] == nil || pair[1] == nil || math.IsNaN(*pair[0]) || math.IsNaN(*pair[1]) {
			continue
		}
		km := *pair[0] / 1000
		if onRoute {
			km = sampledKm[i]
		}
		out = append(out, elevationPoint{
			DistanceKm: math.Round(km*1000) / 1000,
			ElevationM: math.Round(*pair[1]*10) / 10,
		})
	}
	if len(out) < 2 {
		return nil
	}
	return out
}
