# Development Guide

## Prerequisites

- Node.js 18+
- Go 1.21+
- Mage build tool
- Docker (for local Grafana instance)

## Building

```bash
# Install frontend dependencies
npm install

# Build frontend
npm run build

# Build backend (all platforms)
mage -v

# For Apple Silicon development
mage build:linuxARM64
```

## Running Locally

### Frontend Only (Watch Mode)

```bash
# Start Grafana with the plugin
npm run server

# Frontend in watch mode (separate terminal)
npm run dev
```

### Full Stack with Docker Compose

For development with backend changes (especially on Apple Silicon):

```bash
# 1. Clean previous backend binaries
rm -v ./dist/gpx_*

# 2. Build backend for Linux ARM64 (required for Docker on Apple Silicon)
mage -v build:linuxARM64

# 3. Start Grafana with Docker Compose
docker compose up --build --force-recreate --remove-orphans
```

Or as a single command:

```bash
rm -v ./dist/gpx_* && mage -v build:linuxARM64 && docker compose up --build --force-recreate --remove-orphans
```

> **Note**: Use `build:linux` instead of `build:linuxARM64` on Intel/AMD systems.

### Assistant test stack

The stack binds host ports to loopback. Grafana listens at `http://127.0.0.1:3000` and uses anonymous admin access for local testing.

From the repository root, build the frontend. On Apple Silicon, build the Linux ARM64 plugin binary second. On Intel or AMD, use `GOARCH=amd64` and name the binary `gpx_graft_linux_amd64`.

```bash
npm run build
GOOS=linux GOARCH=arm64 CGO_ENABLED=0 go build -o dist/gpx_graft_linux_arm64 ./pkg
```

Start Grafana 13.0.2 with `npm run server`. To test Grafana 12.4.3 instead, run `GRAFANA_VERSION=12.4.3 npm run server`. If port 3000 is in use, set `GRAFANA_PORT=3300`.

If Docker runs in a VM, make sure that the VM can read the repository path. The Compose services use bind mounts to read the build and fixtures.

After Grafana starts, run `python3 tests/fixtures/smoke.py 13.0.2`. Pass `--port 3300` if you changed the port. The test uses Grafana, Prometheus, and Loki.

Run `node tests/fixtures/mcp-smoke.mjs` to make sure that MCP returns both VictoriaMetrics dashboards. Pass the same `--port` if you changed the port. Neither test calls a model or tests assistant responses.

In Grafana, search for `VictoriaMetrics`. Make sure that the search returns `VictoriaMetrics Overview` and `VictoriaMetrics Capacity`. `Platform Health` is a comparison dashboard. The fixtures use local Prometheus data. They do not require a VictoriaMetrics instance or a model credential.

To add recent checkout and catalog logs, run `python3 tests/fixtures/seed-logs.py`. Run this again when the logs fall outside the test time range. In Grafana Explore, select `Loki (OTEL-LGTM)`. Run `{service_name="fixture-checkout"} |= "ERROR"` over the last hour. The result includes a payment provider timeout with status `504`.

### Test native Luna Responses

The native tool loops need an adapter that exposes `POST /responses` on the Grafana network. Keep the provider credential in the adapter. Graft does not need it.

Set `nativeResponses: true` in the Graft app entry under `jsonData` in `provisioning/plugins/apps.yaml`. Set `GRAFT_RESPONSES_URL` to the adapter endpoint before you start Compose. For the local Luna adapter, use `http://graft-luna:8081/responses`.

Keep Grafana LLM configured for Luna. The planner and synthesizer still use that plugin. Graft uses Responses for the tool loops and requests encrypted reasoning state from Luna. It sends back that state only if Luna returns it.

Try one read-only evaluation prompt from `docs/assistant-evaluation.md` before you run more. A chat can make multiple model requests. To return to the existing transport, set `nativeResponses: false` and restart Grafana.

### Connect Graft directly to Copilot

Direct mode sends Graft chat requests from its Go backend to Copilot. The planner, tool loops, and final answer use GPT-6-Luna. The mode still uses Grafana LLM for MCP discovery and tool calls. It does not change the provider for built-in Grafana features.

Set `jsonData.directCopilot: true` and `secureJsonData.copilotPat` on the `vikshana-graft-app` entry. If you use provisioning, inject the credential from a secret source such as `$COPILOT_PAT`. Do not put its value in the provisioning file. Direct mode uses the fixed Copilot endpoint. You do not need `GRAFT_RESPONSES_URL` for this mode.

Sign in before using direct mode. Configure Grafana to enforce read-only permissions on the MCP identity. Use a provider account with a budget that fits the pilot. The local readiness endpoint only checks the presence of the credential. It does not call Copilot or test the credential.

Remove the adapter only if no other Grafana features use it. If you restore the adapter mode, set `directCopilot: false` and restore its endpoint configuration.

## Testing

```bash
# Unit tests
npm run test:ci

# E2E tests (requires running Grafana)
npm run e2e

# Backend tests
go test ./pkg/...

# Type checking and linting
npm run typecheck && npm run lint
```
