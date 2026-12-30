package server

import (
	"bufio"
	"encoding/json"
	"errors"
	"io"
	"math"
	"strconv"
)

const overlayLimit = 32 << 20

func geometryCoordinateDepth(kind string) (int, bool) {
	switch kind {
	case "Point":
		return 0, true
	case "MultiPoint", "LineString":
		return 1, true
	case "MultiLineString", "Polygon":
		return 2, true
	case "MultiPolygon":
		return 3, true
	default:
		return 0, false
	}
}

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
	decoder := json.NewDecoder(bufio.NewReaderSize(io.NewSectionReader(file, 0, size), 64<<10))
	if err := decoder.Decode(&collection); err != nil {
		return bounds, err
	}
	if decoder.Decode(new(json.RawMessage)) != io.EOF || collection.Type != "FeatureCollection" || len(collection.Features) == 0 {
		return bounds, errors.New("expected one nonempty GeoJSON FeatureCollection")
	}
	located := false
	for _, feature := range collection.Features {
		if feature.Type == "Feature" && feature.Geometry == nil {
			continue // RFC 7946 allows features without a location.
		}
		if feature.Type != "Feature" {
			return bounds, errors.New("unsupported GeoJSON feature")
		}
		located = true
		depth, ok := geometryCoordinateDepth(feature.Geometry.Type)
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

var (
	errInvalidGeoJSONPosition = errors.New("invalid WGS84 GeoJSON position")
	errInvalidGeoJSONArray    = errors.New("empty or invalid GeoJSON coordinate array")
)

func skipJSONWS(data []byte, pos int) int {
	for pos < len(data) {
		switch data[pos] {
		case ' ', '\t', '\r', '\n':
			pos++
		default:
			return pos
		}
	}
	return pos
}

// parseJSONNumber parses one strict RFC 8259 JSON number starting at pos.
func parseJSONNumber(data []byte, pos int) (float64, int, bool) {
	start := pos
	if pos < len(data) && data[pos] == '-' {
		pos++
	}
	if pos >= len(data) {
		return 0, pos, false
	}
	if data[pos] == '0' {
		pos++
		if pos < len(data) && data[pos] >= '0' && data[pos] <= '9' {
			return 0, pos, false
		}
	} else if data[pos] >= '1' && data[pos] <= '9' {
		pos++
		for pos < len(data) && data[pos] >= '0' && data[pos] <= '9' {
			pos++
		}
	} else {
		return 0, pos, false
	}
	if pos < len(data) && data[pos] == '.' {
		pos++
		fracStart := pos
		for pos < len(data) && data[pos] >= '0' && data[pos] <= '9' {
			pos++
		}
		if pos == fracStart {
			return 0, pos, false
		}
	}
	if pos < len(data) && (data[pos] == 'e' || data[pos] == 'E') {
		pos++
		if pos < len(data) && (data[pos] == '+' || data[pos] == '-') {
			pos++
		}
		expStart := pos
		for pos < len(data) && data[pos] >= '0' && data[pos] <= '9' {
			pos++
		}
		if pos == expStart {
			return 0, pos, false
		}
	}
	val, err := strconv.ParseFloat(string(data[start:pos]), 64)
	if err != nil || math.IsNaN(val) || math.IsInf(val, 0) {
		return 0, pos, false
	}
	return val, pos, true
}

// scanGeoJSONCoords parses nested GeoJSON coordinate arrays in a single zero-allocation pass.
func scanGeoJSONCoords(bounds *[4]float64, data []byte, pos, depth int) (int, error) {
	pos = skipJSONWS(data, pos)
	if pos >= len(data) || data[pos] != '[' {
		if depth == 0 {
			return 0, errInvalidGeoJSONPosition
		}
		return 0, errInvalidGeoJSONArray
	}
	pos = skipJSONWS(data, pos+1)
	if depth == 0 {
		lon, nextPos, ok := parseJSONNumber(data, pos)
		if !ok {
			return 0, errInvalidGeoJSONPosition
		}
		pos = skipJSONWS(data, nextPos)
		if pos >= len(data) || data[pos] != ',' {
			return 0, errInvalidGeoJSONPosition
		}
		pos = skipJSONWS(data, pos+1)
		lat, nextPos, ok := parseJSONNumber(data, pos)
		if !ok {
			return 0, errInvalidGeoJSONPosition
		}
		if lon < -180 || lon > 180 || lat < -90 || lat > 90 {
			return 0, errInvalidGeoJSONPosition
		}
		pos = skipJSONWS(data, nextPos)
		for pos < len(data) && data[pos] == ',' {
			pos = skipJSONWS(data, pos+1)
			if pos+4 <= len(data) && data[pos] == 'n' && data[pos+1] == 'u' && data[pos+2] == 'l' && data[pos+3] == 'l' {
				pos += 4
			} else {
				_, nextPos, ok = parseJSONNumber(data, pos)
				if !ok {
					return 0, errInvalidGeoJSONPosition
				}
				pos = nextPos
			}
			pos = skipJSONWS(data, pos)
		}
		if pos >= len(data) || data[pos] != ']' {
			return 0, errInvalidGeoJSONPosition
		}
		bounds[0] = min(bounds[0], lon)
		bounds[1] = min(bounds[1], lat)
		bounds[2] = max(bounds[2], lon)
		bounds[3] = max(bounds[3], lat)
		return pos + 1, nil
	}

	if pos >= len(data) || data[pos] == ']' {
		return 0, errInvalidGeoJSONArray
	}
	for {
		var err error
		pos, err = scanGeoJSONCoords(bounds, data, pos, depth-1)
		if err != nil {
			return 0, err
		}
		pos = skipJSONWS(data, pos)
		if pos >= len(data) {
			return 0, errInvalidGeoJSONArray
		}
		if data[pos] == ',' {
			pos = skipJSONWS(data, pos+1)
			continue
		}
		if data[pos] == ']' {
			return pos + 1, nil
		}
		return 0, errInvalidGeoJSONArray
	}
}

func extendBounds(bounds *[4]float64, coordinates json.RawMessage, depth int) error {
	end, err := scanGeoJSONCoords(bounds, coordinates, 0, depth)
	if err != nil {
		return err
	}
	if skipJSONWS(coordinates, end) != len(coordinates) {
		if depth == 0 {
			return errInvalidGeoJSONPosition
		}
		return errInvalidGeoJSONArray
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
