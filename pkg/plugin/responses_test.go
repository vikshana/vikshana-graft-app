package plugin

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/grafana/grafana-plugin-sdk-go/backend"
	"github.com/stretchr/testify/require"
)

func TestDirectResponsesRequiresSignedInUserAndSecureCredential(t *testing.T) {
	settings := &backend.AppInstanceSettings{
		JSONData:                []byte(`{"directCopilot":true}`),
		DecryptedSecureJSONData: map[string]string{"copilotPat": "fixture-credential"},
	}
	for _, tc := range []struct {
		user   *backend.User
		status int
	}{
		{nil, http.StatusForbidden},
		{&backend.User{Login: "anonymous"}, http.StatusForbidden},
		{&backend.User{Login: "viewer"}, http.StatusOK},
	} {
		w := httptest.NewRecorder()
		r := httptest.NewRequest(http.MethodGet, "/responses", nil)
		serveResponses(w, r, backend.PluginContext{User: tc.user, AppInstanceSettings: settings})
		require.Equal(t, tc.status, w.Code)
		require.NotContains(t, w.Body.String(), "fixture-credential")
	}
	settings.DecryptedSecureJSONData = nil
	w := httptest.NewRecorder()
	serveResponses(w, httptest.NewRequest(http.MethodPost, "/responses", nil),
		backend.PluginContext{User: &backend.User{Login: "viewer"}, AppInstanceSettings: settings})
	require.Equal(t, http.StatusServiceUnavailable, w.Code)
}

func TestResponsesForwardsStatelessLunaRequest(t *testing.T) {
	requests := make(chan map[string]any, 1)
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/responses" || r.Header.Get("Authorization") != "" {
			http.Error(w, "unexpected adapter request", http.StatusBadRequest)
			return
		}
		var body map[string]any
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
			http.Error(w, "invalid JSON", http.StatusBadRequest)
			return
		}
		requests <- body
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"output":[{"type":"reasoning","encrypted_content":"fixture-state"}]}`))
	}))
	defer upstream.Close()

	r := httptest.NewRequest(http.MethodPost, "/responses", strings.NewReader(`{"input":[{"role":"user","content":"list dashboards"}],"model":"other","store":true,"max_output_tokens":99999}`))
	w := httptest.NewRecorder()
	forwardResponses(w, r, upstream.Client(), upstream.URL+"/responses", nil)

	require.Equal(t, http.StatusOK, w.Code)
	require.Contains(t, w.Body.String(), "fixture-state")
	body := <-requests
	require.Equal(t, "gpt-6-luna", body["model"])
	require.Equal(t, false, body["store"])
	require.Equal(t, []any{"reasoning.encrypted_content"}, body["include"])
	require.Equal(t, float64(4096), body["max_output_tokens"])
}

func TestDirectResponsesSendsCredentialOnlyInTheUpstreamHeader(t *testing.T) {
	headers := make(chan http.Header, 1)
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		headers <- r.Header
		_, _ = w.Write([]byte(`{"status":"completed","output":[]}`))
	}))
	defer upstream.Close()
	w := httptest.NewRecorder()
	r := httptest.NewRequest(http.MethodPost, "/responses", strings.NewReader(`{"input":[{"role":"user","content":"test"}]}`))
	forwardResponses(w, r, upstream.Client(), upstream.URL, copilotHeaders("fixture-credential"))

	require.Equal(t, http.StatusOK, w.Code)
	forwarded := <-headers
	require.Equal(t, "Bearer fixture-credential", forwarded.Get("Authorization"))
	require.Equal(t, "copilot-developer-cli", forwarded.Get("Copilot-Integration-Id"))
	require.Equal(t, "user", forwarded.Get("X-Initiator"))
	require.NotContains(t, w.Body.String(), "fixture-credential")
}

func TestResponsesRejectsHostedToolsAndUnconfiguredRequests(t *testing.T) {
	for _, tc := range []struct {
		body, endpoint string
		status         int
	}{
		{`{"input":[{}],"tools":[{"type":"web_search"}]}`, "http://unused.invalid/responses", http.StatusBadRequest},
		{`{"input":[{}]}`, "", http.StatusServiceUnavailable},
		{`{"input":[{}]} {}`, "http://unused.invalid/responses", http.StatusBadRequest},
	} {
		r := httptest.NewRequest(http.MethodPost, "/responses", strings.NewReader(tc.body))
		w := httptest.NewRecorder()
		forwardResponses(w, r, nil, tc.endpoint, nil)
		require.Equal(t, tc.status, w.Code)
	}
}
