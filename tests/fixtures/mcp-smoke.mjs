import assert from 'node:assert/strict';
import { parseArgs } from 'node:util';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

const { values } = parseArgs({ options: { port: { type: 'string', default: '3000' } } });
const port = Number(values.port);
assert(Number.isInteger(port) && port > 0 && port <= 65535, 'Invalid local Grafana port');

const url = new URL(`http://127.0.0.1:${port}/api/plugins/grafana-llm-app/resources/mcp/grafana`);
const client = new Client({ name: 'graft-fixture-smoke', version: '1' });
const options = { timeout: 5000 };

try {
    await client.connect(new StreamableHTTPClientTransport(url), options);
    const { tools } = await client.listTools(undefined, options);
    assert(tools.some(tool => tool.name === 'search_dashboards'), 'Dashboard search is not available');

    const result = await client.callTool({ name: 'search_dashboards', arguments: { query: 'VictoriaMetrics' } }, undefined, options);
    assert(!result.isError, 'Dashboard search failed');
    const text = result.content.find(item => item.type === 'text');
    assert(text, 'Dashboard search returned no text');
    const { dashboards } = JSON.parse(text.text);
    assert.deepEqual(dashboards.map(dashboard => dashboard.uid).sort(), [
        'victoriametrics-capacity',
        'victoriametrics-overview',
    ]);
    console.log('Grafana MCP dashboard search returned both VictoriaMetrics fixtures');
} finally {
    await client.close();
}
