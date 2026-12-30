package server

import (
	"context"
	"sort"
	"strings"

	"github.com/danielgtaylor/huma/v2"
)

type CatalogDataset struct {
	Role           string `json:"role"`
	Title          string `json:"title"`
	EstimatedBytes int64  `json:"estimatedBytes"`
	Source         string `json:"source"`
	License        string `json:"license"`
	Installed      bool   `json:"installed"`
}

type CatalogRegion struct {
	ID              string           `json:"id"`
	Name            string           `json:"name"`
	Subtitle        string           `json:"subtitle"`
	Bounds          [4]float64       `json:"bounds"`
	EstimatedBytes  int64            `json:"estimatedBytes"`
	Installed       bool             `json:"installed"`
	InstalledLayers []string         `json:"installedLayers"`
	Datasets        []CatalogDataset `json:"datasets"`
	RecipeCommand   string           `json:"recipeCommand"`
}

var (
	curatedCatalogTemplate     []CatalogRegion
	curatedCatalogDatasetCount int
)

func init() {
	curatedCatalogTemplate = buildCuratedWesternUSCatalog()
	for i := range curatedCatalogTemplate {
		curatedCatalogDatasetCount += len(curatedCatalogTemplate[i].Datasets)
	}
}

func curatedWesternUSCatalog() []CatalogRegion {
	regions := make([]CatalogRegion, len(curatedCatalogTemplate))
	datasets := make([]CatalogDataset, curatedCatalogDatasetCount)
	dsOff := 0
	for i := range curatedCatalogTemplate {
		regions[i] = curatedCatalogTemplate[i]
		regions[i].InstalledLayers = []string{}
		n := len(curatedCatalogTemplate[i].Datasets)
		if n > 0 {
			copy(datasets[dsOff:dsOff+n], curatedCatalogTemplate[i].Datasets)
			regions[i].Datasets = datasets[dsOff : dsOff+n]
			dsOff += n
		}
	}
	return regions
}

