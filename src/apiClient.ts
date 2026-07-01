import * as vscode from 'vscode';
import OpenAI from 'openai';
import { DefaultParameters, FoundryModelConfig, ReasoningEffort, TokenUsage } from './types';
import { convertToOpenAIMessages, convertToOpenAITools } from './messageConverter';

export interface ChatCompletionOptions {
    model: FoundryModelConfig;
    /** Effective reasoning effort for this request (runtime-selected or model default). */
    reasoningEffort?: ReasoningEffort;
    messages: readonly vscode.LanguageModelChatRequestMessage[];
    tools?: readonly vscode.LanguageModelChatTool[];
    toolMode?: vscode.LanguageModelChatToolMode;
    modelOptions?: Record<string, unknown>;
    defaultParameters: DefaultParameters;
}

export type StreamResponsePart =
    | { type: 'text'; value: string }
    | { type: 'toolCall'; callId: string; name: string; input: object }
    | { type: 'usage'; value: TokenUsage };

const USER_AGENT = 'vscode-azure-foundry-responses';

/**
 * Client for the OpenAI-compatible Responses API behind an Azure API Management
 * (or native Azure OpenAI) endpoint.
 *
 * Authentication uses the `api-key` HTTP header (Azure convention) rather than
 * an `Authorization: Bearer` token.
 */
export class ResponsesApiClient {
    private client: OpenAI;
    private readonly out: vscode.LogOutputChannel;

    constructor(
        endpoint: string,
        apiKey: string,
        apiVersion: string,
        outputChannel: vscode.LogOutputChannel
    ) {
        this.out = outputChannel;
        this.client = ResponsesApiClient.build(endpoint, apiKey, apiVersion);
        this.out.debug(`Responses client initialized (endpoint: ${endpoint})`);
    }

    private static build(endpoint: string, apiKey: string, apiVersion: string): OpenAI {
        return new OpenAI({
            baseURL: endpoint,
            // The SDK requires a non-empty apiKey; the real auth is the api-key header below.
            apiKey: apiKey || 'unused',
            defaultQuery: apiVersion ? { 'api-version': apiVersion } : undefined,
            defaultHeaders: {
                'api-key': apiKey,
                'User-Agent': USER_AGENT
            }
        });
    }

    update(endpoint: string, apiKey: string, apiVersion: string): void {
        this.client = ResponsesApiClient.build(endpoint, apiKey, apiVersion);
        this.out.debug(`Responses client updated (endpoint: ${endpoint})`);
    }

