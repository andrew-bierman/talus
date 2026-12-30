package server

import (
	"context"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/danielgtaylor/huma/v2"
	"talus/internal/places"
)

type searchInput struct {
	Pack  string `query:"pack" doc:"Optional local trip pack ID. Defaults to the configured trip pack."`
	Q     string `query:"q" doc:"Token-prefix place query (1–12 words)"`
	BBox  string `query:"bbox" doc:"Optional west,south,east,north WGS84 bounding box"`
	Limit int    `query:"limit" default:"20" minimum:"1" maximum:"50" doc:"Maximum number of place matches"`
}

type searchMatch struct {
	Name      string  `json:"name"`
	Category  string  `json:"category"`
	Longitude float64 `json:"longitude"`
	Latitude  float64 `json:"latitude"`
	InBounds  bool    `json:"inBounds"`
}

type searchBody struct {
	Query       string        `json:"query"`
	Results     []searchMatch `json:"results"`
	Count       int           `json:"count"`
	PackBounds  [4]float64    `json:"packBounds"`
	QueryBounds *[4]float64   `json:"queryBounds,omitempty"`
	Attribution string        `json:"attribution"`
	License     string        `json:"license"`
	Source      string        `json:"source"`
}

type searchResponse struct {
	CacheControl string `header:"Cache-Control"`
	Body         searchBody
}

// resolveSearchPack finds the configured or named trip pack and its place index.
// Its errors are ready to return from an API handler.
func resolveSearchPack(cfg serverConfig, stateDir, packID string) (*packShare, string, error) {
	share := cfg.pack
	if packID != "" && packID != "default" {
		if !isValidPackSlug(packID) || strings.Contains(packID, "..") {
			return nil, "", huma.Error400BadRequest("Invalid trip pack ID")
		}
		if stateDir == "" {
			return nil, "", huma.Error404NotFound("Trip pack not found")
		}
		dir := filepath.Join(stateDir, packsSubdirName, packID)
		manifestPath := filepath.Join(dir, packManifestName)
		manifest, err := packSummaryManifestCache.get(manifestPath, func() (packManifest, error) {
			return readPackManifest(dir)
		})
		if err != nil {
			return nil, "", huma.Error404NotFound("Trip pack not found")
		}
		share = &packShare{dir: dir, manifest: manifest}
	}
	if share == nil {
		return nil, "", huma.Error503ServiceUnavailable("Local trip-pack search index is not configured")
	}
	searchPath, ok := packSearchFile(share)
	if !ok {
		return nil, "", huma.Error503ServiceUnavailable("Local trip-pack search index is unavailable")
	}
	return share, searchPath, nil
}

func registerSearchAPI(api huma.API, cfg serverConfig, stateDir string) {
	huma.Get(api, "/api/search", func(ctx context.Context, input *searchInput) (*searchResponse, error) {
		share, searchPath, err := resolveSearchPack(cfg, stateDir, input.Pack)
		if err != nil {
			return nil, err
		}
		query := strings.TrimSpace(input.Q)
		if len(query) == 0 || len(query) > 256 {
			return nil, huma.Error400BadRequest("q must contain 1–12 words and at most 256 bytes")
		}
		wordCount := countSearchWords(query, 12)
		if wordCount == 0 || wordCount > 12 {
			return nil, huma.Error400BadRequest("q must contain 1–12 words and at most 256 bytes")
		}
		bounds, err := parseSearchBounds(strings.TrimSpace(input.BBox))
		if err != nil {
			return nil, huma.Error400BadRequest(err.Error())
		}
		limit := input.Limit
		if limit <= 0 {
			limit = 20
		}
		found, err := places.FindLimit(ctx, searchPath, query, bounds, limit)
		if err != nil {
			return nil, huma.Error503ServiceUnavailable("Local trip-pack search query failed")
		}
		packBounds := share.manifest.Map.Bounds
		matches := make([]searchMatch, 0, len(found))
		for _, item := range found {
			matches = append(matches, searchMatch{
				Name:      item.Name,
				Category:  item.Category,
				Longitude: item.Longitude,
				Latitude:  item.Latitude,
				InBounds:  pointInBounds(item.Longitude, item.Latitude, packBounds),
			})
		}
		return &searchResponse{
			CacheControl: "no-store",
			Body: searchBody{
				Query:       query,
				Results:     matches,
				Count:       len(matches),
				PackBounds:  packBounds,
				QueryBounds: bounds,
				Attribution: share.manifest.Places.Attribution,
				License:     share.manifest.Places.License,
				Source:      share.manifest.Places.Source,
			},
		}, nil
	}, func(operation *huma.Operation) {
		operation.OperationID = "searchPlaces"
		operation.Summary = "Search local trip-pack places offline"
		operation.Errors = []int{http.StatusBadRequest, http.StatusNotFound, http.StatusUnprocessableEntity, http.StatusServiceUnavailable}
	})
}

func packSearchFile(share *packShare) (string, bool) {
	if share == nil {
		return "", false
	}
	for _, expected := range share.manifest.Files {
		if expected.Name != packSearch {
			continue
		}
		path := filepath.Join(share.dir, expected.Name)
		info, err := os.Stat(path)
		if err != nil || !info.Mode().IsRegular() || info.Size() != expected.Bytes {
			return "", false
		}
		return path, true
	}
	return "", false
}

func countSearchWords(query string, limit int) int {
	count := 0
	inWord := false
	for i := 0; i < len(query); {
		b := query[i]
		var isWordChar bool
		var step int
		if b < utf8.RuneSelf {
			isWordChar = (b >= 'a' && b <= 'z') || (b >= 'A' && b <= 'Z') || (b >= '0' && b <= '9')
			step = 1
		} else {
			r, size := utf8.DecodeRuneInString(query[i:])
			isWordChar = unicode.IsLetter(r) || unicode.IsNumber(r) || unicode.IsMark(r)
			step = size
		}
		if isWordChar {
			if !inWord {
				count++
				if count > limit {
					return count
				}
				inWord = true
			}
		} else {
			inWord = false
		}
		i += step
	}
	return count
}

func pointInBounds(lon, lat float64, bounds [4]float64) bool {
	return lon >= bounds[0] && lon <= bounds[2] && lat >= bounds[1] && lat <= bounds[3]
}