func buildCuratedWesternUSCatalog() []CatalogRegion {
	makeDatasets := func(basemapMB, hillshadeMB, demMB, contoursMB, imageryMB, blmMB, mvumMB int64, landTitle, landSource string) ([]CatalogDataset, int64) {
		mb := func(n int64) int64 { return n * 1024 * 1024 }
		items := []CatalogDataset{
			{
				Role:           "basemap",
				Title:          "Protomaps OpenStreetMap Vector Basemap (z0–z14)",
				EstimatedBytes: mb(basemapMB),
				Source:         "https://docs.protomaps.com/basemaps/downloads",
				License:        "ODbL-1.0",
			},
			{
				Role:           "terrain",
				Title:          "USGS 3DEP Multidirectional Hillshade",
				EstimatedBytes: mb(hillshadeMB),
				Source:         "https://www.usgs.gov/3d-elevation-program/about-3dep-products-services",
				License:        "U.S. Public Domain",
			},
			{
				Role:           "elevation-dem",
				Title:          "USGS 3DEP Terrarium RGB 3D Elevation DEM (z9–z11)",
				EstimatedBytes: mb(demMB),
				Source:         "https://www.usgs.gov/3d-elevation-program/about-3dep-products-services",
				License:        "U.S. Public Domain",
			},
			{
				Role:           "contours",
				Title:          "USGS 3DEP 40 ft Vector Contour Lines",
				EstimatedBytes: mb(contoursMB),
				Source:         "https://www.usgs.gov/3d-elevation-program/about-3dep-products-services",
				License:        "U.S. Public Domain",
			},
			{
				Role:           "land-management",
				Title:          landTitle,
				EstimatedBytes: mb(blmMB),
				Source:         landSource,
				License:        "See agency metadata",
			},
			{
				Role:           "mvum",
				Title:          "USFS Motor Vehicle Use Map (MVUM) Designations",
				EstimatedBytes: mb(mvumMB),
				Source:         "https://apps.fs.usda.gov/arcx/rest/services/EDW/EDW_MVUM_02/MapServer",
				License:        "U.S. Public Domain",
			},
		}
		if imageryMB > 0 {
			items = append(items, CatalogDataset{
				Role:           "imagery",
				Title:          "USDA NAIP / USGS Orthoimagery (z9–z13)",
				EstimatedBytes: mb(imageryMB),
				Source:         "https://basemap.nationalmap.gov/arcgis/rest/services/USGSImageryOnly/MapServer",
				License:        "U.S. Public Domain",
			})
		}
		var total int64
		for _, ds := range items {
			total += ds.EstimatedBytes
		}
		return items, total
	}

	coBLM := "https://gis.blm.gov/coarcgis/rest/services/lands/BLM_Colorado_Surface_Management_Agency/FeatureServer"
	utBLM := "https://gis.blm.gov/utarcgis/rest/services/Land/BLM_UT_SMA/FeatureServer"
	natBLM := "https://gis.blm.gov/arcgis/rest/services/lands/BLM_Natl_SMA_Cached_without_PriUnk/MapServer"

	leadvilleDS, leadvilleTotal := makeDatasets(14, 9, 2, 11, 24, 18, 4, "BLM Colorado Surface Management Agency", coBLM)
	sanJuansDS, sanJuansTotal := makeDatasets(11, 10, 2, 14, 26, 15, 5, "BLM Uncompahgre & Tres Rios Surface Management", coBLM)
	moabDS, moabTotal := makeDatasets(12, 11, 2, 13, 30, 19, 4, "BLM Utah & SITLA Public Lands", utBLM)
	coStateDS, coStateTotal := makeDatasets(340, 260, 48, 310, 0, 95, 42, "BLM Colorado Statewide Surface Management (Vector PMTiles)", coBLM)
	utStateDS, utStateTotal := makeDatasets(290, 230, 42, 275, 0, 110, 36, "BLM Utah Statewide Surface Management (Vector PMTiles)", utBLM)
	olympicDS, olympicTotal := makeDatasets(16, 12, 3, 18, 28, 14, 6, "BLM / NPS / USFS Pacific Northwest Surface Management", natBLM)

	queenstownDS := []CatalogDataset{
		{
			Role:           "basemap",
			Title:          "Protomaps OpenStreetMap Vector Basemap (z0–z14)",
			EstimatedBytes: 12 * 1024 * 1024,
			Source:         "https://docs.protomaps.com/basemaps/downloads",
			License:        "ODbL-1.0",
		},
		{
			Role:           "terrain",
			Title:          "AWS Mapzen Terrarium Multidirectional Hillshade",
			EstimatedBytes: 8 * 1024 * 1024,
			Source:         "https://registry.opendata.aws/terrain-tiles/",
			License:        "ODbL-1.0 / Public Domain",
		},
		{
			Role:           "elevation-dem",
			Title:          "AWS Mapzen Terrarium RGB 3D Elevation DEM (z9–z11)",
			EstimatedBytes: 2 * 1024 * 1024,
			Source:         "https://registry.opendata.aws/terrain-tiles/",
			License:        "ODbL-1.0 / Public Domain",
		},
		{
			Role:           "contours",
			Title:          "AWS Mapzen Terrarium 20 m Vector Contour Lines",
			EstimatedBytes: 14 * 1024 * 1024,
			Source:         "https://registry.opendata.aws/terrain-tiles/",
			License:        "ODbL-1.0 / Public Domain",
		},
	}
	var queenstownTotalBytes int64
	for _, ds := range queenstownDS {
		queenstownTotalBytes += ds.EstimatedBytes
	}

	return []CatalogRegion{
		{
			ID:              "leadville-central-rockies",
			Name:            "Leadville & Central Rockies, CO",
			Subtitle:        "Leadville, Twin Lakes, Buena Vista, Mosquito Pass, Weston Pass & Breckenridge",
			Bounds:          [4]float64{-106.65, 38.80, -105.95, 39.55},
			EstimatedBytes:  leadvilleTotal,
			InstalledLayers: []string{},
			Datasets:        leadvilleDS,
			RecipeCommand:   "scripts/prepare-region.sh --region leadville-central-rockies --out reference-data/leadville-central-rockies",
		},
		{
			ID:              "san-juans-alpine-loop",
			Name:            "San Juan Mountains & Alpine Loop, CO",
			Subtitle:        "Ouray, Silverton, Telluride, Lake City, Engineer, Cinnamon & Imogene Passes",
			Bounds:          [4]float64{-107.95, 37.75, -107.25, 38.15},
			EstimatedBytes:  sanJuansTotal,
			InstalledLayers: []string{},
			Datasets:        sanJuansDS,
			RecipeCommand:   "scripts/prepare-region.sh --region san-juans-alpine-loop --out reference-data/san-juans-alpine-loop",
		},
		{
			ID:              "moab-se-utah",
			Name:            "Moab & Canyonlands Rim, UT",
			Subtitle:        "Moab, White Rim Trail, Fins & Things, Kokopelli Trail & La Sal Mountains",
			Bounds:          [4]float64{-109.95, 38.30, -109.15, 38.90},
			EstimatedBytes:  moabTotal,
			InstalledLayers: []string{},
			Datasets:        moabDS,
			RecipeCommand:   "scripts/prepare-region.sh --region moab-se-utah --out reference-data/moab-se-utah",
		},
		{
			ID:              "colorado-statewide",
			Name:            "Colorado Statewide Backcountry",
			Subtitle:        "Statewide OSM vector basemap, Tippecanoe BLM/USFS access & 3DEP contours",
			Bounds:          [4]float64{-109.06, 36.99, -102.04, 41.00},
			EstimatedBytes:  coStateTotal,
			InstalledLayers: []string{},
			Datasets:        coStateDS,
			RecipeCommand:   "scripts/prepare-region.sh --region colorado-statewide --bbox -109.06,36.99,-102.04,41.00 --skip-aerial --out reference-data/colorado-statewide",
		},
		{
			ID:              "utah-statewide",
			Name:            "Utah Statewide Backcountry",
			Subtitle:        "Statewide OSM vector basemap, BLM/SITLA public lands, USFS MVUM & 3DEP contours",
			Bounds:          [4]float64{-114.05, 36.99, -109.04, 42.00},
			EstimatedBytes:  utStateTotal,
			InstalledLayers: []string{},
			Datasets:        utStateDS,
			RecipeCommand:   "scripts/prepare-region.sh --region utah-statewide --bbox -114.05,36.99,-109.04,42.00 --skip-aerial --out reference-data/utah-statewide",
		},
		{
			ID:              "olympic-peninsula-wa",
			Name:            "Olympic Peninsula & Hoh Rainforest, WA",
			Subtitle:        "Olympic National Park, Olympic National Forest, Sol Duc, Obstruction Point & Quilcene",
			Bounds:          [4]float64{-124.30, 47.60, -123.30, 48.20},
			EstimatedBytes:  olympicTotal,
			InstalledLayers: []string{},
			Datasets:        olympicDS,
			RecipeCommand:   "scripts/prepare-region.sh --region olympic-peninsula-wa --out reference-data/olympic-peninsula-wa",
		},
		{
			ID:              "queenstown-southern-alps-nz",
			Name:            "Queenstown & Southern Alps, NZ",
			Subtitle:        "Queenstown, Wanaka, Remarkables, Skippers Canyon, Macetown 4WD Track & Wakatipu Basin",
			Bounds:          [4]float64{168.35, -45.25, 169.10, -44.80},
			EstimatedBytes:  queenstownTotalBytes,
			InstalledLayers: []string{},
			Datasets:        queenstownDS,
			RecipeCommand:   "scripts/prepare-region.sh --region queenstown-southern-alps-nz --out reference-data/queenstown-southern-alps-nz",
		},
	}
}

