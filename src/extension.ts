import * as vscode from 'vscode';
import { FoundryChatProvider } from './provider';
import { CONFIG_NS, ENV_API_KEY, VENDOR_ID } from './types';

let provider: FoundryChatProvider | undefined;
let out: vscode.LogOutputChannel;

export async function activate(context: vscode.ExtensionContext): Promise<void> {
    out = vscode.window.createOutputChannel('Azure Foundry Responses', { log: true });
    out.info('Azure Foundry Responses Provider activating...');

    provider = new FoundryChatProvider(out, context.secrets);
    await provider.initialize();

    context.subscriptions.push(
        vscode.lm.registerLanguageModelChatProvider(VENDOR_ID, provider),
        out,
        { dispose: () => provider?.dispose() }
    );

    const config = provider.getConfiguration();
    out.info(`Endpoint: ${config.endpoint || '(not set)'}`);
    out.info(`Models: ${config.models.map(m => m.id).join(', ') || '(none)'}`);
    if (process.env[ENV_API_KEY]) {
        out.info(`${ENV_API_KEY} is present in the environment.`);
    }

    context.subscriptions.push(
        vscode.commands.registerCommand('azureFoundry.setApiKey', setApiKeyCommand),
        vscode.commands.registerCommand('azureFoundry.clearApiKey', clearApiKeyCommand),
        vscode.commands.registerCommand('azureFoundry.refreshModels', () => {
            provider?.refreshConfig();
            vscode.window.showInformationMessage('Azure Foundry: models refreshed.');
        }),
        vscode.commands.registerCommand('azureFoundry.openSettings', () => {
            vscode.commands.executeCommand('workbench.action.openSettings', CONFIG_NS);
        })
    );

    context.subscriptions.push(
        vscode.workspace.onDidChangeConfiguration(e => {
            if (e.affectsConfiguration(CONFIG_NS)) {
                out.info('Configuration changed, refreshing...');
                provider?.refreshConfig();
            }
        })
    );

    out.info('Azure Foundry Responses Provider activated');
    promptIfUnconfigured();
}

function promptIfUnconfigured(): void {
    const config = provider!.getConfiguration();
    if (!config.endpoint) {
        vscode.window.showWarningMessage(
            'Azure Foundry: endpoint not configured.',
            'Open Settings'
        ).then(a => {
            if (a === 'Open Settings') {
                vscode.commands.executeCommand('azureFoundry.openSettings');
            }
        });
    } else if (!provider!.isReady()) {
        vscode.window.showWarningMessage(
            'Azure Foundry: API key not configured. Set it, or export AZURE_OPENAI_API_KEY.',
            'Set API Key'
        ).then(a => {
            if (a === 'Set API Key') {
                vscode.commands.executeCommand('azureFoundry.setApiKey');
            }
        });
    }
}

async function setApiKeyCommand(): Promise<void> {
    const key = await vscode.window.showInputBox({
        title: 'Azure Foundry - Set API Key',
        prompt: 'Enter the api-key value for your Azure Foundry / APIM endpoint',
        password: true,
        ignoreFocusOut: true,
        placeHolder: 'api-key...',
        validateInput: v => (v && v.trim().length > 0 ? undefined : 'API key cannot be empty')
    });
    if (key) {
        await provider?.setApiKey(key.trim());
        vscode.window.showInformationMessage('Azure Foundry: API key saved.');
    }
}

async function clearApiKeyCommand(): Promise<void> {
    const confirm = await vscode.window.showWarningMessage(
        'Clear the stored Azure Foundry API key?',
        { modal: true },
        'Yes'
    );
    if (confirm === 'Yes') {
        await provider?.clearApiKey();
        vscode.window.showInformationMessage('Azure Foundry: API key cleared.');
    }
}

export function deactivate(): void {
    out?.info('Azure Foundry Responses Provider deactivating...');
}
