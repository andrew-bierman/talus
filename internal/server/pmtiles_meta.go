package server

import (
	"bytes"
	"compress/gzip"
	"encoding/binary"
	"encoding/json"
	"io"
	"os"
	"strings"
	"sync"
)

const (
	maxPMTilesMetadataCompressed   = 1 << 20
	maxPMTilesMetadataUncompressed = 4 << 20
)

var pmtilesGzipReaderPool sync.Pool

type optionalJSONString string

func (s *optionalJSONString) UnmarshalJSON(data []byte) error {
	if len(data) < 2 || data[0] != '"' {
		*s = ""
		return nil
	}
	var decoded string
	if err := json.Unmarshal(data, &decoded); err != nil {
		return err
	}
	*s = optionalJSONString(strings.TrimSpace(decoded))
	return nil
}

type pmtilesMetadataJSON struct {
	Name               optionalJSONString `json:"name"`
	Description        optionalJSONString `json:"description"`
	Type               optionalJSONString `json:"type"`
	Vintage            optionalJSONString `json:"vintage"`
	Date               optionalJSONString `json:"date"`
	OsmosisReplication optionalJSONString `json:"planetiler:osm:osmosisreplicationtime"`
	PlanetilerBuild    optionalJSONString `json:"planetiler:buildtime"`
}

var validTileTypes = map[string]bool{
	"":     true,
	"mvt":  true,
	"png":  true,
	"jpeg": true,
	"webp": true,
	"avif": true,
}

var validRoles = map[string]bool{
	"":                true,
	"basemap":         true,
	"terrain":         true,
	"elevation-dem":   true,
	"contours":        true,
	"imagery":         true,
	"land-management": true,
	"mvum":            true,
	"overlay":         true,
}

func pmtilesTileTypeName(code byte) string {
	switch code {
	case 1:
		return "mvt"
	case 2:
		return "png"
	case 3:
		return "jpeg"
	case 4:
		return "webp"
	case 5:
		return "avif"
	default:
		return ""
	}
}

type pmtilesDetails struct {
	tileType    string
	minZoom     int
	maxZoom     int
	hasZoom     bool
	name        string
	description string
	layerType   string
	vintage     string
}

func inspectPMTiles(file io.ReaderAt, size int64) pmtilesDetails {
	var details pmtilesDetails
	var header [127]byte
	if size < int64(len(header)) {
		return details
	}
	if _, err := file.ReadAt(header[:], 0); err != nil {
		return details
	}
	if string(header[:7]) != "PMTiles" || header[7] != 3 {
		return details
	}
	details.tileType = pmtilesTileTypeName(header[99])
	minZoom := int(header[100])
	maxZoom := int(header[101])
	if maxZoom >= minZoom && (maxZoom > 0 || details.tileType != "") {
		details.minZoom = minZoom
		details.maxZoom = maxZoom
		details.hasZoom = true
	}

	metaOffset := binary.LittleEndian.Uint64(header[24:32])
	metaLength := binary.LittleEndian.Uint64(header[32:40])
	if metaLength == 0 || metaLength > maxPMTilesMetadataCompressed || metaOffset < 127 || metaOffset > uint64(size) || metaLength > uint64(size)-metaOffset {
		return details
	}
	section := io.NewSectionReader(file, int64(metaOffset), int64(metaLength))
	var raw []byte
	switch header[97] {
	case 1:
		raw = make([]byte, metaLength)
		if _, err := io.ReadFull(section, raw); err != nil {
			return details
		}
	case 2:
		var gz *gzip.Reader
		if pooled := pmtilesGzipReaderPool.Get(); pooled != nil {
			gz = pooled.(*gzip.Reader)
			if err := gz.Reset(section); err != nil {
				return details
			}
		} else {
			var err error
			gz, err = gzip.NewReader(section)
			if err != nil {
				return details
			}
		}
		defer func() {
			_ = gz.Close()
			pmtilesGzipReaderPool.Put(gz)
		}()
		var buf bytes.Buffer
		buf.Grow(min(int(metaLength)*4, maxPMTilesMetadataUncompressed))
		if _, err := io.Copy(&buf, io.LimitReader(gz, maxPMTilesMetadataUncompressed)); err != nil {
			return details
		}
		raw = buf.Bytes()
	default:
		return details
	}
	var metadata pmtilesMetadataJSON
	if err := json.Unmarshal(raw, &metadata); err != nil {
		return details
	}
	details.name = string(metadata.Name)
	details.description = string(metadata.Description)
	details.layerType = strings.ToLower(string(metadata.Type))
	if rawVintage := string(metadata.Vintage); rawVintage != "" && len(rawVintage) <= 120 {
		details.vintage = rawVintage
	} else {
		for _, rawField := range [3]string{string(metadata.Date), string(metadata.OsmosisReplication), string(metadata.PlanetilerBuild)} {
			if candidate := extractDateOrVintage(rawField); candidate != "" {
				details.vintage = candidate
				break
			}
		}
	}
	return details
}

