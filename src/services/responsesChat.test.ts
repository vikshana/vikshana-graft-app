import { createResponsesChat } from './responsesChat';

it('replays raw Responses items rather than reconstructing calls from chat messages', async () => {
    const reasoning = { type: 'reasoning', id: 'rs_1', encrypted_content: 'opaque', summary: [] };
    const call = { type: 'function_call', id: 'fc_1', call_id: 'call_1', name: 'search_dashboards', arguments: '{}' };
    const recorded: unknown[] = [];
    const chat = createResponsesChat(async body => {
        recorded.push(body);
        return { status: 'completed', output: recorded.length === 1 ? [reasoning, call] : [
            { type: 'message', content: [{ type: 'output_text', text: 'I found Overview.' }] },
        ] };
    });
    const query = { role: 'user', content: 'Find my dashboards' };
    const tools = [{ type: 'function', function: { name: 'search_dashboards', parameters: { type: 'object' } } }];
    const initial = { role: 'system', content: 'Use dashboard schema v2.' };
    const revised = { role: 'system', content: 'Use dashboard schema v1.' };
    const first = await chat({ messages: [initial, query], tools });
    expect(first.choices[0].message.tool_calls?.[0].id).toBe('call_1');
    const result = await chat({ messages: [revised, query, first.choices[0].message, {
        role: 'tool', tool_call_id: 'call_1', content: '["Overview"]',
    }], tools });
    expect(result.choices[0].message.content).toBe('I found Overview.');
    expect(recorded[1]).toMatchObject({
        input: [initial, query, reasoning, call, { type: 'function_call_output', call_id: 'call_1', output: '["Overview"]' }, revised],
        tools: [{ type: 'function', name: 'search_dashboards', parameters: { type: 'object' }, strict: false }],
    });
});

it('reports token limit exhaustion instead of reusing output from a previous call', async () => {
    const chat = createResponsesChat(async () => ({ status: 'incomplete', output: [] }));
    await expect(chat({ messages: [{ role: 'user', content: 'Find dashboards' }] })).rejects.toThrow('did not complete');
});
