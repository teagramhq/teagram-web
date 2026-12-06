package main

import (
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"math/big"
	"net"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"
)

const validProbeVersionResponse = `{"sourceCommit":"0123456789abcdef0123456789abcdef01234567","artifactDigest":"sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"}`
const testRecordName = "failover-test.teagram.io"

func TestPagesProbeUsesThePagesHostnameForAnIsolatedRecord(t *testing.T) {
	for _, test := range []struct {
		name     string
		dnsNames []string
	}{
		{name: "GitHub Pages wildcard", dnsNames: []string{"*.github.io"}},
		{name: "configured Pages domain", dnsNames: []string{productionRecordName}},
	} {
		t.Run(test.name, func(t *testing.T) {
			config := testOverlayConfig()
			config.PagesTarget = "teagramhq.github.io"
			if config.RecordName != testRecordName {
				t.Fatalf("isolated DNS record name = %q, want %q", config.RecordName, testRecordName)
			}
			probeHostname, err := pagesProbeHostname(config)
			if err != nil {
				t.Fatal(err)
			}
			if probeHostname != productionRecordName {
				t.Fatalf("isolated probe hostname = %q, want %q", probeHostname, productionRecordName)
			}
			certificate, roots := probeTestCertificate(t, test.dnsNames, time.Now().Add(time.Hour), false, true, []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth})

			var sawHost atomic.Bool
			var sawServerName atomic.Bool
			port := startProbeTestServer(t, certificate, http.StatusOK, validProbeVersionResponse, func(request *http.Request) {
				sawHost.Store(request.Host == probeHostname)
				sawServerName.Store(request.TLS != nil && request.TLS.ServerName == probeHostname)
			})
			client := newProbeClient(roots, directPageDialContext(config, port), probeHostname, config.PagesTarget)

			if err := probeWithClient(context.Background(), client, probeHostname); err != nil {
				t.Fatalf("verified Pages probe failed: %v", err)
			}
			if !sawHost.Load() || !sawServerName.Load() {
				t.Fatalf("probe host=%t SNI=%t, want both to use %s", sawHost.Load(), sawServerName.Load(), probeHostname)
			}
		})
	}
}

func TestPagesProbeKeepsTheConfiguredProductionHostname(t *testing.T) {
	config := testConfig()
	config.RecordName = "pages-custom.example.test"
	probeHostname, err := pagesProbeHostname(config)
	if err != nil {
		t.Fatal(err)
	}
	if probeHostname != config.RecordName {
		t.Fatalf("production probe hostname = %q, want configured record name %q", probeHostname, config.RecordName)
	}
}

func TestPagesProbeRejectsInvalidCertificates(t *testing.T) {
	for _, test := range []struct {
		name             string
		dnsNames         []string
		pagesTarget      string
		notAfter         time.Time
		selfSigned       bool
		trustedRoot      bool
		extKeyUsage      []x509.ExtKeyUsage
		wantFailureCause string
	}{
		{
			name:             "expired",
			dnsNames:         []string{productionRecordName},
			notAfter:         time.Now().Add(-time.Hour),
			trustedRoot:      true,
			wantFailureCause: "tls_verification_failed",
		},
		{
			name:             "expired Pages-target wildcard",
			dnsNames:         []string{"*.github.io"},
			pagesTarget:      "teagramhq.github.io",
			notAfter:         time.Now().Add(-time.Hour),
			trustedRoot:      true,
			wantFailureCause: "tls_verification_failed",
		},
		{
			name:             "self-signed",
			dnsNames:         []string{productionRecordName},
			notAfter:         time.Now().Add(time.Hour),
			selfSigned:       true,
			wantFailureCause: "tls_verification_failed",
		},
		{
			name:             "self-signed Pages-target wildcard",
			dnsNames:         []string{"*.github.io"},
			pagesTarget:      "teagramhq.github.io",
			notAfter:         time.Now().Add(time.Hour),
			selfSigned:       true,
			wantFailureCause: "tls_verification_failed",
		},
		{
			name:             "untrusted issuer",
			dnsNames:         []string{productionRecordName},
			notAfter:         time.Now().Add(time.Hour),
			wantFailureCause: "tls_verification_failed",
		},
		{
			name:             "untrusted Pages-target wildcard issuer",
			dnsNames:         []string{"*.github.io"},
			pagesTarget:      "teagramhq.github.io",
			notAfter:         time.Now().Add(time.Hour),
			wantFailureCause: "tls_verification_failed",
		},
		{
			name:             "neither allowed hostname",
			dnsNames:         []string{"wrong.example.test"},
			notAfter:         time.Now().Add(time.Hour),
			trustedRoot:      true,
			wantFailureCause: "tls_verification_failed",
		},
		{
			name:             "wildcard outside configured Pages target",
			dnsNames:         []string{"*.github.io"},
			pagesTarget:      "pages.example.test",
			notAfter:         time.Now().Add(time.Hour),
			trustedRoot:      true,
			wantFailureCause: "tls_verification_failed",
		},
		{
			name:             "client-auth-only Pages-target wildcard",
			dnsNames:         []string{"*.github.io"},
			notAfter:         time.Now().Add(time.Hour),
			trustedRoot:      true,
			extKeyUsage:      []x509.ExtKeyUsage{x509.ExtKeyUsageClientAuth},
			wantFailureCause: "tls_verification_failed",
		},
	} {
		t.Run(test.name, func(t *testing.T) {
			config := testOverlayConfig()
			config.PagesTarget = "teagramhq.github.io"
			if test.pagesTarget != "" {
				config.PagesTarget = test.pagesTarget
			}
			extKeyUsage := test.extKeyUsage
			if len(extKeyUsage) == 0 {
				extKeyUsage = []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth}
			}
			certificate, roots := probeTestCertificate(t, test.dnsNames, test.notAfter, test.selfSigned, test.trustedRoot, extKeyUsage)
			port := startProbeTestServer(t, certificate, http.StatusOK, validProbeVersionResponse, nil)
			probeHostname, err := pagesProbeHostname(config)
			if err != nil {
				t.Fatal(err)
			}
			client := newProbeClient(roots, directPageDialContext(config, port), probeHostname, config.PagesTarget)

			err = probeWithClient(context.Background(), client, probeHostname)
			if err == nil {
				t.Fatal("probe accepted an invalid certificate")
			}
			if got := safeFailureCause(err); got != test.wantFailureCause {
				t.Fatalf("certificate failure cause = %q, want %q", got, test.wantFailureCause)
			}
		})
	}
}

