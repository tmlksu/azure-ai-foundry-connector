import * as vscode from 'vscode';
import { OpenAIMessage, OpenAIMessageContent, OpenAITool, OpenAIToolCall } from './types';

// ─── Type guards for VS Code chat message parts ────────────────────────────────

function isTextPart(p: unknown): p is vscode.LanguageModelTextPart {
    return typeof p === 'object' && p !== null && 'value' in p &&
        typeof (p as vscode.LanguageModelTextPart).value === 'string' &&
        !('callId' in p) && !('data' in p);
}

function isDataPart(p: unknown): p is vscode.LanguageModelDataPart {
    return typeof p === 'object' && p !== null && 'data' in p && 'mimeType' in p;
}

function isToolCallPart(p: unknown): p is vscode.LanguageModelToolCallPart {
    return typeof p === 'object' && p !== null && 'callId' in p && 'name' in p && 'input' in p;
}

function isToolResultPart(p: unknown): p is vscode.LanguageModelToolResultPart {
    return typeof p === 'object' && p !== null && 'callId' in p && 'content' in p && !('name' in p);
}

// ─── Conversion ────────────────────────────────────────────────────────────────

export function convertToOpenAIMessages(
    messages: readonly vscode.LanguageModelChatRequestMessage[]
): OpenAIMessage[] {
    return messages.map(convertSingleMessage);
}

function convertSingleMessage(message: vscode.LanguageModelChatRequestMessage): OpenAIMessage {
    const role = message.role === vscode.LanguageModelChatMessageRole.User ? 'user' : 'assistant';
    const content = message.content as readonly unknown[];

    const toolCallId = extractToolCallId(content);
    if (toolCallId) {
        return {
            role: 'tool',
            content: extractToolResultText(content, toolCallId),
            tool_call_id: toolCallId
        };
    }

    const msg: OpenAIMessage = { role, content: convertMessageContent(content) };
    if (message.name) {
        msg.name = message.name;
    }
    const toolCalls = extractToolCalls(content);
    if (toolCalls.length > 0) {
        msg.tool_calls = toolCalls;
    }
    return msg;
}

function convertMessageContent(content: readonly unknown[]): string | OpenAIMessageContent[] {
    const parts: OpenAIMessageContent[] = [];

    for (const part of content) {
        if (isTextPart(part)) {
            parts.push({ type: 'text', text: part.value });
        } else if (isDataPart(part)) {
            if (part.mimeType.startsWith('image/')) {
                const base64 = Buffer.from(part.data).toString('base64');
                parts.push({
                    type: 'image_url',
                    image_url: { url: `data:${part.mimeType};base64,${base64}`, detail: 'auto' }
                });
            } else {
                parts.push({ type: 'text', text: Buffer.from(part.data).toString('utf-8') });
            }
        }
        // tool-call / tool-result parts are handled elsewhere
    }

    if (parts.length === 1 && parts[0].type === 'text') {
        return parts[0].text;
    }
    return parts.length > 0 ? parts : '';
}

function extractToolCalls(content: readonly unknown[]): OpenAIToolCall[] {
    const calls: OpenAIToolCall[] = [];
    for (const part of content) {
        if (isToolCallPart(part)) {
            calls.push({
                id: part.callId,
                type: 'function',
                function: { name: part.name, arguments: JSON.stringify(part.input) }
            });
        }
    }
    return calls;
}

function extractToolCallId(content: readonly unknown[]): string | undefined {
    for (const part of content) {
        if (isToolResultPart(part)) {
            return part.callId;
        }
    }
    return undefined;
}

function extractToolResultText(content: readonly unknown[], _callId: string): string {
    const texts: string[] = [];
    for (const part of content) {
        if (!isToolResultPart(part)) {
            continue;
        }
        for (const item of part.content as unknown[]) {
            if (isTextPart(item)) {
                texts.push(item.value);
            } else if (typeof item === 'string') {
                texts.push(item);
            } else {
                texts.push(JSON.stringify(item));
            }
        }
    }
    return texts.join('\n');
}

export function convertToOpenAITools(tools: readonly vscode.LanguageModelChatTool[]): OpenAITool[] {
    return tools.map(tool => ({
        type: 'function',
        function: {
            name: tool.name,
            description: tool.description,
            parameters: tool.inputSchema
        }
    }));
}

/** Rough token estimate (~4 chars/token); used for provideTokenCount. */
export function estimateTokenCount(text: string): number {
    return Math.ceil(text.length / 4);
}

export function estimateMessageTokenCount(
    message: vscode.LanguageModelChatRequestMessage
): number {
    let total = 4; // per-message overhead
    for (const part of message.content as readonly unknown[]) {
        if (isTextPart(part)) {
            total += estimateTokenCount(part.value);
        } else if (isDataPart(part)) {
            total += part.mimeType.startsWith('image/') ? 85 : estimateTokenCount(Buffer.from(part.data).toString('utf-8'));
        } else if (isToolCallPart(part)) {
            total += estimateTokenCount(part.name) + estimateTokenCount(JSON.stringify(part.input));
        } else if (isToolResultPart(part)) {
            total += estimateTokenCount(JSON.stringify(part.content));
        }
    }
    return total;
}
