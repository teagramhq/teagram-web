package main

import (
	"context"
	"crypto/tls"
	"crypto/x509"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"time"
)

type deploymentVersion struct {
	SourceCommit   string `json:"sourceCommit"`
	ArtifactDigest string `json:"artifactDigest"`
}

func probePages(ctx context.Context, config Config) error {
	probeHostname, err := pagesProbeHostname(config)
	if err != nil {
		return safeDiagnostic("pages_probe_hostname_invalid")
	}
	client := newProbeClient(nil, directPageDialContext(config, "443"), probeHostname, config.PagesTarget)
	return probeWithClient(ctx, client, probeHostname)
}

func pagesProbeHostname(config Config) (string, error) {
	hostname := config.RecordName
	if config.isTestInstance() {
		hostname = productionRecordName
	}
	return normalizeDNSName(hostname)
}

func directPageDialContext(config Config, port string) func(context.Context, string, string) (net.Conn, error) {
	dialer := &net.Dialer{Timeout: 3 * time.Second, KeepAlive: 30 * time.Second}
	return func(ctx context.Context, network, _ string) (net.Conn, error) {
		return dialer.DialContext(ctx, network, net.JoinHostPort(config.PagesIP, port))
	}
}

func newProbeClient(roots *x509.CertPool, dialContext func(context.Context, string, string) (net.Conn, error), hostname, pagesTarget string) *http.Client {
	transport := &http.Transport{
		Proxy:               nil,
		DisableKeepAlives:   true,
		TLSHandshakeTimeout: 4 * time.Second,
		TLSClientConfig: &tls.Config{
			MinVersion: tls.VersionTLS12,
			ServerName: hostname,
			// Go's default verifier accepts one DNS name. This callback runs full x509.Verify
			// checks for the explicit Pages names, including trust, validity, and server auth.
			InsecureSkipVerify: true,
			VerifyConnection: func(state tls.ConnectionState) error {
				return verifyPagesCertificate(state.PeerCertificates, roots, hostname, pagesTarget)
			},
		},
		DialContext: dialContext,
	}
	return &http.Client{
		Transport: transport,
		Timeout:   time.Duration(probeTimeout),
		CheckRedirect: func(_ *http.Request, _ []*http.Request) error {
			return http.ErrUseLastResponse
		},
	}
}

func verifyPagesCertificate(peerCertificates []*x509.Certificate, roots *x509.CertPool, hostname, pagesTarget string) error {
	if len(peerCertificates) == 0 {
		return safeDiagnostic("tls_verification_failed")
	}
	intermediates := x509.NewCertPool()
	for _, certificate := range peerCertificates[1:] {
		intermediates.AddCert(certificate)
	}

	var lastError error
	for _, dnsName := range []string{hostname, pagesTarget} {
		if dnsName == "" {
			continue
		}
		_, err := peerCertificates[0].Verify(x509.VerifyOptions{
			Roots:         roots,
			Intermediates: intermediates,
			DNSName:       dnsName,
			KeyUsages:     []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth},
		})
		if err == nil {
			return nil
		}
		lastError = err
	}
	if lastError == nil {
		return safeDiagnostic("tls_verification_failed")
	}
	return safeDiagnosticWrap("tls_verification_failed", fmt.Errorf("Pages certificate is not trusted for either allowed hostname: %w", lastError))
}

func probeWithClient(ctx context.Context, client *http.Client, hostname string) error {
	pageURL, err := url.Parse("https://" + hostname + versionPath)
	if err != nil {
		return safeDiagnostic("pages_probe_url_invalid")
	}
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, pageURL.String(), nil)
	if err != nil {
		return safeDiagnostic("pages_probe_request_invalid")
	}
	request.Host = hostname
	request.Header.Set("Accept", "application/json")

	response, err := client.Do(request)
	if err != nil {
		return fmt.Errorf("Pages HTTPS probe failed: %w", err)
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		return safeDiagnostic(fmt.Sprintf("pages_http_status_%d", response.StatusCode))
	}
	body, err := io.ReadAll(io.LimitReader(response.Body, 16*1024+1))
	if err != nil {
		return fmt.Errorf("Pages version response read failed: %w", err)
	}
	if len(body) > 16*1024 {
		return safeDiagnostic("pages_version_response_too_large")
	}
	var version deploymentVersion
	if err := json.Unmarshal(body, &version); err != nil {
		return safeDiagnostic("pages_version_response_invalid_json")
	}
	if !commitPattern.MatchString(version.SourceCommit) || !digestPattern.MatchString(version.ArtifactDigest) {
		return safeDiagnostic("pages_version_identity_invalid")
	}
	return nil
}
