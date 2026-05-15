import * as vscode from 'vscode';

/**
 * Open a webview panel filling the editor area with a "signed in" confirmation.
 * It's not literally fullscreen, but it occupies the active editor column and
 * is impossible to miss after the cookie poll resolves.
 */
export function showSignInSuccess(username?: string): void {
  const panel = vscode.window.createWebviewPanel(
    'codeexpert.signInSuccess',
    'Code Expert',
    vscode.ViewColumn.Active,
    { enableScripts: true, retainContextWhenHidden: false },
  );

  panel.webview.html = html(username);
  panel.webview.onDidReceiveMessage((m) => {
    if (m?.type === 'close') panel.dispose();
  });
}

function html(username?: string): string {
  const greeting = username ? `Welcome back, ${escapeHtml(username)}.` : 'You\'re signed in to Code Expert.';
  return /* html */ `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta http-equiv="Content-Security-Policy"
        content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline';">
  <style>
    html, body { height: 100%; margin: 0; }
    body {
      display: flex; flex-direction: column; align-items: center; justify-content: center;
      gap: 20px; padding: 32px; box-sizing: border-box;
      font-family: var(--vscode-font-family); color: var(--vscode-foreground);
      background: var(--vscode-editor-background);
      text-align: center;
    }
    .check {
      width: 96px; height: 96px; border-radius: 50%;
      background: var(--vscode-testing-iconPassed, #4caf50);
      display: flex; align-items: center; justify-content: center;
      box-shadow: 0 0 0 8px color-mix(in srgb, var(--vscode-testing-iconPassed, #4caf50) 20%, transparent);
    }
    .check svg { width: 56px; height: 56px; }
    h1 { margin: 0; font-size: 28px; font-weight: 600; }
    p  { margin: 0; max-width: 480px; font-size: 14px; line-height: 1.6; color: var(--vscode-descriptionForeground); }
    button {
      margin-top: 12px;
      background: var(--vscode-button-background);
      color: var(--vscode-button-foreground);
      border: none; padding: 10px 24px; font-size: 14px; border-radius: 4px; cursor: pointer;
    }
    button:hover { background: var(--vscode-button-hoverBackground); }
    code { background: var(--vscode-textCodeBlock-background); padding: 2px 6px; border-radius: 3px; font-size: 13px; }
  </style>
</head>
<body>
  <div class="check">
    <svg viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="3" stroke-linecap="round" stroke-linejoin="round">
      <polyline points="4 12 10 18 20 6"/>
    </svg>
  </div>
  <h1>Signed in</h1>
  <p>${greeting} You can close the <code>expert.ethz.ch</code> browser tab now — Code Expert will use the saved session.</p>
  <button id="close">Got it</button>
  <script>
    const vscode = acquireVsCodeApi();
    document.getElementById('close').addEventListener('click', () => vscode.postMessage({ type: 'close' }));
  </script>
</body>
</html>`;
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
}
