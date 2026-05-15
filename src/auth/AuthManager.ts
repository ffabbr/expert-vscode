import * as vscode from 'vscode';
import { readExpertCookieFromBrowsers } from './readBrowserCookie';
import { signInViaIntegratedBrowser } from './integratedBrowserSignIn';
import { showSignInSuccess } from './showSignInSuccess';

const KEY_COOKIE = 'codeexpert.idCookie';

export interface AuthState {
  signedIn: boolean;
  username?: string;
}

/**
 * Cookie-based auth.
 *
 * Code Expert authenticates with an httpOnly signed cookie named `id`
 * (Express `s:<value>.<sig>`), issued during the SWITCH edu-ID OAuth flow.
 * httpOnly means no in-page or webview JS can read it, so we offer two paths:
 *
 *   1. Auto: copy the cookie out of the user's Chrome/Brave/Edge cookie DB
 *      (decrypted via the macOS keychain). Zero typing if the user is already
 *      logged in to expert.ethz.ch in one of those browsers.
 *   2. Manual: user pastes the cookie value from DevTools.
 */
export class AuthManager {
  private readonly _onDidChangeState = new vscode.EventEmitter<AuthState>();
  readonly onDidChangeState = this._onDidChangeState.event;

  constructor(private readonly secrets: vscode.SecretStorage) {}

  async getState(): Promise<AuthState> {
    const cookie = await this.secrets.get(KEY_COOKIE);
    return { signedIn: !!cookie };
  }

  async getCookieHeader(): Promise<string | undefined> {
    const v = await this.secrets.get(KEY_COOKIE);
    return v ? `id=${v}` : undefined;
  }

  async signIn(): Promise<void> {
    const pick = await vscode.window.showQuickPick(
      [
        {
          label: '$(globe) Sign in inside VS Code (Recommended)',
          description: 'Opens expert.ethz.ch in VS Code\'s integrated browser tab',
          detail: 'Requires VS Code 1.110+ on macOS. No external browser, no keychain prompt.',
          id: 'integrated',
        },
        {
          label: '$(browser) Import from Chrome / Brave / Edge',
          description: 'Auto, but triggers a macOS keychain confirmation prompt',
          detail: 'You must already be logged in to expert.ethz.ch in that browser.',
          id: 'auto',
        },
        {
          label: '$(edit) Paste cookie manually',
          description: 'DevTools → Application → Cookies → `id`',
          id: 'manual',
        },
        {
          label: '$(link-external) Open expert.ethz.ch in default browser',
          description: 'Log in first, then run sign-in again',
          id: 'open',
        },
      ] as const,
      { title: 'Sign in to Code Expert', ignoreFocusOut: true },
    );
    if (!pick) return;

    if (pick.id === 'open') {
      await vscode.env.openExternal(vscode.Uri.parse('https://expert.ethz.ch/'));
      return;
    }

    if (pick.id === 'integrated') {
      const value = await signInViaIntegratedBrowser((candidate) => this.verifyCookie(candidate));
      if (!value) return;
      await this.secrets.store(KEY_COOKIE, value);
      this._onDidChangeState.fire({ signedIn: true });
      showSignInSuccess();
      return;
    }

    if (pick.id === 'auto') {
      const value = await vscode.window.withProgress(
        { location: vscode.ProgressLocation.Notification, title: 'Code Expert: importing cookie from browser…' },
        async () => {
          try { return await readExpertCookieFromBrowsers(); }
          catch (e) {
            vscode.window.showErrorMessage(`Code Expert: cookie import failed — ${(e as Error).message}`);
            return undefined;
          }
        },
      );

      if (!value) {
        const fallback = await vscode.window.showWarningMessage(
          'Code Expert: no `id` cookie found in Chrome/Brave/Edge. Are you signed in to expert.ethz.ch in one of them?',
          'Paste manually', 'Open expert.ethz.ch',
        );
        if (fallback === 'Paste manually') return this.signInManual();
        if (fallback === 'Open expert.ethz.ch') {
          await vscode.env.openExternal(vscode.Uri.parse('https://expert.ethz.ch/'));
        }
        return;
      }

      await this.secrets.store(KEY_COOKIE, value.value);
      this._onDidChangeState.fire({ signedIn: true });
      vscode.window.showInformationMessage(`Code Expert: signed in (from ${value.source}).`);
      return;
    }

    return this.signInManual();
  }

  private async signInManual(): Promise<void> {
    const value = await vscode.window.showInputBox({
      prompt: 'Paste the value of the `id` cookie from expert.ethz.ch',
      password: true,
      ignoreFocusOut: true,
      placeHolder: 's%3A…',
      validateInput: (v) => v && v.length > 20 ? null : 'Looks too short — make sure you copied the full Value column.',
    });
    if (!value) return;
    await this.secrets.store(KEY_COOKIE, value);
    this._onDidChangeState.fire({ signedIn: true });
    vscode.window.showInformationMessage('Code Expert: signed in.');
  }

  /**
   * Quick HTTP probe to confirm the candidate `id` cookie actually
   * authenticates. We hit `/api/me` or any logged-in-only page; SWITCH-issued
   * but un-completed pre-SSO cookies return 401/redirect, real ones return 200.
   *
   * Implemented as a simple HEAD on `/enrolled` — that route 302's to /login
   * when unauthenticated, and 200s when authenticated.
   */
  private async verifyCookie(cookie: string): Promise<boolean> {
    try {
      const res = await fetch('https://expert.ethz.ch/enrolled', {
        method: 'GET',
        redirect: 'manual',
        headers: { Cookie: `id=${cookie}` },
      });
      // 200 = authenticated. 302 to /login (or anywhere else) = not yet.
      return res.status === 200;
    } catch {
      return false;
    }
  }

  async signOut(): Promise<void> {
    await this.secrets.delete(KEY_COOKIE);
    this._onDidChangeState.fire({ signedIn: false });
  }
}
