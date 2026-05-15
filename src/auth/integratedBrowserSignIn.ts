import * as vscode from 'vscode';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { execFile as execFileCb } from 'node:child_process';
import { promisify } from 'node:util';

const execFile = promisify(execFileCb);

/**
 * VS Code 1.110+ ships an integrated browser tab (View > Browser, command
 * `workbench.action.browser.open`). Its Chromium session is stored at:
 *   ~/Library/Application Support/Code/Partitions/vscode-browser/Cookies
 *
 * The `id` cookie for expert.ethz.ch lands in that DB's plaintext `value`
 * column — no encryption, no keychain prompt, no system browser.
 *
 * Chromium uses SQLite WAL mode, so we read via `sqlite3 .backup` (WAL-aware)
 * rather than a raw file copy. We capture the pre-existing cookie value
 * as a baseline and only accept a *new* one, so a stale prior session
 * doesn't get silently re-used.
 */
export async function signInViaIntegratedBrowser(
  verify: (cookie: string) => Promise<boolean>,
): Promise<string | undefined> {
  const cookieDb = integratedBrowserCookieDb();
  if (!cookieDb) {
    vscode.window.showErrorMessage('Code Expert: integrated-browser sign-in is currently only supported on macOS.');
    return undefined;
  }

  // Baseline cookie before we open the tab.
  //  - If it already authenticates → accept it immediately (user is already signed in).
  //  - Otherwise it's stale; we only accept a *different* value once login completes.
  const baseline = await readIdCookie(cookieDb).catch(() => undefined);
  if (baseline && await verify(baseline)) {
    return baseline;
  }

  try {
    await vscode.commands.executeCommand('workbench.action.browser.open', 'https://expert.ethz.ch/');
  } catch (e) {
    vscode.window.showErrorMessage(
      `Code Expert: couldn't open the integrated browser (${(e as Error).message}). ` +
      `Update VS Code to 1.110 or newer.`,
    );
    return undefined;
  }

  const channel = vscode.window.createOutputChannel('Code Expert');
  channel.appendLine('Sign in to expert.ethz.ch in the Browser tab. Waiting for the session cookie…');

  const status = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 9999);
  status.text = '$(sync~spin) Code Expert: waiting for sign-in';
  status.command = 'codeexpert.cancelIntegratedSignIn';
  status.tooltip = 'Click to cancel';
  status.show();

  let cancelled = false;
  const cancelCmd = vscode.commands.registerCommand('codeexpert.cancelIntegratedSignIn', () => {
    cancelled = true;
    channel.appendLine('Sign-in cancelled.');
  });

  try {
    const deadline = Date.now() + 5 * 60_000;
    while (!cancelled && Date.now() < deadline) {
      const v = await readIdCookie(cookieDb).catch(() => undefined);
      if (v && v !== baseline) {
        status.text = '$(sync~spin) Code Expert: verifying session…';
        channel.appendLine('Found a new cookie. Verifying…');
        if (await verify(v)) {
          channel.appendLine('Sign-in OK.');
          return v;
        }
        // Cookie changed but didn't authenticate yet — likely a pre-SSO interim
        // cookie. Reset baseline so we wait for the *next* change.
        channel.appendLine('Cookie didn\'t authenticate yet; still waiting…');
      }
      await sleep(750);
    }
    if (!cancelled) {
      vscode.window.showWarningMessage(
        'Code Expert: timed out waiting for sign-in. Try again or use another sign-in option.',
      );
    }
    return undefined;
  } finally {
    status.dispose();
    cancelCmd.dispose();
  }
}

function integratedBrowserCookieDb(): string | undefined {
  if (process.platform !== 'darwin') return undefined;
  return path.join(
    os.homedir(),
    'Library/Application Support/Code/Partitions/vscode-browser/Cookies',
  );
}

async function readIdCookie(dbPath: string): Promise<string | undefined> {
  const tmp = path.join(os.tmpdir(), `cx-vsbrowser-${process.pid}-${Date.now()}.sqlite`);
  try {
    // `.backup` is WAL-aware: it captures committed pages including those in
    // the -wal sidecar. A raw cp only grabs the main file and misses recent
    // writes. The leading `.timeout` lets sqlite wait briefly for the writer.
    await execFile('sqlite3', [
      dbPath,
      '.timeout 2000',
      `.backup '${tmp}'`,
    ], { encoding: 'utf8' });

    const { stdout } = await execFile('sqlite3', ['-readonly', tmp,
      "SELECT value FROM cookies WHERE host_key IN ('expert.ethz.ch','.expert.ethz.ch') AND name='id' LIMIT 1",
    ], { encoding: 'utf8' });
    const v = stdout.trim();
    return v && v.length > 20 ? v : undefined;
  } finally {
    fs.unlink(tmp).catch(() => undefined);
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}
