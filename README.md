# Azure Foundry Responses Provider

A self-contained VS Code extension that registers an **Azure AI Foundry / Azure API Management** endpoint as a chat model for **GitHub Copilot Chat**, using the **Responses API** (OpenAI-compatible) with **`api-key` header** authentication.

It targets endpoints such as:

```
https://<hostname>.azure-api.net/aifoundry/openai
```

The extension appends `/responses` to that base URL and authenticates with the
`api-key` HTTP header (the Azure convention) instead of `Authorization: Bearer`.

## Why this extension

Built from scratch on VS Code's **stable** `LanguageModelChatProvider` API, so
it installs and runs on stock VS Code. The only proposed-API usage is the
optional per-model **reasoning-effort dropdown** (see below), which degrades
gracefully when the proposal isn't enabled. Minimal dependencies (only the
`openai` SDK), no bundled tokenizer binaries.

## Setup

1. Install the `.vsix` (`code --install-extension azure-foundry-responses-0.2.0.vsix`).
2. Set the endpoint — **Azure Foundry: Open Settings**, then `azureFoundry.endpoint`:
   `https://<hostname>.azure-api.net/aifoundry/openai`
3. Provide the API key, either:
   - Run **Azure Foundry: Set API Key** (stored in VS Code SecretStorage), or
   - Export `AZURE_OPENAI_API_KEY` in the environment VS Code is launched from
     (auto-injected when no key is stored; toggle via `azureFoundry.useEnvApiKey`).
4. Open Copilot Chat → model picker → pick your **Azure Foundry** model.

## Settings

| Setting | Description | Default |
|---|---|---|
| `azureFoundry.endpoint` | Responses API base URL (`/responses` is appended) | `""` |
| `azureFoundry.apiVersion` | Optional `api-version` query param for native Azure OpenAI endpoints | `""` |
| `azureFoundry.useEnvApiKey` | Fall back to `AZURE_OPENAI_API_KEY` when no key is stored | `true` |
| `azureFoundry.models` | Models to register (see below) | one `gpt-4.1` entry |
| `azureFoundry.defaultParameters` | Default sampling params (non-reasoning models) | `{ "temperature": 0.2 }` |

### Model entry fields

| Field | Required | Notes |
|---|---|---|
| `id` | ✅ | Deployment / model name sent to the API |
| `name` | ✅ | Display name in the picker |
| `family` | ✅ | e.g. `gpt-4.1`, `o3` |
| `version` | | Version string |
| `maxInputTokens` / `maxOutputTokens` | | Token limits |
| `capabilities.imageInput` / `capabilities.toolCalling` | | Feature flags |
| `reasoningEffort` | | Default effort for reasoning models (disables `temperature`); also the picker dropdown default |
| `supportedReasoningEfforts` | | Restrict the picker effort dropdown to a subset (e.g. `["low","high"]`) |

## Per-model reasoning effort

Set `reasoningEffort` on a model to mark it as a reasoning model. In the Copilot
model picker, that model then shows a **Reasoning Effort** dropdown so you can
switch effort per request without editing settings:

```jsonc
{
  "id": "o3",
  "name": "o3",
  "family": "o3",
  "reasoningEffort": "medium",              // dropdown default
  "supportedReasoningEfforts": ["low", "medium", "high"]  // optional: limit choices
}
```

The selected effort is sent as `reasoning.effort` on the Responses API request.

> ⚠️ The dropdown uses VS Code's `chatProvider` **proposed API**
> (`configurationSchema`). It renders only when the proposal is enabled:
> `code --enable-proposed-api local.azure-foundry-responses`, or on VS Code
> Insiders. On stock VS Code the extension still works — it just falls back to
> each model's default `reasoningEffort` (no dropdown).

## Commands

- **Azure Foundry: Set API Key**
- **Azure Foundry: Clear API Key**
- **Azure Foundry: Refresh Models**
- **Azure Foundry: Open Settings**

## Build from source

```bash
npm install
npm run compile   # type-check
npm run package   # produce the .vsix
```

## Notes

- `provideTokenCount` uses a lightweight ~4-chars/token estimate (no tokenizer binary).
- Tool calling and image input are supported through the Responses API.
- Extended-thinking/reasoning-summary *streaming* (the `LanguageModelThinkingPart`
  proposal) is intentionally omitted; reasoning effort is still controllable via
  the picker dropdown / model config.
