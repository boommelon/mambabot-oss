// Fake `agy login --no-browser`: prints Google's sign-in URL, then reads the code from stdin.
// 'good-code' writes the token (account FAKE_AGY_LOGIN_EMAIL) into $HOME/.gemini and exits 0;
// anything else fails like the real CLI.
import readline from 'node:readline';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

process.stdout.write('Open this URL in a browser to sign in with Google:\n\n  https://accounts.google.com/o/oauth2/auth?client_id=fake&state=x\n\nPaste the authorization code (or full callback URL) and press Enter:\n');
const rl = readline.createInterface({ input: process.stdin });
rl.once('line', (line) => {
  if (line.trim() !== 'good-code') {
    process.stdout.write('Error: invalid authorization code\n');
    process.exit(1);
  }
  const dir = join(process.env.HOME || '', '.gemini', 'antigravity-cli');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'antigravity-oauth-token'), JSON.stringify({ access_token: 'tok-new', id_token_email: process.env.FAKE_AGY_LOGIN_EMAIL || 'added@example.test' }));
  process.exit(0);
});
rl.once('close', () => process.exit(1));
