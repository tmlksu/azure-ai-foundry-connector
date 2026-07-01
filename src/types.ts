import * as vscode from 'vscode';

/** Reasoning effort for reasoning models. */
export type ReasoningEffort = 'minimal' | 'low' | 'medium' | 'high';

export interface ModelCapabilities {
    imageInput: boolean;
    toolCalling: boolean;
}

/** A single model registered with the provider. */
export interface FoundryModelConfig {
    id: string;
    name: string;
    family: string;
    version?: string;
    maxInputTokens: number;
    maxOutputTokens: number;
    capabilities: ModelCapabilities;
    reasoningEffort?: ReasoningEffort;
    isUserSelectable?: boolean;
}

export interface DefaultParameters {
    temperature?: number;
}

export interface ProviderConfig {
    endpoint: string;
    apiVersion: string;
    useEnvApiKey: boolean;
    models: FoundryModelConfig[];
    defaultParameters: DefaultParameters;
}

/** Model info returned to VS Code, carrying the source config for later use. */
export interface FoundryModelInfo extends vscode.LanguageModelChatInformation {
    _config: FoundryModelConfig;
}

/** OpenAI-compatible intermediate message shape. */
export interface OpenAIMessage {
    role: 'system' | 'user' | 'assistant' | 'tool';
    content: string | OpenAIMessageContent[];
    name?: string;
    tool_calls?: OpenAIToolCall[];
    tool_call_id?: string;
}

export type OpenAIMessageContent =
    | { type: 'text'; text: string }
    | { type: 'image_url'; image_url: { url: string; detail?: 'auto' | 'low' | 'high' } };

export interface OpenAIToolCall {
    id: string;
    type: 'function';
    function: { name: string; arguments: string };
}

export interface OpenAITool {
    type: 'function';
    function: { name: string; description: string; parameters?: object };
}

export interface TokenUsage {
    prompt_tokens: number;
    completion_tokens: number;
    total_tokens: number;
}

/** MIME type VS Code recognizes for usage data parts. */
export const USAGE_MIME_TYPE = 'usage';

export const VENDOR_ID = 'azure-foundry';
export const CONFIG_NS = 'azureFoundry';
export const SECRET_KEY = 'azureFoundry.apiKey';
export const ENV_API_KEY = 'AZURE_OPENAI_API_KEY';

export function getConfig(): ProviderConfig {
    const c = vscode.workspace.getConfiguration(CONFIG_NS);
    return {
        endpoint: (c.get<string>('endpoint', '') || '').trim().replace(/\/+$/, ''),
        apiVersion: (c.get<string>('apiVersion', '') || '').trim(),
        useEnvApiKey: c.get<boolean>('useEnvApiKey', true),
        models: c.get<FoundryModelConfig[]>('models', []),
        defaultParameters: c.get<DefaultParameters>('defaultParameters', { temperature: 0.2 })
    };
}
