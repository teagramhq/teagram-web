package main

import (
	"context"
	"log"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
)

func scrapeMetrics(t *testing.T, config Config) string {
	t.Helper()
	controller, err := NewController(context.Background(), config, &fakeRecordClient{}, nil, log.New(&strings.Builder{}, "", 0), NewMetrics())
	if err != nil {
		t.Fatal(err)
	}
	response := httptest.NewRecorder()
	controller.metricsHandler().ServeHTTP(response, httptest.NewRequest("GET", "/metrics", nil))
	return response.Body.String()
}

func setStartupEnv(t *testing.T, writes, failback string) {
	t.Helper()
	t.Setenv("CLOUDFLARE_ZONE_ID", strings.Repeat("a", 32))
	t.Setenv("CLOUDFLARE_RECORD_ID", strings.Repeat("b", 32))
	t.Setenv("PAGES_TARGET", "pages.example.test")
	t.Setenv("TUNNEL_TARGET", "tunnel.example.test")
	t.Setenv("PAGES_IP", "192.0.2.10")
	t.Setenv("INITIAL_TARGET", "pages.example.test")
	t.Setenv("RECORD_NAME", "")
	t.Setenv("MONITOR_NAMESPACE", "")
	t.Setenv("POD_NAMESPACE", "")
	setOptionalEnv(t, "WRITES_ENABLED", writes)
	setOptionalEnv(t, "FAILBACK_ENABLED", failback)
}

// setOptionalEnv sets key to value, or leaves it unset when value is empty.
func setOptionalEnv(t *testing.T, key, value string) {
	t.Helper()
	t.Setenv(key, "")
	if value == "" {
		if err := os.Unsetenv(key); err != nil {
			t.Fatal(err)
		}
		return
	}
	t.Setenv(key, value)
}

func TestMetricsExposeStartupWritesAndFailbackMode(t *testing.T) {
	tests := []struct {
		name         string
		writes       string
		failback     string
		wantWrites   string
		wantFailback string
	}{
		{name: "defaults when unset", wantWrites: "0", wantFailback: "1"},
		{name: "writes on and failback off", writes: "true", failback: "false", wantWrites: "1", wantFailback: "0"},
	}

	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			setStartupEnv(t, test.writes, test.failback)
			config, err := loadConfig()
			if err != nil {
				t.Fatal(err)
			}
			body := scrapeMetrics(t, config)

			for _, want := range []string{
				"# HELP web_failover_writes_enabled ",
				"# TYPE web_failover_writes_enabled gauge\n",
				"web_failover_writes_enabled " + test.wantWrites + "\n",
				"# HELP web_failover_failback_enabled ",
				"# TYPE web_failover_failback_enabled gauge\n",
				"web_failover_failback_enabled " + test.wantFailback + "\n",
			} {
				if !strings.Contains(body, want) {
					t.Fatalf("metrics missing %q:\n%s", want, body)
				}
			}
		})
	}
}
