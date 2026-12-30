package server

import (
	"context"
	"fmt"
	"net/http"

	"github.com/danielgtaylor/huma/v2"
	"github.com/danielgtaylor/huma/v2/adapters/humachi"
	"github.com/go-chi/chi/v5"
)

type libraryResponse struct {
	CacheControl string `header:"Cache-Control"`
	Body         inventory
}

type healthResponse struct {
	CacheControl string `header:"Cache-Control"`
	Body         struct {
		Status string `json:"status" enum:"ready"`
	}
}

func registerAPI(router *chi.Mux, root string, services map[string]string, opts ...serverOption) huma.API {
	return registerAPIWithOptions(router, root, services, defaultServeOptions(root), opts...)
}

func registerAPIWithOptions(router *chi.Mux, root string, services map[string]string, opts serveOptions, srvOpts ...serverOption) huma.API {
	cfg := resolveServerConfig(srvOpts)
	if cfg.client == nil && opts.HTTPClient != nil {
		cfg.client = opts.HTTPClient
	}
	config := huma.DefaultConfig("Talus API", "0.1.0")
	config.DocsPath = ""     // The bundled docs work without an internet connection.
	config.CreateHooks = nil // Preserve the existing inventory JSON shape.
	stateDir := resolveStateDir(root, opts.StateDir)
	userStore := newUserStore(stateDir)
	router.Use(userIdempotencyMiddleware(userStore, opts.Now))
	api := humachi.New(router, config)
	engines := newEngineStore(root, stateDir, services, opts.Now)
	cfg.engines = engines

	huma.Get(api, "/api/library", func(_ context.Context, _ *struct{}) (*libraryResponse, error) {
		data, err := scanLibraryWithMarker(root, opts.VolumeMarker)
		if err != nil {
			return nil, huma.Error503ServiceUnavailable("Library unavailable")
		}
		data.Services = engines.effectiveServices()
		return &libraryResponse{CacheControl: "no-store", Body: data}, nil
	}, func(operation *huma.Operation) {
		operation.OperationID = "getLibrary"
		operation.Summary = "List local archives and configured services"
		operation.Errors = []int{http.StatusServiceUnavailable}
	})
	huma.Get(api, "/health", func(_ context.Context, _ *struct{}) (*healthResponse, error) {
		if _, err := scanLibraryWithMarker(root, opts.VolumeMarker); err != nil {
			return nil, huma.Error503ServiceUnavailable("Library unavailable")
		}
		response := &healthResponse{CacheControl: "no-store"}
		response.Body.Status = "ready"
		return response, nil
	}, func(operation *huma.Operation) {
		operation.OperationID = "getHealth"
		operation.Summary = "Check local library readiness"
		operation.Errors = []int{http.StatusServiceUnavailable}
	})
	acquirer := opts.Acquirer
	if acquirer == nil {
		acquirer = newRegionAcquirer(root, stateDir, opts.AcquireScript)
	}
	registerCapabilitiesAPI(api, root, services, cfg)
	registerSearchAPI(api, cfg, stateDir)
	registerRouteAPI(api, root, services, cfg)
	registerOperatorRoutes(api, root, services, opts, cfg, acquirer)
	registerUserDataRoutes(api, userStore, opts)
	registerEnginesAPI(api, engines, userStore, opts)
	registerGPXExportRoute(api, userStore, opts.Now)
	registerAssistantAPI(api, cfg, stateDir, userStore, opts.Now)
	registerBackupRoutes(api, root, opts, userStore)
	registerPacksAPI(api, root, opts, cfg)
	registerCatalogAPI(api, root)
	registerAcquireRoutes(api, opts, acquirer)
	return api
}

func printOpenAPI() error {
	spec := registerAPI(chi.NewRouter(), "", nil).OpenAPI()
	document, err := spec.MarshalJSON()
	if err != nil {
		return err
	}
	_, err = fmt.Println(string(document))
	return err
}
