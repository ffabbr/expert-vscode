import * as vscode from 'vscode';
import { AuthManager } from './auth/AuthManager';
import { ApiClient } from './api/client';
import { TaskTreeProvider, TaskNode } from './views/TaskTreeProvider';
import { openTask } from './sync/openTask';
import { runPublicTests } from './run/runTests';
import { submit } from './submit/submit';
import { AutoSync } from './sync/autoSync';

export interface Deps {
  auth: AuthManager;
  api: ApiClient;
  tree: TaskTreeProvider;
  autoSync: AutoSync;
}

export function registerCommands(ctx: vscode.ExtensionContext, d: Deps) {
  const r = (id: string, fn: (...a: any[]) => any) =>
    ctx.subscriptions.push(vscode.commands.registerCommand(id, fn));

  r('codeexpert.signIn',  () => d.auth.signIn());
  r('codeexpert.signOut', () => d.auth.signOut());
  r('codeexpert.refresh', () => d.tree.refresh());

  r('codeexpert.openTask', async (node?: TaskNode) => {
    if (!node) {
      vscode.window.showInformationMessage('Open a task from the Code Expert tree view.');
      return;
    }
    await openTask(d.api, node);
  });

  r('codeexpert.runTests', () => runPublicTests(d.api, d.autoSync));
  r('codeexpert.submit',   () => submit(d.api, d.autoSync));
}
