import argparse
import json
from urllib.request import ProxyHandler, build_opener


def main():
    parser = argparse.ArgumentParser(description='Test Graft fixtures against local Grafana.')
    parser.add_argument('version', help='Expected Grafana version')
    parser.add_argument('--port', type=int, default=3000)
    args = parser.parse_args()
    base = f'http://127.0.0.1:{args.port}'
    http = build_opener(ProxyHandler({}))

    def get(path):
        with http.open(base + path, timeout=5) as response:
            return json.load(response)

    health = get('/api/health')
    if health['version'] != args.version or health['database'] != 'ok':
        raise SystemExit(f'Expected healthy Grafana {args.version}, got {health}')
    if get('/api/plugins/vikshana-graft-app/resources/ping') != {'message': 'ok'}:
        raise SystemExit('Graft backend did not respond to ping')

    results = get('/api/search?type=dash-db&query=VictoriaMetrics')
    expected = {'victoriametrics-capacity', 'victoriametrics-overview'}
    if {dashboard['uid'] for dashboard in results} != expected:
        raise SystemExit('VictoriaMetrics search did not return exactly the two fixture dashboards')
    if not get('/api/dashboards/uid/platform-health')['dashboard']['panels']:
        raise SystemExit('The comparison dashboard has no panels')

    prom = get('/api/datasources/proxy/uid/prometheus-otel-lgtm/api/v1/query?query=up')
    if prom['status'] != 'success' or not prom['data']['result']:
        raise SystemExit('The Prometheus query returned no series')
    loki = get('/api/datasources/proxy/uid/loki-otel-lgtm/loki/api/v1/labels')
    if loki['status'] != 'success':
        raise SystemExit('The Loki label request failed')
    print(f'Grafana {args.version}: Graft backend, dashboard fixtures, Prometheus, and Loki passed')


if __name__ == '__main__':
    main()