func evaluateCatalogRegions(root string) []CatalogRegion {
	regions := curatedWesternUSCatalog()
	inv, err := scan(root)
	if err != nil || len(inv.Entries) == 0 {
		return regions
	}

	applyCatalogCoverage(regions, inv.Entries)
	return regions
}

func applyCatalogCoverage(regions []CatalogRegion, entries []entry) {
	if len(entries) == 0 || len(regions) == 0 {
		return
	}
	normalizedRoles := make([]string, len(entries))
	for i, item := range entries {
		role := strings.TrimSpace(item.Role)
		switch {
		case item.Format == "geojson" && (role == "" || role == "basemap"):
			role = "overlay"
		case role == "":
			role = "basemap"
		}
		normalizedRoles[i] = role
	}

	var roleSet map[string]bool
	var fullRoles map[string]bool
	for rIdx := range regions {
		regionBounds := regions[rIdx].Bounds
		if roleSet != nil {
			clear(roleSet)
			clear(fullRoles)
		}
		for i, item := range entries {
			overlap, ok := intersectBounds(regionBounds, item.Bounds)
			if !ok {
				continue
			}
			role := normalizedRoles[i]
			if roleSet == nil {
				roleSet = make(map[string]bool, 8)
				fullRoles = make(map[string]bool, 8)
			}
			roleSet[role] = true
			if overlap == regionBounds {
				fullRoles[role] = true
			}
		}
		if len(roleSet) == 0 {
			continue
		}
		layers := make([]string, 0, len(roleSet))
		for role := range roleSet {
			layers = append(layers, role)
		}
		sort.Strings(layers)
		regions[rIdx].Installed = fullRoles["basemap"]
		regions[rIdx].InstalledLayers = layers
		for dIdx := range regions[rIdx].Datasets {
			dsRole := regions[rIdx].Datasets[dIdx].Role
			regions[rIdx].Datasets[dIdx].Installed = fullRoles[dsRole]
		}
	}
}

type catalogResponse struct {
	CacheControl string `header:"Cache-Control"`
	Body         struct {
		Regions []CatalogRegion `json:"regions"`
	}
}

func registerCatalogAPI(api huma.API, root string) {
	huma.Get(api, "/api/catalog", func(_ context.Context, _ *struct{}) (*catalogResponse, error) {
		resp := &catalogResponse{CacheControl: "no-store"}
		resp.Body.Regions = evaluateCatalogRegions(root)
		return resp, nil
	}, func(op *huma.Operation) {
		op.OperationID = "listCatalogRegions"
		op.Summary = "List curated global overlanding regions with live installed-layer detection"
	})
}
