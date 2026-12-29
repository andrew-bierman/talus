package server

import (
	"net/http"
	"strings"
	"testing"

	"github.com/danielgtaylor/huma/v2"
	"github.com/danielgtaylor/huma/v2/humatest"
)

func TestValhallaServiceURLs(t *testing.T) {
	t.Parallel()

	statusURL, routeURL, heightURL, err := valhallaServiceURLs("https://valhalla.local:8002/base/route/?foo=bar#frag")
	if err != nil {
		t.Fatalf("valhallaServiceURLs error: %v", err)
	}
	if statusURL != "https://valhalla.local:8002/base/status" ||
		routeURL != "https://valhalla.local:8002/base/route" ||
		heightURL != "https://valhalla.local:8002/base/height" {
		t.Fatalf("unexpected URLs: status=%q route=%q height=%q", statusURL, routeURL, heightURL)
	}

	s2, r2, err := valhallaEndpoints("http://127.0.0.1:8002/status")
	if err != nil || s2 != "http://127.0.0.1:8002/status" || r2 != "http://127.0.0.1:8002/route" {
		t.Fatalf("valhallaEndpoints = (%q, %q, %v)", s2, r2, err)
	}

	for _, bad := range []string{"", "   ", "ftp://valhalla.local", "https://user:pass@valhalla.local", "http:///missing-host"} {
		if _, _, _, err := valhallaServiceURLs(bad); err == nil {
			t.Errorf("expected error for invalid Valhalla URL %q", bad)
		}
	}
}

func TestRouteAPIValidation(t *testing.T) {
	t.Parallel()

	t.Run("unconfigured routing returns 503", func(t *testing.T) {
		t.Parallel()
		_, api := humatest.New(t, huma.DefaultConfig("Talus Test", "1.0.0"))
		registerRouteAPI(api, t.TempDir(), map[string]string{}, serverConfig{})
		resp := api.Post("/api/route", strings.NewReader(`{"waypoints":[{"longitude":-106.3,"latitude":39.2},{"longitude":-106.2,"latitude":39.3}]}`))
		if resp.Code != http.StatusServiceUnavailable {
			t.Fatalf("status = %d, want 503", resp.Code)
		}
	})

	t.Run("invalid routing URL returns 503", func(t *testing.T) {
		t.Parallel()
		_, api := humatest.New(t, huma.DefaultConfig("Talus Test", "1.0.0"))
		registerRouteAPI(api, t.TempDir(), map[string]string{"ROUTING": "ftp://bad"}, serverConfig{})
		resp := api.Post("/api/route", strings.NewReader(`{"waypoints":[{"longitude":-106.3,"latitude":39.2},{"longitude":-106.2,"latitude":39.3}]}`))
		if resp.Code != http.StatusServiceUnavailable {
			t.Fatalf("status = %d, want 503", resp.Code)
		}
	})

	t.Run("rejects unsupported costing, <2 waypoints, and out-of-range coordinates", func(t *testing.T) {
		t.Parallel()
		_, api := humatest.New(t, huma.DefaultConfig("Talus Test", "1.0.0"))
		registerRouteAPI(api, t.TempDir(), map[string]string{"ROUTING": "http://127.0.0.1:8002"}, serverConfig{})

		if resp := api.Post("/api/route", strings.NewReader(`{"costing":"submarine","waypoints":[{"longitude":-106.3,"latitude":39.2},{"longitude":-106.2,"latitude":39.3}]}`)); resp.Code != http.StatusUnprocessableEntity && resp.Code != http.StatusBadRequest {
			t.Fatalf("unsupported costing status = %d, want 400 or 422", resp.Code)
		}
		if resp := api.Post("/api/route", strings.NewReader(`{"waypoints":[{"longitude":-106.3,"latitude":39.2}]}`)); resp.Code != http.StatusUnprocessableEntity && resp.Code != http.StatusBadRequest {
			t.Fatalf("single waypoint status = %d, want 400 or 422", resp.Code)
		}
		if resp := api.Post("/api/route", strings.NewReader(`{"waypoints":[{"longitude":-181,"latitude":39.2},{"longitude":-106.2,"latitude":39.3}]}`)); resp.Code != http.StatusUnprocessableEntity && resp.Code != http.StatusBadRequest {
			t.Fatalf("out-of-range lon status = %d, want 400 or 422", resp.Code)
		}
	})
}
