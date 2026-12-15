type ResponseItem = Record<string, unknown>;

export class ResponsesSession {
    private history: ResponseItem[] = [];

    constructor(private readonly model: string) {}

    request(input: ResponseItem[]) {
        this.history = [...this.history, ...input];
        return {
            model: this.model,
            store: false,
            include: ['reasoning.encrypted_content'],
            input: this.history,
        };
    }

    record(output: ResponseItem[]) {
        this.history = [...this.history, ...output];
    }
}