func isASCIIWordChar(b byte) bool {
	return (b >= '0' && b <= '9') || (b >= 'A' && b <= 'Z') || (b >= 'a' && b <= 'z') || b == '_'
}

func isASCIIDigit(b byte) bool {
	return b >= '0' && b <= '9'
}

func validCalendarDate(year, month, day int) bool {
	if month < 1 || month > 12 || day < 1 {
		return false
	}
	switch month {
	case 4, 6, 9, 11:
		return day <= 30
	case 2:
		if (year%4 == 0 && year%100 != 0) || year%400 == 0 {
			return day <= 29
		}
		return day <= 28
	default:
		return day <= 31
	}
}

func findISODate(value string) string {
	for i := 0; i+10 <= len(value); i++ {
		if value[i] != '2' || value[i+1] != '0' {
			continue
		}
		if i > 0 && isASCIIWordChar(value[i-1]) {
			continue
		}
		if value[i+4] != '-' || value[i+7] != '-' {
			continue
		}
		if !isASCIIDigit(value[i+2]) || !isASCIIDigit(value[i+3]) ||
			value[i+5] < '0' || value[i+5] > '1' || !isASCIIDigit(value[i+6]) ||
			value[i+8] < '0' || value[i+8] > '3' || !isASCIIDigit(value[i+9]) {
			continue
		}
		if i+10 < len(value) && value[i+10] != 'T' && isASCIIWordChar(value[i+10]) {
			continue
		}
		year := 2000 + int(value[i+2]-'0')*10 + int(value[i+3]-'0')
		month := int(value[i+5]-'0')*10 + int(value[i+6]-'0')
		day := int(value[i+8]-'0')*10 + int(value[i+9]-'0')
		if validCalendarDate(year, month, day) {
			return value[i : i+10]
		}
	}
	return ""
}

func findCompactDate(value string) string {
	for i := 0; i+8 <= len(value); i++ {
		if value[i] != '2' || value[i+1] != '0' {
			continue
		}
		if i > 0 && isASCIIWordChar(value[i-1]) {
			continue
		}
		if !isASCIIDigit(value[i+2]) || !isASCIIDigit(value[i+3]) ||
			value[i+4] < '0' || value[i+4] > '1' || !isASCIIDigit(value[i+5]) ||
			value[i+6] < '0' || value[i+6] > '3' || !isASCIIDigit(value[i+7]) {
			continue
		}
		if i+8 < len(value) && isASCIIWordChar(value[i+8]) {
			continue
		}
		year := 2000 + int(value[i+2]-'0')*10 + int(value[i+3]-'0')
		month := int(value[i+4]-'0')*10 + int(value[i+5]-'0')
		day := int(value[i+6]-'0')*10 + int(value[i+7]-'0')
		if validCalendarDate(year, month, day) {
			var buf [10]byte
			buf[0], buf[1], buf[2], buf[3] = '2', '0', value[i+2], value[i+3]
			buf[4] = '-'
			buf[5], buf[6] = value[i+4], value[i+5]
			buf[7] = '-'
			buf[8], buf[9] = value[i+6], value[i+7]
			return string(buf[:])
		}
	}
	return ""
}

