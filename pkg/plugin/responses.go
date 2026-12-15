package plugin

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"os"
	"time"
)

const responsesBodyLimit = 2 << 20

var responsesClient = &http.Client{
	Timeout: 90 * time.Second,
	CheckRedirect: func(_ *http.Request, _ []*http.Request) error {
		return http.ErrUseLastResponse
	},
}

func (a *App) handleResponses(w http.ResponseWriter, r *http.Request) {
	forwardResponses(w, r, responsesClient, os.Getenv("GF_PLUGIN_RESPONSES_URL"))
}

func forwardResponses(w http.ResponseWriter, r *http.Request, client *http.Client, endpoint string) {
	if r.Method != http.MethodPost {
		w.Header().Set("Allow", http.MethodPost)
		http.Error(w, "Method not allowed", http.StatusMethodNotAllowed)
		return
	}
	if endpoint == "" {
		http.Error(w, "Responses transport is not configured", http.StatusServiceUnavailable)
		return
	}

	var req struct {
		Input []json.RawMessage `json:"input"`
		Tools []json.RawMessage `json:"tools"`
	}
	decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, responsesBodyLimit))
	if err := decoder.Decode(&req); err != nil || len(req.Input) == 0 || decoder.Decode(new(json.RawMessage)) != io.EOF {
		http.Error(w, "Invalid Responses request", http.StatusBadRequest)
		return
	}
	for _, raw := range req.Tools {
		var tool struct{ Type string }
		if err := json.Unmarshal(raw, &tool); err != nil || tool.Type != "function" {
			http.Error(w, "Only function tools are supported", http.StatusBadRequest)
			return
		}
	}

	payload := map[string]any{
		"model": "gpt-6-luna", "store": false, "include": []string{"reasoning.encrypted_content"},
		"max_output_tokens": 4096, "input": req.Input,
	}
	if len(req.Tools) > 0 {
		payload["tools"] = req.Tools
	}
	body, err := json.Marshal(payload)
	if err != nil {
		http.Error(w, "Invalid Responses input", http.StatusBadRequest)
		return
	}
	upstream, err := http.NewRequestWithContext(r.Context(), http.MethodPost, endpoint, bytes.NewReader(body))
	if err != nil {
		http.Error(w, "Invalid Responses transport configuration", http.StatusServiceUnavailable)
		return
	}
	upstream.Header.Set("Content-Type", "application/json")
	resp, err := client.Do(upstream)
	if err != nil {
		http.Error(w, "Responses adapter is unavailable or timed out", http.StatusBadGateway)
		return
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		status := resp.StatusCode
		if status < 400 || status >= 600 {
			status = http.StatusBadGateway
		}
		http.Error(w, "Responses adapter returned HTTP "+http.StatusText(resp.StatusCode), status)
		return
	}
	output, err := io.ReadAll(io.LimitReader(resp.Body, responsesBodyLimit+1))
	if err != nil || len(output) > responsesBodyLimit || !json.Valid(output) {
		http.Error(w, "Responses adapter returned invalid JSON or exceeded the response limit", http.StatusBadGateway)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	_, _ = w.Write(output)
}
