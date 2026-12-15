import { llm } from '@grafana/llm';
import { config } from '@grafana/runtime';
import { createResponsesChat } from './responsesChat';

export function createModelChat(nativeResponses: boolean, signal?: AbortSignal) {
    if (!nativeResponses) {
        return llm.chatCompletions;
    }
    return createResponsesChat(async body => {
        const path = `${config.appSubUrl}/api/plugins/vikshana-graft-app/resources/responses`;
        const response = await fetch(path, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
            signal,
        });
        if (!response.ok) {
            throw new Error(`Luna Responses request failed (HTTP ${response.status}).`);
        }
        return response.json();
    });
}
