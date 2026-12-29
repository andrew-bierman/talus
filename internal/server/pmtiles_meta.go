package server

import (
	"compress/gzip"
	"encoding/binary"
	"encoding/json"
	"io"
	"os"
	"regexp"
	"strings"
	"time"
)

const (
	maxPMTilesMetadataCompressed   = 1 << 20
	maxPMTilesMetadataUncompressed = 4 << 20
)

var (
	isoDatePattern     = regexp.MustCompile(`\b(20\d{2}-[01]\d-[0-3]\d)(?:T|\b)`)
	compactDatePattern = regexp.MustCompile(`\b(20\d{2})([01]\d)([0-3]\d)\b`)
)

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
	var reader io.Reader = section
	if header[97] == 2 {
		gz, err := gzip.NewReader(section)
		if err != nil {
			return details
		}
		defer gz.Close()
		reader = io.LimitReader(gz, maxPMTilesMetadataUncompressed)
	} else if header[97] != 1 {
		return details
	}
	raw, err := io.ReadAll(reader)
	if err != nil {
		return details
	}
	var metadata map[string]any
	if err := json.Unmarshal(raw, &metadata); err != nil {
		return details
	}
	stringField := func(key string) string {
		val, _ := metadata[key].(string)
		return strings.TrimSpace(val)
	}
	details.name = stringField("name")
	details.description = stringField("description")
	details.layerType = strings.ToLower(stringField("type"))
	if rawVintage := stringField("vintage"); rawVintage != "" && len(rawVintage) <= 120 {
		details.vintage = rawVintage
	} else {
		for _, key := range []string{"date", "planetiler:osm:osmosisreplicationtime", "planetiler:buildtime"} {
			if candidate := extractDateOrVintage(stringField(key)); candidate != "" {
				details.vintage = candidate
				break
			}
		}
	}
	return details
}

func extractDateOrVintage(value string) string {
	value = strings.TrimSpace(value)
	if value == "" {
		return ""
	}
	for _, match := range isoDatePattern.FindAllStringSubmatch(value, -1) {
		if len(match) == 2 {
			if _, err := time.Parse("2006-01-02", match[1]); err == nil {
				return match[1]
			}
		}
	}
	for _, match := range compactDatePattern.FindAllStringSubmatch(value, -1) {
		if len(match) == 4 {
			candidate := match[1] + "-" + match[2] + "-" + match[3]
			if _, err := time.Parse("2006-01-02", candidate); err == nil {
				return candidate
			}
		}
	}
	return ""
}

func enrichEntryFromReader(file io.ReaderAt, size int64, item *entry) {
	enrichEntry(item, func() pmtilesDetails { return inspectPMTiles(file, size) })
}

func enrichEntry(item *entry, inspect func() pmtilesDetails) {
	hints := strings.ToLower(strings.Join([]string{item.Title, item.Source, item.Attribution}, " "))
	if item.Format == "geojson" {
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
			if dated := extractDateOrVintage(item.Source + " " + item.Title); dated != "" {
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

	details := inspect()
	if item.TileType == "" && details.tileType != "" {
		item.TileType = details.tileType
	}
	if item.MaxZoom == 0 && details.hasZoom {
		item.MinZoom = details.minZoom
		item.MaxZoom = details.maxZoom
	}
	combinedHints := strings.ToLower(strings.Join([]string{hints, details.name, details.description}, " "))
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
		case extractDateOrVintage(item.Source+" "+item.Title) != "":
			item.Vintage = extractDateOrVintage(item.Source + " " + item.Title)
		case strings.Contains(combinedHints, "usgsimageryonly"):
			item.Vintage = "2017–2021 USDA NAIP cache (per-tile year unrecorded)"
		case containsAny(combinedHints, "3d-elevation-program", "3dep", "elevation/1/tiff"):
			item.Vintage = "USGS 3DEP 1 arc-second DEM"
		case item.Role == "mvum":
			item.Vintage = "Published USFS MVUM snapshot"
		case item.Role == "land-management":
			item.Vintage = "Published BLM surface-management snapshot"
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
	enrichEntry(item, func() pmtilesDetails {
		details, _ := knownPMTilesDetails.get(path, func() (pmtilesDetails, error) {
			file, err := os.Open(path)
			if err != nil {
				return pmtilesDetails{}, err
			}
			defer file.Close()
			return inspectPMTiles(file, info.Size()), nil
		})
		return details
	})
}

func containsAny(haystack string, needles ...string) bool {
	for _, needle := range needles {
		if strings.Contains(haystack, needle) {
			return true
		}
	}
	return false
}
