import { ReasoningEffort } from './types';

/** All reasoning-effort values, low→high. */
export const REASONING_EFFORT_VALUES = ['minimal', 'low', 'medium', 'high'] as const;

const LABELS = ['Minimal', 'Low', 'Medium', 'High'] as const;
const DESCRIPTIONS = [
    'Smallest reasoning budget (fastest)',
    'Low reasoning budget',
    'Balanced reasoning budget',
    'High reasoning budget (slowest)'
] as const;

/**
 * Schema for the per-model reasoning-effort dropdown rendered in the Copilot
 * model picker. This shape is consumed by the `chatProvider` proposed API
 * (`LanguageModelChatInformation.configurationSchema`).
 */
export interface ReasoningEffortSchema {
    type: 'string';
    title: string;
    enum: readonly ReasoningEffort[];
    enumItemLabels: readonly string[];
    enumDescriptions: readonly string[];
    default: ReasoningEffort;
    group: string;
}

/** Options object shapes that may carry a runtime-selected effort. */
export interface RequestOptionsLike {
    modelConfiguration?: Record<string, unknown>;
    configuration?: Record<string, unknown>;
    modelOptions?: { readonly [name: string]: unknown };
}

export function isReasoningEffortValue(v: unknown): v is ReasoningEffort {
    return typeof v === 'string' && (REASONING_EFFORT_VALUES as readonly string[]).includes(v);
}

export function createReasoningEffortSchema(
    defaultValue: ReasoningEffort,
    supportedValues?: readonly ReasoningEffort[]
): ReasoningEffortSchema {
    const values = (supportedValues && supportedValues.length > 0)
        ? supportedValues
        : REASONING_EFFORT_VALUES;
    const indices = values.map(v => REASONING_EFFORT_VALUES.indexOf(v));
    return {
        type: 'string',
        title: 'Reasoning Effort',
        enum: values,
        enumItemLabels: indices.map(i => LABELS[i] ?? ''),
        enumDescriptions: indices.map(i => DESCRIPTIONS[i] ?? ''),
        default: values.includes(defaultValue) ? defaultValue : values[0] ?? 'medium',
        group: 'navigation'
    };
}

/**
 * Resolve the effective reasoning effort for a request: prefer the value the
 * user selected at runtime in the model picker, else the model's default.
 */
export function resolveReasoningEffort(
    options: RequestOptionsLike | undefined,
    modelDefault: ReasoningEffort | undefined
): ReasoningEffort | undefined {
    const candidate =
        options?.modelConfiguration?.reasoningEffort ??
        options?.configuration?.reasoningEffort ??
        options?.modelOptions?.reasoningEffort;
    if (isReasoningEffortValue(candidate)) {
        return candidate;
    }
    return modelDefault;
}
