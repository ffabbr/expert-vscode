import * as vscode from 'vscode';
import * as path from 'node:path';
import { ApiClient } from '../api/client';
import { pushFileContent } from '../api/files';
import { TaskSidecar, readActiveSidecar } from './openTask';

export interface AutoSync {
  /** Save all dirty editors and wait until every triggered push has resolved. */
  flush(): Promise<void>;
}

/**
 * Push edits to Code Expert on every save.
 *
 * Hooks `onDidSaveTextDocument` and uploads via `autosaves_set` — the exact
 * method the web IDE uses. Read-only files are skipped (defense in depth on
 * top of VS Code's `files.readonlyInclude`).
 *
 * Exposes `flush()` so that "Run tests" / "Submit" can guarantee local edits
 * have reached the server before the run starts.
 */
export function registerAutoSync(context: vscode.ExtensionContext, api: ApiClient): AutoSync {
  const channel = vscode.window.createOutputChannel('Code Expert');
  let cached: { root: string; sidecar: TaskSidecar } | undefined;
  const pending = new Set<Promise<void>>();

  void (async () => {
    const root = workspaceRoot();
    if (!root) return;
    const sidecar = await readActiveSidecar();
    if (sidecar) cached = { root, sidecar };
  })();

  const onSave = vscode.workspace.onDidSaveTextDocument((doc) => {
    const p = pushIfRelevant(doc);
    pending.add(p);
    p.finally(() => pending.delete(p));
  });

  context.subscriptions.push(onSave, channel);

  async function pushIfRelevant(doc: vscode.TextDocument): Promise<void> {
    const root = workspaceRoot();
    if (!root || !doc.uri.fsPath.startsWith(root)) return;

    const rel = path.relative(root, doc.uri.fsPath);
    if (rel === '.codeexpert.json' || rel.startsWith('.vscode' + path.sep)) return;

    if (!cached || cached.root !== root) {
      const sidecar = await readActiveSidecar();
      if (!sidecar) return;
      cached = { root, sidecar };
    }
    const { sidecar } = cached;
    const fileKey = sidecar.fileKeyByPath[rel];
    if (!fileKey) return;
    if (sidecar.readonlyPaths.includes(rel)) {
      channel.appendLine(`Skipping ${rel}: server-side read-only.`);
      return;
    }

    try {
      await pushFileContent(api, sidecar.projectId, fileKey, doc.getText());
      channel.appendLine(`↑ ${rel}`);
    } catch (e) {
      const msg = (e as Error).message;
      channel.appendLine(`✗ ${rel}: ${msg}`);
      vscode.window.showErrorMessage(`Code Expert: failed to upload ${rel} — ${msg}`);
    }
  }

  return {
    async flush() {
      await vscode.workspace.saveAll(false);
      // saveAll fires onDidSaveTextDocument synchronously, populating `pending`.
      while (pending.size > 0) {
        await Promise.all([...pending]);
      }
    },
  };
}

function workspaceRoot(): string | undefined {
  const folders = vscode.workspace.workspaceFolders;
  return folders && folders.length > 0 ? folders[0].uri.fsPath : undefined;
}