func extractDateOrVintage(value string) string {
	value = strings.TrimSpace(value)
	if len(value) < 8 {
		return ""
	}
	if dated := findISODate(value); dated != "" {
		return dated
	}
	return findCompactDate(value)
}

func enrichEntryFromReader(file io.ReaderAt, size int64, item *entry) {
	enrichEntry(item, func() pmtilesDetails { return inspectPMTiles(file, size) })
}

func enrichEntry(item *entry, inspect func() pmtilesDetails) {
	if item.Format == "geojson" {
		needsGeoAccessNote := item.AccessNote == "" && (item.Role == "" || item.Role == "mvum" || item.Role == "land-management")
		if item.Role != "" && item.Vintage != "" && !needsGeoAccessNote {
			return
		}
		hints := joinLowerHints(item.Title, item.Source, item.Attribution)
		if item.Role == "" {
			switch {
			case strings.Contains(hints, "mvum") || strings.Contains(hints, "motor vehicle use") || strings.Contains(hints, "edw_mvum"):
				item.Role = "mvum"
			case strings.Contains(hints, "blm") || strings.Contains(hints, "surface management") || strings.Contains(hints, "pad-us") || strings.Contains(hints, "land management"):
				item.Role = "land-management"
			default:
				item.Role = "overlay"
			}
		}
		if item.Vintage == "" {
			if dated := extractDateOrVintageFromFields(item.Source, item.Title); dated != "" {
				item.Vintage = dated
			} else {
				switch item.Role {
				case "mvum":
					item.Vintage = "Published USFS MVUM snapshot"
				case "land-management":
					item.Vintage = "Published BLM surface-management snapshot"
				}
			}
		}
		if item.AccessNote == "" {
			switch item.Role {
			case "mvum":
				item.AccessNote = "Dated USFS motor-vehicle designations. Road preview does not enforce seasonal open dates, vehicle width/clearance classes, or emergency closures."
			case "land-management":
				item.AccessNote = "Surface-management context only. Consult local BLM/USFS field offices, travel maps, and active closure orders for legal access."
			}
		}
		return
	}

	needsAccessNote := item.AccessNote == "" && (item.Role == "" ||
		item.Role == "terrain" ||
		item.Role == "elevation-dem" ||
		item.Role == "contours" ||
		item.Role == "mvum" ||
		item.Role == "land-management" ||
		item.Role == "imagery")
	if item.TileType != "" && item.MaxZoom != 0 && item.Role != "" && item.Vintage != "" && !needsAccessNote {
		return
	}

	hints := joinLowerHints(item.Title, item.Source, item.Attribution)
	details := inspect()
	if item.TileType == "" && details.tileType != "" {
		item.TileType = details.tileType
	}
	if item.MaxZoom == 0 && details.hasZoom {
		item.MinZoom = details.minZoom
		item.MaxZoom = details.maxZoom
	}
	combinedHints := hints
	if details.name != "" || details.description != "" {
		combinedHints = joinLowerHints(hints, details.name, details.description)
	}
	if item.Role == "" {
		switch {
		case containsAny(combinedHints, "contour", "contours", "isoline", "isolines"):
			item.Role = "contours"
		case containsAny(combinedHints, "mvum", "motor vehicle use", "edw_mvum"):
			item.Role = "mvum"
		case containsAny(combinedHints, "blm", "surface management", "pad-us", "land management"):
			item.Role = "land-management"
		case item.TileType == "mvt" || item.TileType == "":
			item.Role = "basemap"
		case item.TileType == "png" && containsAny(combinedHints, "elevation-dem", "raster-dem", "terrarium rgb", "3d elevation dem"):
			item.Role = "elevation-dem"
		case containsAny(combinedHints, "hillshade", "terrain", "relief", "elevation", "3dep", "slope", "dem"):
			item.Role = "terrain"
		case containsAny(combinedHints, "aerial", "imagery", "ortho", "naip", "satellite", "usgsimageryonly"):
			item.Role = "imagery"
		case item.TileType == "jpeg" || item.TileType == "webp" || item.TileType == "avif":
			item.Role = "imagery"
		case details.layerType == "baselayer":
			item.Role = "basemap"
		default:
			item.Role = "terrain"
		}
	}
	if item.Vintage == "" {
		switch {
		case details.vintage != "":
			item.Vintage = details.vintage
		case strings.Contains(combinedHints, "usgsimageryonly"):
			if dated := extractDateOrVintageFromFields(item.Source, item.Title); dated != "" {
				item.Vintage = dated
			} else {
				item.Vintage = "2017–2021 USDA NAIP cache (per-tile year unrecorded)"
			}
		default:
			if dated := extractDateOrVintageFromFields(item.Source, item.Title); dated != "" {
				item.Vintage = dated
			} else if containsAny(combinedHints, "3d-elevation-program", "3dep", "elevation/1/tiff") {
				item.Vintage = "USGS 3DEP 1 arc-second DEM"
			} else if item.Role == "mvum" {
				item.Vintage = "Published USFS MVUM snapshot"
			} else if item.Role == "land-management" {
				item.Vintage = "Published BLM surface-management snapshot"
			}
		}
	}
	if item.AccessNote == "" {
		switch item.Role {
		case "terrain":
			item.AccessNote = "Shaded relief display layer; use retained Float32 elevation rasters for quantitative profiles."
		case "elevation-dem":
			item.AccessNote = "Terrarium RGB 256×256 elevation DEM (z9–z11) for offline 3D terrain mesh rendering; verify cliffs, aspect, and route conditions in the field."
		case "contours":
			item.AccessNote = "Topographic contour lines derived from DEM; verify steepness, cliffs, and snowpack in the field."
		case "mvum":
			item.AccessNote = "Dated USFS motor-vehicle designations. Road preview does not enforce seasonal open dates, vehicle width/clearance classes, or emergency closures."
		case "land-management":
			item.AccessNote = "Surface-management context only. Consult local BLM/USFS field offices, travel maps, and active closure orders for legal access."
		case "imagery":
			if strings.Contains(combinedHints, "usgsimageryonly") {
				item.AccessNote = "Local orthoimagery preview; per-tile capture year and redistribution rights are not provided by the upstream cache."
			} else {
				item.AccessNote = "Local raster imagery preview bounded by the archive’s prepared zoom levels."
			}
		}
	}
}

