import * as vscode from 'vscode';
import { ApiClient } from '../api/client';
import { startTestJob, streamJob } from '../api/runs';
import { readActiveSidecar } from '../sync/openTask';
import { AutoSync } from '../sync/autoSync';

const SETTLE_MS = 400;

let terminal: vscode.Terminal | undefined;
let pty: GraderPty | undefined;

/**
 * `vscode.OutputChannel` strips ANSI escapes. The grader speaks ANSI: yellow
 * headers, red "wrong answer", green correct, green progress bar. Use a
 * Pseudoterminal so colours render natively.
 */
class GraderPty implements vscode.Pseudoterminal {
  private readonly emitter = new vscode.EventEmitter<string>();
  readonly onDidWrite = this.emitter.event;
  open() {}
  close() {}
  write(s: string) {
    // VS Code terminals expect CRLF; the grader already uses \r\n but be safe.
    this.emitter.fire(s.replace(/(?<!\r)\n/g, '\r\n'));
  }
  writeLine(s: string) { this.write(s + '\r\n'); }
}

function ensureTerminal(): GraderPty {
  if (terminal && pty && !terminal.exitStatus) return pty;
  pty = new GraderPty();
  terminal = vscode.window.createTerminal({ name: 'Code Expert', pty });
  return pty;
}

export async function runPublicTests(api: ApiClient, autoSync: AutoSync): Promise<void> {
  const out = ensureTerminal();
  terminal!.show(true);

  const sidecar = await readActiveSidecar();
  if (!sidecar) {
    vscode.window.showWarningMessage('Open a Code Expert task workspace first.');
    return;
  }

  // Bold + reset — gives a visible header that's hard to miss between runs.
  out.writeLine('');
  out.writeLine(`\x1b[1m▶ Test ${sidecar.taskName}\x1b[0m`);
  out.writeLine('\x1b[2m  Syncing local edits…\x1b[0m');
  await autoSync.flush();
  await new Promise((r) => setTimeout(r, SETTLE_MS));

  let jobId: string;
  try {
    jobId = await startTestJob(api, sidecar.projectId);
  } catch (e) {
    out.writeLine(`\x1b[31m✗ ${(e as Error).message}\x1b[0m`);
    return;
  }

  await streamJob(
    api,
    jobId,
    (chunk) => out.write(chunk),
    (s) => {
      if (s.state.terminated) out.writeLine('\x1b[2m— terminated\x1b[0m');
      else if (s.state.done)   out.writeLine('\x1b[2m— done\x1b[0m');
    },
  );
}
