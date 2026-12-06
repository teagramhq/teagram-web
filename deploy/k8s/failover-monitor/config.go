package main

import (
	"fmt"
	"net"
	"os"
	"regexp"
	"strconv"
	"strings"
	"time"
)

const (
	productionRecordName = "web.teagram.io"
	productionNamespace  = "web-failover"
	recordType           = "CNAME"
	versionPath          = "/mtproto-target.json"
	stateConfigMap       = "web-failover-state"
	tokenFile            = "/run/credentials/cloudflare/token"
	probeInterval        = 20 * time.Second
	probeTimeout         = 8 * time.Second
	failbackWindow       = 10 * time.Minute
	changeWindow         = time.Hour
	maxChanges           = 3
)

var (
	cloudflareIDPattern = regexp.MustCompile(`^[0-9a-f]{32}$`)
	dnsNamePattern      = regexp.MustCompile(`(?i)^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}\.?$`)
	namespacePattern    = regexp.MustCompile(`^[a-z0-9](?:[-a-z0-9]{0,61}[a-z0-9])?$`)
	commitPattern       = regexp.MustCompile(`^[0-9a-f]{40}$`)
	digestPattern       = regexp.MustCompile(`^sha256:[0-9a-f]{64}$`)
)

type Config struct {
	ZoneID          string
	RecordID        string
	RecordName      string
	Namespace       string
	PodNamespace    string
	PagesTarget     string
	TunnelTarget    string
	PagesIP         string
	InitialTarget   string
	WritesEnabled   bool
	FailbackEnabled bool
}

func loadConfig() (Config, error) {
	var config Config
	var err error

	if config.ZoneID, err = requiredEnv("CLOUDFLARE_ZONE_ID"); err != nil {
		return config, err
	}
	if config.RecordID, err = requiredEnv("CLOUDFLARE_RECORD_ID"); err != nil {
		return config, err
	}
	config.RecordName = optionalString("RECORD_NAME", productionRecordName)
	config.Namespace = optionalString("MONITOR_NAMESPACE", productionNamespace)
	config.PodNamespace = optionalString("POD_NAMESPACE", "")
	if config.PagesTarget, err = requiredEnv("PAGES_TARGET"); err != nil {
		return config, err
	}
	if config.TunnelTarget, err = requiredEnv("TUNNEL_TARGET"); err != nil {
		return config, err
	}
	if config.PagesIP, err = requiredEnv("PAGES_IP"); err != nil {
		return config, err
	}
	if config.InitialTarget, err = requiredEnv("INITIAL_TARGET"); err != nil {
		return config, err
	}

	if config.WritesEnabled, err = optionalBool("WRITES_ENABLED", false); err != nil {
		return config, err
	}
	if config.FailbackEnabled, err = optionalBool("FAILBACK_ENABLED", true); err != nil {
		return config, err
	}
	if err := config.Validate(); err != nil {
		return config, err
	}
	return config, nil
}

func (config Config) Validate() error {
	if !cloudflareIDPattern.MatchString(config.ZoneID) {
		return fmt.Errorf("CLOUDFLARE_ZONE_ID must be a 32-character lowercase hexadecimal ID")
	}
	if !cloudflareIDPattern.MatchString(config.RecordID) {
		return fmt.Errorf("CLOUDFLARE_RECORD_ID must be a 32-character lowercase hexadecimal ID")
	}
	recordName, err := normalizeDNSName(config.RecordName)
	if err != nil {
		return fmt.Errorf("RECORD_NAME is invalid: %w", err)
	}
	if !namespacePattern.MatchString(config.Namespace) {
		return fmt.Errorf("MONITOR_NAMESPACE must be a DNS label")
	}
	if config.PodNamespace != "" && !namespacePattern.MatchString(config.PodNamespace) {
		return fmt.Errorf("POD_NAMESPACE must be a DNS label")
	}
	if config.isTestInstance() && recordName == productionRecordName {
		return fmt.Errorf("RECORD_NAME cannot be web.teagram.io outside the production namespace web-failover")
	}
	if config.PodNamespace == "" {
		if config.Namespace != productionNamespace {
			return fmt.Errorf("POD_NAMESPACE is required outside the production namespace")
		}
	} else if config.Namespace != config.PodNamespace {
		return fmt.Errorf("MONITOR_NAMESPACE must match the pod namespace")
	}
	pagesTarget, err := normalizeTarget(config.PagesTarget)
	if err != nil {
		return fmt.Errorf("PAGES_TARGET is invalid: %w", err)
	}
	tunnelTarget, err := normalizeTarget(config.TunnelTarget)
	if err != nil {
		return fmt.Errorf("TUNNEL_TARGET is invalid: %w", err)
	}
	if pagesTarget == tunnelTarget {
		return fmt.Errorf("PAGES_TARGET and TUNNEL_TARGET must be different")
	}
	if net.ParseIP(config.PagesIP) == nil {
		return fmt.Errorf("PAGES_IP must be an IP address")
	}
	initialTarget, err := normalizeTarget(config.InitialTarget)
	if err != nil {
		return fmt.Errorf("INITIAL_TARGET is invalid: %w", err)
	}
	if initialTarget != pagesTarget && initialTarget != tunnelTarget {
		return fmt.Errorf("INITIAL_TARGET must match one of the two allowed targets")
	}
	return nil
}

func (config Config) isTestInstance() bool {
	return config.PodNamespace != "" && config.PodNamespace != productionNamespace
}

func normalizeTarget(target string) (string, error) {
	return normalizeDNSName(strings.TrimSpace(target))
}

func normalizeDNSName(name string) (string, error) {
	name = strings.ToLower(strings.TrimSuffix(name, "."))
	if !dnsNamePattern.MatchString(name) {
		return "", fmt.Errorf("expected a DNS name")
	}
	return name, nil
}

func requiredEnv(key string) (string, error) {
	value := strings.TrimSpace(os.Getenv(key))
	if value == "" {
		return "", fmt.Errorf("%s is required", key)
	}
	return value, nil
}

func optionalString(key, fallback string) string {
	value := strings.TrimSpace(os.Getenv(key))
	if value == "" {
		return fallback
	}
	return value
}

func optionalBool(key string, fallback bool) (bool, error) {
	value := strings.TrimSpace(os.Getenv(key))
	if value == "" {
		return fallback, nil
	}
	parsed, err := strconv.ParseBool(value)
	if err != nil {
		return false, fmt.Errorf("%s must be true or false", key)
	}
	return parsed, nil
}
