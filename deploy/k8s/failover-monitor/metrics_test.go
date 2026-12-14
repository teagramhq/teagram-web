package main

import (
	"context"
	"log"
	"net/http/httptest"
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

func TestMetricsExposeConfiguredWritesAndFailbackMode(t *testing.T) {
	config := testConfig()
	config.WritesEnabled = true
	config.FailbackEnabled = false
	body := scrapeMetrics(t, config)

	for _, want := range []string{
		"# HELP web_failover_writes_enabled ",
		"# TYPE web_failover_writes_enabled gauge\n",
		"web_failover_writes_enabled 1\n",
		"# HELP web_failover_failback_enabled ",
		"# TYPE web_failover_failback_enabled gauge\n",
		"web_failover_failback_enabled 0\n",
	} {
		if !strings.Contains(body, want) {
			t.Fatalf("metrics missing %q:\n%s", want, body)
		}
	}
}

func TestMetricsExposeDefaultWritesAndFailbackMode(t *testing.T) {
	config := testConfig()
	config.WritesEnabled = false
	config.FailbackEnabled = true
	body := scrapeMetrics(t, config)

	for _, want := range []string{
		"web_failover_writes_enabled 0\n",
		"web_failover_failback_enabled 1\n",
	} {
		if !strings.Contains(body, want) {
			t.Fatalf("metrics missing %q:\n%s", want, body)
		}
	}
}