func TestPagesProbeStillRejectsAnUnexpectedVersionResponse(t *testing.T) {
	config := testOverlayConfig()
	probeHostname, err := pagesProbeHostname(config)
	if err != nil {
		t.Fatal(err)
	}
	certificate, roots := probeTestCertificate(t, []string{probeHostname}, time.Now().Add(time.Hour), false, true, []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth})
	port := startProbeTestServer(t, certificate, http.StatusOK, `{}`, nil)
	client := newProbeClient(roots, directPageDialContext(config, port), probeHostname, config.PagesTarget)

	err = probeWithClient(context.Background(), client, probeHostname)
	if got := safeFailureCause(err); got != "pages_version_identity_invalid" {
		t.Fatalf("unexpected version response cause = %q, want pages_version_identity_invalid", got)
	}
}

func startProbeTestServer(t *testing.T, certificate tls.Certificate, status int, body string, observe func(*http.Request)) string {
	t.Helper()
	server := httptest.NewUnstartedServer(http.HandlerFunc(func(response http.ResponseWriter, request *http.Request) {
		if observe != nil {
			observe(request)
		}
		response.Header().Set("Content-Type", "application/json")
		response.WriteHeader(status)
		if _, err := response.Write([]byte(body)); err != nil {
			t.Errorf("write probe response: %v", err)
		}
	}))
	server.TLS = &tls.Config{Certificates: []tls.Certificate{certificate}}
	server.StartTLS()
	t.Cleanup(server.Close)

	_, port, err := net.SplitHostPort(server.Listener.Addr().String())
	if err != nil {
		t.Fatal(err)
	}
	return port
}

func probeTestCertificate(t *testing.T, dnsNames []string, notAfter time.Time, selfSigned, trustedRoot bool, extKeyUsage []x509.ExtKeyUsage) (tls.Certificate, *x509.CertPool) {
	t.Helper()
	leafKey, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	leafTemplate := &x509.Certificate{
		SerialNumber:          big.NewInt(3),
		Subject:               pkix.Name{CommonName: dnsNames[0]},
		DNSNames:              dnsNames,
		NotBefore:             time.Now().Add(-time.Hour),
		NotAfter:              notAfter,
		KeyUsage:              x509.KeyUsageDigitalSignature,
		ExtKeyUsage:           extKeyUsage,
		BasicConstraintsValid: true,
	}

	var certificateDER []byte
	var intermediateDER []byte
	roots := x509.NewCertPool()
	if selfSigned {
		certificateDER, err = x509.CreateCertificate(rand.Reader, leafTemplate, leafTemplate, &leafKey.PublicKey, leafKey)
	} else {
		rootKey, keyErr := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
		if keyErr != nil {
			t.Fatal(keyErr)
		}
		rootTemplate := &x509.Certificate{
			SerialNumber:          big.NewInt(1),
			Subject:               pkix.Name{CommonName: "Probe test root"},
			NotBefore:             time.Now().Add(-time.Hour),
			NotAfter:              time.Now().Add(24 * time.Hour),
			KeyUsage:              x509.KeyUsageCertSign | x509.KeyUsageDigitalSignature,
			BasicConstraintsValid: true,
			IsCA:                  true,
		}
		rootDER, rootErr := x509.CreateCertificate(rand.Reader, rootTemplate, rootTemplate, &rootKey.PublicKey, rootKey)
		if rootErr != nil {
			t.Fatal(rootErr)
		}
		intermediateKey, keyErr := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
		if keyErr != nil {
			t.Fatal(keyErr)
		}
		intermediateTemplate := &x509.Certificate{
			SerialNumber:          big.NewInt(2),
			Subject:               pkix.Name{CommonName: "Probe test intermediate"},
			NotBefore:             time.Now().Add(-time.Hour),
			NotAfter:              time.Now().Add(12 * time.Hour),
			KeyUsage:              x509.KeyUsageCertSign | x509.KeyUsageDigitalSignature,
			BasicConstraintsValid: true,
			IsCA:                  true,
			MaxPathLen:            0,
			MaxPathLenZero:        true,
		}
		intermediateDER, err = x509.CreateCertificate(rand.Reader, intermediateTemplate, rootTemplate, &intermediateKey.PublicKey, rootKey)
		if err != nil {
			t.Fatal(err)
		}
		if trustedRoot {
			root, parseErr := x509.ParseCertificate(rootDER)
			if parseErr != nil {
				t.Fatal(parseErr)
			}
			roots.AddCert(root)
		}
		certificateDER, err = x509.CreateCertificate(rand.Reader, leafTemplate, intermediateTemplate, &leafKey.PublicKey, intermediateKey)
	}
	if err != nil {
		t.Fatal(err)
	}
	certificateChain := [][]byte{certificateDER}
	if len(intermediateDER) > 0 {
		certificateChain = append(certificateChain, intermediateDER)
	}
	certificate := tls.Certificate{Certificate: certificateChain, PrivateKey: leafKey}
	return certificate, roots
}
