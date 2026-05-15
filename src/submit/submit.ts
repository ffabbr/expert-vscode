import * as vscode from 'vscode';
import { ApiClient } from '../api/client';
import { createSubmission, watchForNextSubmission } from '../api/submissions';
import { readActiveSidecar } from '../sync/openTask';
import { AutoSync } from '../sync/autoSync';

const SETTLE_MS = 400;

export async function submit(api: ApiClient, autoSync: AutoSync): Promise<void> {
  const sidecar = await readActiveSidecar();
  if (!sidecar) {
    vscode.window.showWarningMessage('Open a Code Expert task workspace first.');
    return;
  }

  const ok = await vscode.window.showWarningMessage(
    `Submit "${sidecar.taskName}" to Code Expert? The best submission counts toward your grade.`,
    { modal: true },
    'Submit',
  );
  if (ok !== 'Submit') return;

  await vscode.window.withProgress(
    {
      location: vscode.ProgressLocation.Notification,
      title: `Code Expert: submitting "${sidecar.taskName}"…`,
      cancellable: false,
    },
    async (progress) => {
      progress.report({ message: 'syncing local edits' });
      await autoSync.flush();
      await new Promise((r) => setTimeout(r, SETTLE_MS));

      const watcher = await watchForNextSubmission(api, sidecar.projectId);
      try {
        progress.report({ message: 'creating submission' });
        const { late } = await createSubmission(api, sidecar.projectId);

        progress.report({ message: 'waiting for feedback URL' });
        let row;
        try {
          row = await watcher.next(20_000);
        } catch {
          row = undefined;
        }

        const id = row?.feedbackProjectId ?? row?.projectId ?? sidecar.projectId;
        const url = vscode.Uri.parse(`https://expert.ethz.ch/ide2/${id}`);
        await vscode.env.openExternal(url);

        vscode.window.showInformationMessage(
          `Code Expert: submission created${late ? ' (late)' : ''}.${row ? '' : ' (Feedback URL may take a moment.)'}`,
        );
      } catch (e) {
        vscode.window.showErrorMessage(`Submit failed: ${(e as Error).message}`);
      } finally {
        watcher.close();
      }
    },
  );
}
