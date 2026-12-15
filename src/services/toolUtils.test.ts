import type { ToolExecution } from '../types/llm.types';
import { inspectToolCall, limitToolResult, normalizeToolArgs, readOnlyToolClient, requireToolApproval } from './toolUtils';

it('dispatches known read tools but refuses writes and unclassified tools', async () => {
    const dispatched: string[] = [];
    const tools = readOnlyToolClient({ callTool: async request => { dispatched.push(request.name); } });
    await tools.callTool({ name: 'search_dashboards' });
    await expect(tools.callTool({ name: 'update_dashboard' })).rejects.toThrow('Graft is read-only');
    await expect(tools.callTool({ name: 'unclassified' })).rejects.toThrow('Graft is read-only');
    expect(dispatched).toEqual(['search_dashboards']);
});

it('bounds the text preview without changing the result that goes to the model', async () => {
    const execution: ToolExecution = { name: 'query_loki_logs', status: 'pending' };
    const response = { content: [{ type: 'text', text: 'line\n'.repeat(1_000) }] };
    const captured = await inspectToolCall({ callTool: async () => response }, {
        name: execution.name, arguments: { logql: '{job="api"}' },
    }, execution);
    expect(captured).toBe(response);
    expect(JSON.parse(execution.inputPreview ?? '{}')).toEqual({ logql: '{job="api"}' });
    expect(execution.outputPreview).toHaveLength(4_000);
    expect(execution.outputPreview).toContain('[Preview truncated]');
});

describe('requireToolApproval', () => {
    it('does not dispatch a write while approval is pending', async () => {
        const calls: string[] = [];
        let approve!: (decision: boolean) => void;
        const decision = new Promise<boolean>(resolve => { approve = resolve; });
        const guarded = requireToolApproval({ callTool: async request => calls.push(request.name) }, () => decision);
        const result = guarded.callTool({ name: 'update_dashboard' });

        expect(calls).toEqual([]);
        approve(true);
        await result;
        expect(calls).toEqual(['update_dashboard']);
    });
    it('never sends a denied dashboard write and does not prompt again for that turn', async () => {
        const events: string[] = [];
        const guarded = requireToolApproval({ callTool: async request => events.push(request.name) }, message => {
            events.push(message);
            return false;
        });
        const write = { name: 'update_dashboard', arguments: { dashboard: { title: 'Assistant demo', uid: 'demo' } } };

        await expect(guarded.callTool(write)).rejects.toThrow('Grafana tool change was declined');
        await expect(guarded.callTool(write)).rejects.toThrow('Grafana tool change was declined');
        await guarded.callTool({ name: 'search_dashboards' });
        expect(events).toHaveLength(2);
        expect(events[0]).toContain('Assistant demo');
        expect(events[0]).toContain('demo');
        expect(events[1]).toBe('search_dashboards');
    });

    it('requires a separate decision for each approved write', async () => {
        const events: string[] = [];
        const guarded = requireToolApproval({ callTool: async request => events.push(request.name) }, () => {
            events.push('approved');
            return true;
        });

        await guarded.callTool({ name: 'create_folder', arguments: { title: 'Demo' } });
        await guarded.callTool({ name: 'update_dashboard' });
        expect(events).toEqual(['approved', 'create_folder', 'approved', 'update_dashboard']);
    });

    it('does not silently execute an unclassified tool', async () => {
        const guarded = requireToolApproval({ callTool: async () => 'dispatched' }, () => false);
        await expect(guarded.callTool({ name: 'delete_dashboard' })).rejects.toThrow('Grafana tool change was declined');
    });
});

it('bounds large tool results and identifies omitted content', () => {
    const result = 'x'.repeat(32_000);
    const bounded = limitToolResult(result);

    expect(bounded.length).toBeLessThanOrEqual(16_000);
    expect(bounded.startsWith('x'.repeat(1000))).toBe(true);
    expect(bounded).toContain('Ask for a narrower query');
});

describe('normalizeToolArgs', () => {
    it('leaves primitive values unchanged', () => {
        const args = { name: 'My Dashboard', overwrite: true, folderId: 0 };
        expect(normalizeToolArgs(args)).toEqual(args);
    });

    it('parses a double-serialized object value', () => {
        const dashboard = { title: 'CPU Usage', panels: [] };
        const args = { dashboard: JSON.stringify(dashboard), overwrite: false };
        expect(normalizeToolArgs(args)).toEqual({ dashboard, overwrite: false });
    });

    it('parses a double-serialized array value', () => {
        const panels = [{ id: 1 }, { id: 2 }];
        const args = { panels: JSON.stringify(panels) };
        expect(normalizeToolArgs(args)).toEqual({ panels });
    });

    it('leaves a plain string unchanged when it is not JSON', () => {
        const args = { uid: 'abc-123', title: 'hello' };
        expect(normalizeToolArgs(args)).toEqual(args);
    });

    it('leaves an invalid JSON string unchanged', () => {
        const args = { broken: '{not: valid json}' };
        expect(normalizeToolArgs(args)).toEqual(args);
    });

    it('handles an empty args object', () => {
        expect(normalizeToolArgs({})).toEqual({});
    });

    it('does not mutate the original object', () => {
        const dashboard = { title: 'Test' };
        const args = { dashboard: JSON.stringify(dashboard) };
        const result = normalizeToolArgs(args);
        expect(result).not.toBe(args);
        expect(args.dashboard).toBe(JSON.stringify(dashboard));
    });

    it('handles objects with leading whitespace in string values', () => {
        const inner = { key: 'value' };
        const args = { data: '  ' + JSON.stringify(inner) };
        expect(normalizeToolArgs(args)).toEqual({ data: inner });
    });
});
