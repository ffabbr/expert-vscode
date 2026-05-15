import * as vscode from 'vscode';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { AuthManager } from './auth/AuthManager';
import { ApiClient } from './api/client';
import { TaskTreeProvider } from './views/TaskTreeProvider';
import { registerCommands } from './commands';
import { registerAutoSync } from './sync/autoSync';

let auth: AuthManager;
let api: ApiClient;

export async function activate(context: vscode.ExtensionContext) {
  const cfg = vscode.workspace.getConfiguration('codeexpert');
  const apiBase = cfg.get<string>('apiBase') ?? 'https://expert.ethz.ch';

  auth = new AuthManager(context.secrets);
  api = new ApiClient(apiBase, () => auth.getCookieHeader());
  context.subscriptions.push({ dispose: () => api.disconnect() });

  const tree = new TaskTreeProvider(api, auth);
  context.subscriptions.push(
    vscode.window.registerTreeDataProvider('codeexpert.tree', tree),
  );

  const autoSync = registerAutoSync(context, api);
  registerCommands(context, { auth, api, tree, autoSync });

  // Surface auth state on the status bar.
  const status = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100);
  status.text = '$(mortar-board) Code Expert';
  status.command = 'codeexpert.signIn';
  status.show();
  context.subscriptions.push(status);

  auth.onDidChangeState((s) => {
    status.text = s.signedIn
      ? `$(mortar-board) ${s.username ?? 'signed in'}`
      : '$(mortar-board) Code Expert: sign in';
  });

  await setTaskContextKey();
  await maybeOpenTaskPreview(context);
}

/** Set the `codeexpert.hasTask` when clause based on workspace sidecar presence. */
async function setTaskContextKey() {
  const folders = vscode.workspace.workspaceFolders;
  const hasTask = !!folders?.some((f) => fs.existsSync(path.join(f.uri.fsPath, '.codeexpert.json')));
  await vscode.commands.executeCommand('setContext', 'codeexpert.hasTask', hasTask);
}

/**
 * If the workspace contains a `.codeexpert.json` sidecar, open TASK.md in
 * rendered preview mode. Runs once per workspace, gated by globalState so
 * the user can close the preview without it reopening on every reload.
 */
async function maybeOpenTaskPreview(context: vscode.ExtensionContext) {
  const folders = vscode.workspace.workspaceFolders;
  if (!folders || folders.length === 0) return;
  for (const folder of folders) {
    const root = folder.uri.fsPath;
    const sidecarPath = path.join(root, '.codeexpert.json');
    const mdPath = path.join(root, 'TASK.md');
    if (!fs.existsSync(sidecarPath) || !fs.existsSync(mdPath)) continue;

    const stat = fs.statSync(mdPath);
    const seenKey = `codeexpert.previewSeen:${mdPath}:${stat.mtimeMs}`;
    if (context.globalState.get<boolean>(seenKey)) continue;
    await context.globalState.update(seenKey, true);

    // `markdown.showPreview` opens the rendered view; pass the URI explicitly
    // so it works without an active editor.
    await vscode.commands.executeCommand('markdown.showPreview', vscode.Uri.file(mdPath));
    return; // only one task per workspace
  }
}

export function deactivate() {}
