import { ResponsesSession } from './responsesSession';

it('returns reasoning items with the result of the matching tool call', () => {
    const session = new ResponsesSession('gpt-6-luna');
    const input = { role: 'user', content: 'Find my dashboards' };
    expect(session.request([input])).toMatchObject({
        model: 'gpt-6-luna', store: false, include: ['reasoning.encrypted_content'], input: [input],
    });

    const output = [
        { type: 'reasoning', id: 'rs_1', encrypted_content: 'opaque-state', summary: [] },
        { type: 'function_call', id: 'fc_1', call_id: 'call_1', name: 'search_dashboards', arguments: '{}' },
    ];
    session.record(output);
    expect(session.request([{
        type: 'function_call_output', call_id: 'call_1', output: '["Overview"]',
    }]).input).toEqual([input, ...output, {
        type: 'function_call_output', call_id: 'call_1', output: '["Overview"]',
    }]);
});

it('keeps state isolated between sessions', () => {
    const session = new ResponsesSession('gpt-6-luna');
    session.request([{ role: 'user', content: 'First request' }]);
    session.record([{ type: 'reasoning', encrypted_content: 'opaque-state' }]);
    const fresh = new ResponsesSession('gpt-6-luna');
    const input = [{ role: 'user', content: 'Second request' }];
    expect(fresh.request(input).input).toEqual(input);
});
