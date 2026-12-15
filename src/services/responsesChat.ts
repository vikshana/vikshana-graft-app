import { ResponsesSession } from './responsesSession';

type Part = { type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string; detail?: string } };
type ChatMessage = { role: string; content?: string | Part[] | null; tool_call_id?: string };
type FunctionTool = { function: { name: string; description?: string; parameters?: Record<string, unknown> } };
type Call = { id: string; type: 'function'; function: { name: string; arguments: string } };
type ResponseItem = Record<string, unknown>;

function toInput(message: ChatMessage): ResponseItem {
    if (message.role === 'tool') {
        return { type: 'function_call_output', call_id: message.tool_call_id, output: message.content ?? '' };
    }
    const content = Array.isArray(message.content) ? message.content.map(part => (
        part.type === 'image_url'
            ? { type: 'input_image', image_url: part.image_url.url, detail: part.image_url.detail ?? 'auto' }
            : { type: message.role === 'assistant' ? 'output_text' : 'input_text', text: part.text }
    )) : message.content ?? '';
    return { role: message.role, content };
}

export function createResponsesChat(
    send: (body: Record<string, unknown>) => Promise<{ status?: string; output?: ResponseItem[] }>,
) {
    const session = new ResponsesSession('gpt-6-luna');
    let consumed = 0;
    let instruction: ChatMessage['content'];

    return async ({ messages, tools }: { messages: ChatMessage[]; tools?: FunctionTool[] }) => {
        const additions = messages.slice(consumed);
        // The loop appends a display copy of the previous response. The session already holds its raw items.
        if (consumed > 0 && additions[0]?.role === 'assistant') {
            additions.shift();
        }
        const system = messages[0]?.role === 'system' ? messages[0] : undefined;
        if (consumed > 0 && system && system.content !== instruction) {
            additions.unshift(system);
        }
        instruction = system?.content;
        const response = await send({
            ...session.request(additions.map(toInput)),
            tools: tools?.map(({ function: tool }) => ({ ...tool, type: 'function', strict: false })),
        });
        if (response.status !== 'completed' || !Array.isArray(response.output)) {
            throw new Error('Luna did not complete the Responses request. Try a narrower request.');
        }

        const text: string[] = [];
        const calls: Call[] = [];
        for (const item of response.output) {
            if (item.type === 'function_call' && typeof item.call_id === 'string' &&
                typeof item.name === 'string' && typeof item.arguments === 'string') {
                calls.push({ id: item.call_id, type: 'function', function: { name: item.name, arguments: item.arguments } });
            } else if (item.type === 'message' && Array.isArray(item.content)) {
                for (const part of item.content) {
                    if (part.type === 'output_text' && typeof part.text === 'string') {
                        text.push(part.text);
                    } else if (part.type === 'refusal' && typeof part.refusal === 'string') {
                        text.push(part.refusal);
                    }
                }
            }
        }
        if (calls.length === 0 && !text.join('').trim()) {
            throw new Error('Luna returned no visible output or tool calls.');
        }
        session.record(response.output);
        consumed = messages.length;
        return { choices: [{ message: { role: 'assistant', content: text.join(''), tool_calls: calls } }] };
    };
}
