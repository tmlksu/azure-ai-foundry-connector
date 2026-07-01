import * as vscode from 'vscode';
import {
    FoundryModelConfig,
    FoundryModelInfo,
    ProviderConfig,
    TokenUsage,
    USAGE_MIME_TYPE,
    getConfig
} from './types';
import { ResponsesApiClient, StreamResponsePart } from './apiClient';
import { estimateMessageTokenCount, estimateTokenCount } from './messageConverter';
import { createReasoningEffortSchema, RequestOptionsLike, resolveReasoningEffort } from './reasoningEffort';

/**
 * Registers Azure Foundry Responses models as a VS Code language model chat
 * provider so they appear in the Copilot chat model picker.
 */
export class FoundryChatProvider implements vscode.LanguageModelChatProvider<FoundryModelInfo> {
    private readonly _onDidChange = new vscode.EventEmitter<void>();
    readonly onDidChangeLanguageModelChatInformation = this._onDidChange.event;

    private client: ResponsesApiClient | undefined;
    private config: ProviderConfig;
    private apiKey: string | undefined;

    constructor(
        private readonly out: vscode.LogOutputChannel,
        private readonly secrets: vscode.SecretStorage
    ) {
        this.config = getConfig();
    }

    /** Resolve the effective API key: stored secret, else env var (if enabled). */
    async initialize(): Promise<void> {
        const stored = await this.secrets.get('apiKey');
        const envKey = this.config.useEnvApiKey ? process.env.AZURE_OPENAI_API_KEY : undefined;
        this.apiKey = stored || envKey;

        if (stored) {
            this.out.info('API key loaded from secret storage');
        } else if (envKey) {
            this.out.info('API key injected from AZURE_OPENAI_API_KEY environment variable');
        } else {
            this.out.warn('No API key configured');
        }
        this.rebuildClient();
    }

    private rebuildClient(): void {
        if (this.apiKey && this.config.endpoint) {
            if (this.client) {
                this.client.update(this.config.endpoint, this.apiKey, this.config.apiVersion);
            } else {
                this.client = new ResponsesApiClient(
                    this.config.endpoint, this.apiKey, this.config.apiVersion, this.out
                );
            }
        } else {
            this.client = undefined;
        }
    }

    async setApiKey(key: string): Promise<void> {
        await this.secrets.store('apiKey', key);
        this.apiKey = key;
        this.rebuildClient();
        this._onDidChange.fire();
    }

    async clearApiKey(): Promise<void> {
        await this.secrets.delete('apiKey');
        // Fall back to the env var if still enabled.
        this.apiKey = this.config.useEnvApiKey ? process.env.AZURE_OPENAI_API_KEY : undefined;
        this.rebuildClient();
        this._onDidChange.fire();
    }

    refreshConfig(): void {
        this.config = getConfig();
        // Re-resolve env fallback in case useEnvApiKey / endpoint changed.
        this.initialize().catch(err => this.out.error(`refreshConfig failed: ${err}`));
    }

    isReady(): boolean {
        return this.client !== undefined;
    }

    getConfiguration(): ProviderConfig {
        return this.config;
    }

    provideLanguageModelChatInformation(
        _options: vscode.PrepareLanguageModelChatModelOptions,
        _token: vscode.CancellationToken
    ): vscode.ProviderResult<FoundryModelInfo[]> {
        const models = this.config.models.map(m => this.toModelInfo(m));
        this.out.info(`Providing ${models.length} model(s): ${models.map(m => m.name).join(', ') || '(none)'}`);
        return models;
    }

    private toModelInfo(model: FoundryModelConfig): FoundryModelInfo {
        const info: FoundryModelInfo = {
            id: `azure-foundry:${model.id}`,
            name: model.name,
            detail: 'Azure Foundry',
            tooltip: `Azure Foundry: ${model.name}${model.version ? ` @${model.version}` : ''}`,
            family: model.family,
            version: model.version ?? '',
            maxInputTokens: model.maxInputTokens,
            maxOutputTokens: model.maxOutputTokens,
            capabilities: {
                imageInput: model.capabilities.imageInput,
                toolCalling: model.capabilities.toolCalling
            },
            _config: model
        };

        // Reasoning models get a per-model effort dropdown in the picker
        // (chatProvider proposed API; ignored on stable VS Code).
        if (model.reasoningEffort) {
            info.configurationSchema = {
                properties: {
                    reasoningEffort: createReasoningEffortSchema(
                        model.reasoningEffort,
                        model.supportedReasoningEfforts
                    )
                }
            };
        }
        return info;
    }

    async provideLanguageModelChatResponse(
        model: FoundryModelInfo,
        messages: readonly vscode.LanguageModelChatRequestMessage[],
        options: vscode.ProvideLanguageModelChatResponseOptions,
        progress: vscode.Progress<vscode.LanguageModelResponsePart>,
        token: vscode.CancellationToken
    ): Promise<void> {
        if (!this.client) {
            if (!this.apiKey) {
                throw vscode.LanguageModelError.NoPermissions(
                    'API key not configured. Run "Azure Foundry: Set API Key" or set AZURE_OPENAI_API_KEY.'
                );
            }
            throw vscode.LanguageModelError.NotFound(
                'Endpoint not configured. Set "azureFoundry.endpoint" in settings.'
            );
        }

        const effort = resolveReasoningEffort(
            options as RequestOptionsLike,
            model._config.reasoningEffort
        );
        this.out.info(
            `Generating response with model: ${model.name} (${model._config.id})` +
            (effort ? `, reasoning effort: ${effort}` : '')
        );

        const stream = this.client.stream({
            model: model._config,
            reasoningEffort: effort,
            messages,
            tools: options.tools,
            toolMode: options.toolMode,
            modelOptions: options.modelOptions as Record<string, unknown> | undefined,
            defaultParameters: this.config.defaultParameters
        }, token);

        let usage: TokenUsage | undefined;
        for await (const part of stream) {
            if (token.isCancellationRequested) {
                break;
            }
            if (part.type === 'usage') {
                usage = part.value;
                continue;
            }
            const converted = this.toResponsePart(part);
            if (converted) {
                progress.report(converted);
            }
        }

        if (usage) {
            this.reportUsage(progress, usage);
        }
        this.out.info('Response generation complete');
    }

    private toResponsePart(part: StreamResponsePart): vscode.LanguageModelResponsePart | undefined {
        switch (part.type) {
            case 'text':
                return new vscode.LanguageModelTextPart(part.value);
            case 'toolCall':
                return new vscode.LanguageModelToolCallPart(part.callId, part.name, part.input);
            default:
                return undefined;
        }
    }

    private reportUsage(
        progress: vscode.Progress<vscode.LanguageModelResponsePart>,
        usage: TokenUsage
    ): void {
        try {
            const bytes = new TextEncoder().encode(JSON.stringify(usage));
            progress.report(new vscode.LanguageModelDataPart(bytes, USAGE_MIME_TYPE));
        } catch (e) {
            this.out.error(`Failed to report usage: ${e}`);
        }
    }

    provideTokenCount(
        _model: FoundryModelInfo,
        text: string | vscode.LanguageModelChatRequestMessage,
        _token: vscode.CancellationToken
    ): Thenable<number> {
        const count = typeof text === 'string'
            ? estimateTokenCount(text)
            : estimateMessageTokenCount(text);
        return Promise.resolve(count);
    }

    dispose(): void {
        this._onDidChange.dispose();
    }
}
