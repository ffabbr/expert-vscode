import * as vscode from 'vscode';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as os from 'node:os';
import { ApiClient } from '../api/client';
import { TaskNode } from '../views/TaskTreeProvider';
import { getOrCreateStudentAttempt, getDescription } from '../api/projects';
import { getFileContent, getProjectTree, walkFiles } from '../api/files';

const SIDECAR = '.codeexpert.json';

export interface TaskSidecar {
  taskId: string;
  projectId: string;
  courseUrl?: string;
  semester?: string;
  taskName: string;
  syncedAt: number;
  /** Relative path → server fileKey. Used by the save-on-write sync. */
  fileKeyByPath: Record<string, string>;
  /** Paths that are read-only on the server — we never push those. */
  readonlyPaths: string[];
}

/**
 * Pull a task's files into ~/CodeExpert/<semester>/<course>/<task>/ and open it.
 *
 * Writes a `.codeexpert.json` sidecar so later commands (run/submit) can read
 * the projectId without re-prompting.
 */
export async function openTask(api: ApiClient, node: TaskNode): Promise<void> {
  if (node.kind !== 'task' || !node.refs.task) return;
  const task = node.refs.task;
  const enrollment = node.refs.enrollment;
  const semester = node.refs.semester ?? task.semester;

  await vscode.window.withProgress(
    { location: vscode.ProgressLocation.Notification, title: `Code Expert: opening ${task.name}…` },
    async (progress) => {
      progress.report({ message: 'resolving project' });
      const projectId = await getOrCreateStudentAttempt(api, task._id);

      progress.report({ message: 'fetching file tree' });
      const tree = await getProjectTree(api, projectId);

      const dir = path.join(resolveSyncRoot(), sanitize(semester ?? ''), sanitize(enrollment?.url ?? ''), sanitize(task.name));
      await fs.mkdir(dir, { recursive: true });

      progress.report({ message: 'fetching files' });
      const readonlyGlobs: Record<string, boolean> = {};
      const fileKeyByPath: Record<string, string> = {};
      const readonlyPaths: string[] = [];
      for (const f of walkFiles(tree.tree)) {
        if (!f.path || f.type === 'inode/directory') continue;
        const dest = path.join(dir, f.path);
        await fs.mkdir(path.dirname(dest), { recursive: true });
        const { content } = await getFileContent(api, projectId, f.key);
        await fs.writeFile(dest, content, 'utf8');

        const rel = f.path.replace(/^\/+/, '');
        fileKeyByPath[rel] = f.key;
        if (f.readOnly) {
          readonlyGlobs[rel] = true;
          readonlyPaths.push(rel);
        }
      }

      // Lock readonly files at the editor level (no OS chmod — keeps re-sync writable).
      const vscodeDir = path.join(dir, '.vscode');
      await fs.mkdir(vscodeDir, { recursive: true });
      const settingsPath = path.join(vscodeDir, 'settings.json');
      const existing = await readJsonIfExists(settingsPath);
      const merged = { ...existing, 'files.readonlyInclude': readonlyGlobs };
      await fs.writeFile(settingsPath, JSON.stringify(merged, null, 2), 'utf8');

      progress.report({ message: 'fetching description' });
      try {
        const md = await getDescription(api, projectId);
        if (md) {
          await fs.writeFile(path.join(dir, 'TASK.md'), md, 'utf8');
          readonlyGlobs['TASK.md'] = true;
          // Re-write settings.json so TASK.md ends up locked too.
          await fs.writeFile(settingsPath, JSON.stringify({ ...existing, 'files.readonlyInclude': readonlyGlobs }, null, 2), 'utf8');
        }
      } catch { /* description is best-effort */ }

      const sidecar: TaskSidecar = {
        taskId: task._id,
        projectId,
        courseUrl: enrollment?.url,
        semester,
        taskName: task.name,
        syncedAt: Date.now(),
        fileKeyByPath,
        readonlyPaths,
      };
      await fs.writeFile(path.join(dir, SIDECAR), JSON.stringify(sidecar, null, 2), 'utf8');

      await vscode.commands.executeCommand('vscode.openFolder', vscode.Uri.file(dir), { forceNewWindow: false });
    },
  );
}

/**
 * Find the sidecar for the active workspace, if any.
 */
export async function readActiveSidecar(): Promise<TaskSidecar | undefined> {
  const folders = vscode.workspace.workspaceFolders;
  if (!folders || folders.length === 0) return undefined;
  for (const f of folders) {
    try {
      const raw = await fs.readFile(path.join(f.uri.fsPath, SIDECAR), 'utf8');
      return JSON.parse(raw) as TaskSidecar;
    } catch { /* try next */ }
  }
  return undefined;
}

function resolveSyncRoot(): string {
  const configured = vscode.workspace.getConfiguration('codeexpert').get<string>('syncRoot');
  if (configured && configured.trim().length > 0) return configured;
  return path.join(os.homedir(), 'CodeExpert');
}

function sanitize(name: string): string {
  return (name || '').replace(/[<>:"/\\|?*\x00-\x1F]/g, '_').trim() || '_';
}

async function readJsonIfExists(p: string): Promise<Record<string, unknown>> {
  try { return JSON.parse(await fs.readFile(p, 'utf8')) as Record<string, unknown>; }
  catch { return {}; }
}
