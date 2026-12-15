package plugin

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/stretchr/testify/require"
)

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
	forwardResponses(w, r, upstream.Client(), upstream.URL+"/responses")

	require.Equal(t, http.StatusOK, w.Code)
	require.Contains(t, w.Body.String(), "fixture-state")
	body := <-requests
	require.Equal(t, "gpt-6-luna", body["model"])
	require.Equal(t, false, body["store"])
	require.Equal(t, []any{"reasoning.encrypted_content"}, body["include"])
	require.Equal(t, float64(4096), body["max_output_tokens"])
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
		forwardResponses(w, r, nil, tc.endpoint)
		require.Equal(t, tc.status, w.Code)
	}
}
