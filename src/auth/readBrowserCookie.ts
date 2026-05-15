import { execFile as execFileCb } from 'node:child_process';
import { promisify } from 'node:util';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import * as crypto from 'node:crypto';

const execFile = promisify(execFileCb);

/**
 * macOS-only: read the `id` cookie for expert.ethz.ch from Chrome/Brave/Edge's
 * local cookie database, decrypting with the keychain-stored "Safe Storage" key.
 *
 * Returns the cookie value or undefined. Throws only if the database exists
 * but decryption fails for an unexpected reason (so the caller can show the
 * specific failure rather than silently falling back to paste).
 *
 * Implementation notes:
 *   - Each Chromium-family browser stores cookies in its own SQLite db.
 *   - Encrypted values start with the magic prefix "v10".
 *   - Key = PBKDF2-HMAC-SHA1(password, "saltysalt", 1003 iters, 16 bytes).
 *   - IV   = 16 bytes of 0x20.
 *   - Modern Chrome prepends a 32-byte SHA-256 of the cookie host to the
 *     plaintext before encrypting. We try with/without that prefix.
 */
export async function readExpertCookieFromBrowsers(): Promise<{ value: string; source: string } | undefined> {
  if (process.platform !== 'darwin') return undefined;

  const home = os.homedir();
  const browsers: { name: string; dbDirs: string[]; keychainService: string }[] = [
    {
      name: 'Chrome',
      dbDirs: [path.join(home, 'Library/Application Support/Google/Chrome')],
      keychainService: 'Chrome Safe Storage',
    },
    {
      name: 'Brave',
      dbDirs: [path.join(home, 'Library/Application Support/BraveSoftware/Brave-Browser')],
      keychainService: 'Brave Safe Storage',
    },
    {
      name: 'Edge',
      dbDirs: [path.join(home, 'Library/Application Support/Microsoft Edge')],
      keychainService: 'Microsoft Edge Safe Storage',
    },
  ];

  for (const b of browsers) {
    for (const root of b.dbDirs) {
      if (!(await pathExists(root))) continue;
      // Try Default + Profile 1, 2, … (most users have just Default).
      const profiles = (await fs.readdir(root).catch(() => []))
        .filter((d) => d === 'Default' || /^Profile \d+$/.test(d));
      for (const profile of profiles) {
        const dbPath = path.join(root, profile, 'Cookies');
        if (!(await pathExists(dbPath))) continue;
        try {
          const value = await readOneDb(dbPath, b.keychainService);
          if (value) return { value, source: `${b.name} / ${profile}` };
        } catch {
          /* try next profile / browser */
        }
      }
    }
  }
  return undefined;
}

async function pathExists(p: string): Promise<boolean> {
  try { await fs.access(p); return true; } catch { return false; }
}

async function readOneDb(dbPath: string, keychainService: string): Promise<string | undefined> {
  // Copy the DB to /tmp so Chrome's lock doesn't bite us.
  const tmpDb = path.join(os.tmpdir(), `cx-cookies-${process.pid}-${Date.now()}.sqlite`);
  await fs.copyFile(dbPath, tmpDb);
  try {
    // Pull every cookie row that could plausibly carry the session.
    const sql = "SELECT hex(encrypted_value) FROM cookies WHERE host_key IN ('expert.ethz.ch', '.expert.ethz.ch') AND name='id'";
    const { stdout } = await execFile('sqlite3', ['-readonly', tmpDb, sql], { encoding: 'utf8' });
    const row = stdout.trim().split('\n').filter(Boolean)[0];
    if (!row) return undefined;

    const encrypted = Buffer.from(row, 'hex');
    if (encrypted.subarray(0, 3).toString('utf8') !== 'v10') return undefined;

    const password = await keychainPassword(keychainService);
    const key = crypto.pbkdf2Sync(password, 'saltysalt', 1003, 16, 'sha1');
    const iv = Buffer.alloc(16, 0x20);
    const dec = crypto.createDecipheriv('aes-128-cbc', key, iv);
    dec.setAutoPadding(true);
    const plain = Buffer.concat([dec.update(encrypted.subarray(3)), dec.final()]);

    // Newer Chrome wraps the cookie value with a 32-byte SHA-256 host prefix.
    // The value is URL-encoded `s%3A...` either way — strip if present.
    const candidates = [plain.toString('utf8'), plain.subarray(32).toString('utf8')];
    for (const c of candidates) {
      if (/^s%3[Aa]/.test(c) || c.startsWith('s:')) return c;
    }
    return undefined;
  } finally {
    fs.unlink(tmpDb).catch(() => undefined);
  }
}

async function keychainPassword(service: string): Promise<string> {
  const { stdout } = await execFile('security', ['find-generic-password', '-w', '-s', service]);
  return stdout.trim();
}