var knownPMTilesDetails fileCache[pmtilesDetails]

func enrichEntryFile(path string, item *entry) {
	info, err := os.Stat(path)
	if err != nil || !info.Mode().IsRegular() {
		return
	}
	enrichEntryFileWithSize(path, info.Size(), item)
}

func enrichEntryFileWithSize(path string, size int64, item *entry) {
	enrichEntry(item, func() pmtilesDetails {
		details, _ := knownPMTilesDetails.get(path, func() (pmtilesDetails, error) {
			file, err := os.Open(path)
			if err != nil {
				return pmtilesDetails{}, err
			}
			defer file.Close()
			return inspectPMTiles(file, size), nil
		})
		return details
	})
}

func extractDateOrVintageFromFields(first, second string) string {
	if dated := findISODate(first); dated != "" {
		return dated
	}
	if dated := findISODate(second); dated != "" {
		return dated
	}
	if dated := findCompactDate(first); dated != "" {
		return dated
	}
	return findCompactDate(second)
}

func joinLowerHints(a, b, c string) string {
	var sb strings.Builder
	sb.Grow(len(a) + len(b) + len(c) + 2)
	writeLowerASCIIOrUnicode := func(s string) {
		for i := 0; i < len(s); i++ {
			ch := s[i]
			if ch >= 0x80 {
				sb.WriteString(strings.ToLower(s[i:]))
				return
			}
			if ch >= 'A' && ch <= 'Z' {
				ch += 'a' - 'A'
			}
			sb.WriteByte(ch)
		}
	}
	writeLowerASCIIOrUnicode(a)
	sb.WriteByte(' ')
	writeLowerASCIIOrUnicode(b)
	sb.WriteByte(' ')
	writeLowerASCIIOrUnicode(c)
	return sb.String()
}

func containsAny(haystack string, needles ...string) bool {
	for _, needle := range needles {
		if strings.Contains(haystack, needle) {
			return true
		}
	}
	return false
}
