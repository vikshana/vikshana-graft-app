import argparse
import json
import time
from urllib.request import ProxyHandler, Request, build_opener


LOGS = {
    'fixture-checkout': [
        'INFO accepted checkout request',
        'WARN payment provider response slow latency_ms=890',
        'ERROR payment provider timed out status=504',
        'INFO payment retry succeeded status=200',
    ],
    'fixture-catalog': [
        'INFO refreshed catalog cache',
        'INFO served catalog request status=200',
    ],
}


def main():
    parser = argparse.ArgumentParser(description='Send synthetic logs to the local Loki fixture.')
    parser.add_argument('--port', type=int, default=3100)
    args = parser.parse_args()
    now = time.time_ns()
    streams = [
        {
            'stream': {'service_name': service, 'environment': 'fixture'},
            'values': [
                [str(now - (len(messages) - index) * 15_000_000_000), message]
                for index, message in enumerate(messages)
            ],
        }
        for service, messages in LOGS.items()
    ]
    request = Request(
        f'http://127.0.0.1:{args.port}/loki/api/v1/push',
        data=json.dumps({'streams': streams}).encode(),
        headers={'Content-Type': 'application/json'},
    )
    http = build_opener(ProxyHandler({}))
    with http.open(request, timeout=5) as response:
        if response.status != 204:
            raise SystemExit(f'Expected Loki to return HTTP 204, got {response.status}')
    print(f'Sent {sum(map(len, LOGS.values()))} synthetic log entries to local Loki')


if __name__ == '__main__':
    main()
