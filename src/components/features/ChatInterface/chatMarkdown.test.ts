import { chatMarkdown } from './chatMarkdown';

it('copies prompts and visible replies in order without tool details or attachments', () => {
    const result = chatMarkdown([
        { role: 'system', content: 'Internal prompt' },
        { role: 'user', content: 'Compare dashboards', attachments: [{ name: 'internal.txt', type: 'text', content: 'Attachment body' }] },
        { role: 'assistant', content: '<think>Internal analysis</think>\n\nUse `up` for scrape health.',
            toolExecutions: [{ name: 'query_prometheus', status: 'success', outputPreview: 'Tool payload' }] },
        { role: 'user', content: 'What does zero mean?' },
        { role: 'assistant', content: '' },
    ]);
    expect(result).toBe('## User\n\nCompare dashboards\n\n## Graft\n\nUse `up` for scrape health.\n\n## User\n\nWhat does zero mean?\n');
});

it('omits a reply that contains only unfinished thinking', () => {
    expect(chatMarkdown([{ role: 'assistant', content: '  <think>Partial analysis' }])).toBe('');
});
