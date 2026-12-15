import type { Message } from '../../../types/llm.types';

export function chatMarkdown(messages: Message[]): string {
    const sections = messages.flatMap(({ role, content }) => {
        if (role !== 'user' && role !== 'assistant') {
            return [];
        }
        let text = content.trim();
        if (role === 'assistant' && text.startsWith('<think>')) {
            const end = text.indexOf('</think>');
            text = end === -1 ? '' : text.slice(end + '</think>'.length).trim();
        }
        return text ? [`## ${role === 'user' ? 'User' : 'Graft'}\n\n${text}`] : [];
    });
    return sections.length ? sections.join('\n\n') + '\n' : '';
}
