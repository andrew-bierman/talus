package main

import (
	"context"
	"fmt"
	"net/http"
	"sort"
	"strings"
	"time"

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

func curatedWesternUSCatalog() []CatalogRegion {
	makeDatasets := func(basemapMB, hillshadeMB, contoursMB, imageryMB, blmMB, mvumMB int64, landTitle, landSource string) ([]CatalogDataset, int64) {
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

	leadvilleDS, leadvilleTotal := makeDatasets(14, 9, 11, 24, 18, 4, "BLM Colorado Surface Management Agency", coBLM)
	sanJuansDS, sanJuansTotal := makeDatasets(11, 10, 14, 26, 15, 5, "BLM Uncompahgre & Tres Rios Surface Management", coBLM)
	moabDS, moabTotal := makeDatasets(12, 11, 13, 30, 19, 4, "BLM Utah & SITLA Public Lands", utBLM)
	coStateDS, coStateTotal := makeDatasets(340, 260, 310, 0, 95, 42, "BLM Colorado Statewide Surface Management (Vector PMTiles)", coBLM)
	utStateDS, utStateTotal := makeDatasets(290, 230, 275, 0, 110, 36, "BLM Utah Statewide Surface Management (Vector PMTiles)", utBLM)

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
	for rIdx := range regions {
		roleSet := map[string]bool{}
		fullRoles := map[string]bool{}
		for _, item := range entries {
			overlap, ok := intersectBounds(regions[rIdx].Bounds, item.Bounds)
			if !ok {
				continue
			}
			role := strings.TrimSpace(item.Role)
			switch {
			case item.Format == "geojson" && (role == "" || role == "basemap"):
				role = "overlay"
			case role == "":
				role = "basemap"
			}
			roleSet[role] = true
			if overlap == regions[rIdx].Bounds {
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

type acquireCatalogRegionInput struct {
	Authorization string `header:"Authorization" doc:"Bearer token matching TALUS_OPERATOR_TOKEN"`
	OperatorToken string `header:"X-Talus-Operator-Token" doc:"Optional fallback header matching TALUS_OPERATOR_TOKEN"`
	ID            string `path:"id" doc:"Curated catalog region ID"`
}

type acquireCatalogRegionResponse struct {
	CacheControl string `header:"Cache-Control"`
	Body         struct {
		Job    JobRecord     `json:"job"`
		Region CatalogRegion `json:"region"`
	}
}

func registerCatalogAPI(api huma.API, root string, opts serveOptions) {
	operatorSecurity := []map[string][]string{{"operatorBearer": {}}}

	huma.Get(api, "/api/catalog", func(_ context.Context, _ *struct{}) (*catalogResponse, error) {
		resp := &catalogResponse{CacheControl: "no-store"}
		resp.Body.Regions = evaluateCatalogRegions(root)
		return resp, nil
	}, func(op *huma.Operation) {
		op.OperationID = "listCatalogRegions"
		op.Summary = "List curated Western US overlanding regions with live installed-layer detection"
	})

	huma.Register(api, huma.Operation{
		OperationID:   "acquireCatalogRegion",
		Method:        http.MethodPost,
		Path:          "/api/operator/catalog/{id}/acquire",
		Summary:       "Record a tracked regional acquisition plan in the operator job ledger",
		DefaultStatus: http.StatusAccepted,
		Security:      operatorSecurity,
		Errors: []int{
			http.StatusUnauthorized,
			http.StatusForbidden,
			http.StatusNotFound,
			http.StatusServiceUnavailable,
		},
	}, func(_ context.Context, in *acquireCatalogRegionInput) (*acquireCatalogRegionResponse, error) {
		if err := authorizeOperator(opts.OperatorToken, in.Authorization, in.OperatorToken); err != nil {
			return nil, err
		}

		targetID := strings.TrimSpace(in.ID)
		regions := evaluateCatalogRegions(root)
		var matched *CatalogRegion
		for i := range regions {
			if regions[i].ID == targetID {
				copyReg := regions[i]
				matched = &copyReg
				break
			}
		}
		if matched == nil {
			return nil, huma.Error404NotFound(fmt.Sprintf("catalog region %q not found", targetID))
		}

		stateDir := resolveStateDir(root, opts.StateDir)
		if stateDir == "" {
			return nil, huma.Error503ServiceUnavailable("Operator state directory is not configured")
		}

		now := time.Now().UTC()
		job := JobRecord{
			ID:             newJobID(now),
			Action:         "acquire",
			Target:         matched.ID,
			Trigger:        "operator-api",
			Status:         "queued",
			StartedAt:      now.Format(time.RFC3339Nano),
			FinishedAt:     now.Format(time.RFC3339Nano),
			DurationMs:     0,
			BytesProcessed: matched.EstimatedBytes,
			Detail:         fmt.Sprintf("queued acquisition plan for %s (%s)", matched.Name, matched.RecipeCommand),
		}
		if err := upsertJobRecord(stateDir, job); err != nil {
			return nil, huma.Error503ServiceUnavailable("Unable to record acquisition job in ledger")
		}

		resp := &acquireCatalogRegionResponse{CacheControl: "no-store"}
		resp.Body.Job = job
		resp.Body.Region = *matched
		return resp, nil
	})
}
