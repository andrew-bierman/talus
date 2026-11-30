package main

import (
	"context"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"unicode"

	"github.com/danielgtaylor/huma/v2"
	"talus/internal/places"
)

type searchInput struct {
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

func registerSearchAPI(api huma.API, cfg serverConfig) {
	huma.Get(api, "/api/search", func(ctx context.Context, input *searchInput) (*searchResponse, error) {
		if cfg.pack == nil {
			return nil, huma.Error503ServiceUnavailable("Local trip-pack search index is not configured")
		}
		searchPath, ok := packSearchFile(cfg.pack)
		if !ok {
			return nil, huma.Error503ServiceUnavailable("Local trip-pack search index is unavailable")
		}
		query := strings.TrimSpace(input.Q)
		words := strings.FieldsFunc(query, func(r rune) bool {
			return !unicode.IsLetter(r) && !unicode.IsNumber(r) && !unicode.IsMark(r)
		})
		if len(words) == 0 || len(words) > 12 || len(query) > 256 {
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
		packBounds := cfg.pack.manifest.Map.Bounds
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
				Attribution: cfg.pack.manifest.Places.Attribution,
				License:     cfg.pack.manifest.Places.License,
				Source:      cfg.pack.manifest.Places.Source,
			},
		}, nil
	}, func(operation *huma.Operation) {
		operation.OperationID = "searchPlaces"
		operation.Summary = "Search local trip-pack places offline"
		operation.Errors = []int{http.StatusBadRequest, http.StatusUnprocessableEntity, http.StatusServiceUnavailable}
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

func pointInBounds(lon, lat float64, bounds [4]float64) bool {
	return lon >= bounds[0] && lon <= bounds[2] && lat >= bounds[1] && lat <= bounds[3]
}