    async *stream(
        options: ChatCompletionOptions,
        token: vscode.CancellationToken
    ): AsyncGenerator<StreamResponsePart> {
        const { model, messages, tools, modelOptions, defaultParameters } = options;
        const reasoningEffort = options.reasoningEffort ?? model.reasoningEffort;
        const openaiMessages = convertToOpenAIMessages(messages);

        // Map OpenAI Chat-Completions-shaped messages into Responses API `input` items.
        const input = openaiMessages.flatMap(m => {
            if (m.role === 'tool') {
                return [{
                    type: 'function_call_output' as const,
                    call_id: m.tool_call_id!,
                    output: typeof m.content === 'string' ? m.content : JSON.stringify(m.content)
                }];
            }

            const isAssistant = m.role === 'assistant';
            const textType = isAssistant ? 'output_text' : 'input_text';

            let content: string | Array<Record<string, unknown>>;
            if (typeof m.content === 'string') {
                content = m.content;
            } else {
                content = m.content.map(part => {
                    if (part.type === 'text') {
                        return { type: textType, text: part.text };
                    }
                    // image_url → Responses API input_image
                    return { type: 'input_image', image_url: part.image_url?.url ?? '' };
                });
            }

            if (isAssistant && m.tool_calls && m.tool_calls.length > 0) {
                const items: unknown[] = m.tool_calls.map(tc => ({
                    type: 'function_call' as const,
                    call_id: tc.id,
                    name: tc.function.name,
                    arguments: tc.function.arguments
                }));
                const hasContent = typeof content === 'string' ? content.length > 0 : content.length > 0;
                if (hasContent) {
                    items.unshift({ role: 'assistant' as const, content });
                }
                return items;
            }

            return [{ role: m.role as 'user' | 'assistant' | 'system', content }];
        });

        const params = {
            model: model.id,
            input,
            stream: true
        } as OpenAI.Responses.ResponseCreateParamsStreaming;

        if (reasoningEffort) {
            (params as unknown as Record<string, unknown>)['reasoning'] = {
                effort: reasoningEffort
            };
        } else if (modelOptions?.temperature !== undefined) {
            params.temperature = modelOptions.temperature as number;
        } else if (defaultParameters.temperature !== undefined) {
            params.temperature = defaultParameters.temperature;
        }

        if (modelOptions?.maxTokens !== undefined) {
            params.max_output_tokens = modelOptions.maxTokens as number;
        }

        if (tools && tools.length > 0) {
            params.tools = convertToOpenAITools(tools).map(t => ({
                type: 'function' as const,
                name: t.function.name,
                description: t.function.description,
                parameters: (t.function.parameters ?? null) as Record<string, unknown> | null,
                strict: false
            }));
        }

        try {
            const runner = this.client.responses.stream(params);
            const partial = new Map<string, { name: string; callId: string; arguments: string }>();

            for await (const event of runner) {
                if (token.isCancellationRequested) {
                    break;
                }
                const e = event as unknown as Record<string, unknown>;

                switch (e['type']) {
                    case 'response.output_text.delta': {
                        const delta = (e as { delta: string }).delta;
                        if (delta) {
                            yield { type: 'text', value: delta };
                        }
                        break;
                    }
                    case 'response.output_item.added': {
                        const item = (e as { item: Record<string, unknown> }).item;
                        if (item?.['type'] === 'function_call') {
                            const id = item['id'] as string;
                            partial.set(id, {
                                name: item['name'] as string,
                                callId: item['call_id'] as string,
                                arguments: ''
                            });
                        }
                        break;
                    }
                    case 'response.function_call_arguments.delta': {
                        const id = (e as { item_id: string }).item_id;
                        const cur = partial.get(id) ?? { name: '', callId: '', arguments: '' };
                        cur.arguments += (e as { delta: string }).delta;
                        partial.set(id, cur);
                        break;
                    }
                    case 'response.output_item.done': {
                        const item = (e as { item: Record<string, unknown> }).item;
                        if (item?.['type'] === 'function_call') {
                            const id = item['id'] as string;
                            const acc = partial.get(id);
                            const callId = (item['call_id'] as string) || acc?.callId || '';
                            const name = (item['name'] as string) || acc?.name || '';
                            const args = (item['arguments'] as string) ?? acc?.arguments ?? '{}';
                            const toolCall = this.parseToolCall(callId, name, args);
                            if (toolCall) {
                                yield toolCall;
                            }
                            partial.delete(id);
                        }
                        break;
                    }
                    case 'response.completed': {
                        const response = e['response'] as Record<string, unknown> | undefined;
                        const usage = response?.['usage'] as
                            { input_tokens?: number; output_tokens?: number; total_tokens?: number } | undefined;
                        if (usage) {
                            yield {
                                type: 'usage',
                                value: {
                                    prompt_tokens: usage.input_tokens ?? 0,
                                    completion_tokens: usage.output_tokens ?? 0,
                                    total_tokens: usage.total_tokens ?? 0
                                }
                            };
                        }
                        // Emit any tool calls not already flushed via output_item.done.
                        for (const [, tc] of partial) {
                            const toolCall = this.parseToolCall(tc.callId, tc.name, tc.arguments);
                            if (toolCall) {
                                yield toolCall;
                            }
                        }
                        partial.clear();
                        break;
                    }
                }
            }
        } catch (error) {
            this.out.error(`Responses API request failed: ${error}`);
            throw this.wrapError(error);
        }
    }

    private parseToolCall(callId: string, name: string, args: string): StreamResponsePart | undefined {
        try {
            return { type: 'toolCall', callId, name, input: JSON.parse(args || '{}') };
        } catch {
            this.out.error(`Failed to parse tool call arguments for ${callId}`);
            return undefined;
        }
    }

    private wrapError(error: unknown): Error {
        if (error instanceof OpenAI.APIError) {
            const message = error.message || 'Unknown API error';
            if (error.status === 401 || error.status === 403) {
                return vscode.LanguageModelError.NoPermissions(message);
            }
            if (error.status === 404) {
                return vscode.LanguageModelError.NotFound(message);
            }
            if (error.status === 429) {
                return vscode.LanguageModelError.Blocked(`Rate limited: ${message}`);
            }
            const wrapped = new Error(message);
            wrapped.cause = error;
            return wrapped;
        }
        return error instanceof Error ? error : new Error(String(error));
    }
}
