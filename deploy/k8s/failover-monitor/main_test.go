package main

import (
	"bytes"
	"log"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestMissingTokenAllowsDryRunButNotWrites(t *testing.T) {
	path := filepath.Join(t.TempDir(), "missing-token")
	var logs bytes.Buffer
	logger := log.New(&logs, "", 0)

	client, err := loadRecordClient(Config{}, path, logger)
	if err != nil || client != nil {
		t.Fatalf("dry-run without a token should continue without a Cloudflare client: client=%v err=%v", client, err)
	}
	if !strings.Contains(logs.String(), "record_validation_skipped reason=token_missing mode=dry-run") {
		t.Fatalf("missing token should be explicit in logs: %s", logs.String())
	}

	_, err = loadRecordClient(Config{WritesEnabled: true}, path, logger)
	if err == nil {
		t.Fatal("writes must fail closed when the Cloudflare token is missing")
	}
}

func TestEmptyTokenAllowsDryRunButNotWrites(t *testing.T) {
	path := filepath.Join(t.TempDir(), "token")
	if err := os.WriteFile(path, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	var logs bytes.Buffer
	logger := log.New(&logs, "", 0)

	client, err := loadRecordClient(Config{}, path, logger)
	if err != nil || client != nil {
		t.Fatalf("dry-run with an empty token should continue without a Cloudflare client: client=%v err=%v", client, err)
	}
	if !strings.Contains(logs.String(), "record_validation_skipped reason=token_empty mode=dry-run") {
		t.Fatalf("empty token should be explicit in logs: %s", logs.String())
	}

	_, err = loadRecordClient(Config{WritesEnabled: true}, path, logger)
	if err == nil {
		t.Fatal("writes must fail closed when the Cloudflare token is empty")
	}
}

func TestLoadConfigDefaultsToProductionRecordAndNamespace(t *testing.T) {
	t.Setenv("CLOUDFLARE_ZONE_ID", strings.Repeat("a", 32))
	t.Setenv("CLOUDFLARE_RECORD_ID", strings.Repeat("b", 32))
	t.Setenv("PAGES_TARGET", "pages.example.test")
	t.Setenv("TUNNEL_TARGET", "tunnel.example.test")
	t.Setenv("PAGES_IP", "192.0.2.10")
	t.Setenv("INITIAL_TARGET", "pages.example.test")
	t.Setenv("RECORD_NAME", "")
	t.Setenv("MONITOR_NAMESPACE", "")
	t.Setenv("POD_NAMESPACE", "")
	t.Setenv("WRITES_ENABLED", "")
	t.Setenv("FAILBACK_ENABLED", "")

	config, err := loadConfig()
	if err != nil {
		t.Fatal(err)
	}
	if config.RecordName != productionRecordName || config.Namespace != productionNamespace {
		t.Fatalf("default record name=%q namespace=%q, want %q and %q", config.RecordName, config.Namespace, productionRecordName, productionNamespace)
	}
}

func TestConfigRejectsProductionRecordOutsideProductionNamespace(t *testing.T) {
	config := testOverlayConfig()
	config.RecordName = productionRecordName
	if err := config.Validate(); err == nil || !strings.Contains(err.Error(), "cannot be web.teagram.io outside the production namespace") {
		t.Fatalf("validation error = %v, want explicit production-record refusal", err)
	}
}

func TestLoadConfigRejectsProductionHostnameWhenTestNamespaceIsSpoofed(t *testing.T) {
	t.Setenv("CLOUDFLARE_ZONE_ID", strings.Repeat("a", 32))
	t.Setenv("CLOUDFLARE_RECORD_ID", strings.Repeat("b", 32))
	t.Setenv("RECORD_NAME", productionRecordName)
	t.Setenv("MONITOR_NAMESPACE", productionNamespace)
	t.Setenv("POD_NAMESPACE", "web-failover-test")
	t.Setenv("PAGES_TARGET", "pages.example.test")
	t.Setenv("TUNNEL_TARGET", "tunnel.example.test")
	t.Setenv("PAGES_IP", "192.0.2.10")
	t.Setenv("INITIAL_TARGET", "pages.example.test")
	t.Setenv("WRITES_ENABLED", "true")
	t.Setenv("FAILBACK_ENABLED", "true")

	if _, err := loadConfig(); err == nil || !strings.Contains(err.Error(), "web.teagram.io") {
		t.Fatalf("validation error = %v, want production hostname refusal for test pod", err)
	}
}
