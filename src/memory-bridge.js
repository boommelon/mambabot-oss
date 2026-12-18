// Standalone zero-dependency decentralized memory bridge script generator.
// Extracted from routes-memory.js to keep route modules concise (<= 600 lines).

export function buildBridgeScript(origin) {
  return `#!/usr/bin/env node
// MambaBot Plug-and-Play Decentralized Memory Bridge (zero dependencies, Node 18+).
// Syncs shared memory cards from/to your MambaBot host and optionally injects a safe
// content-hashed managed block into ~/.claude/CLAUDE.md, ~/.codex/AGENTS.md, ~/.gemini/GEMINI.md.
// Usage:
//   MAMBAMEM_URL="${origin}" MAMBAMEM_TOKEN="mbm_..." node memory-bridge.mjs pull
//   MAMBAMEM_URL="${origin}" MAMBAMEM_TOKEN="mbm_..." node memory-bridge.mjs push
//   MAMBAMEM_URL="${origin}" MAMBAMEM_TOKEN="mbm_..." node memory-bridge.mjs apply-cli
import { createHash } from 'node:crypto';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { homedir, hostname } from 'node:os';
import { join } from 'node:path';

const URL = (process.env.MAMBAMEM_URL || '${origin}').replace(/\\/+$/, '');
const TOKEN = process.env.MAMBAMEM_TOKEN || '';
const DIR = join(homedir(), '.mambabot-memory');
const CLI_TARGETS = [
  join(homedir(), '.claude', 'CLAUDE.md'),
  join(homedir(), '.codex', 'AGENTS.md'),
  join(homedir(), '.gemini', 'GEMINI.md'),
];
const MARK_START = '<!-- mambabot-shared-memory:';
const MARK_END = '<!-- mambabot-shared-memory:end -->';
const sha = (s) => createHash('sha256').update(s, 'utf8').digest('hex');

if (!TOKEN) { console.error('Missing MAMBAMEM_TOKEN'); process.exit(1); }
const headers = { Authorization: 'Bearer ' + TOKEN, 'Content-Type': 'application/json' };

async function pull() {
  const res = await fetch(URL + '/api/memory/sync', { headers });
  if (!res.ok) throw new Error('Sync failed: ' + res.status + ' ' + await res.text());
  const data = await res.json();
  await mkdir(join(DIR, 'cards'), { recursive: true, mode: 0o700 });
  await writeFile(join(DIR, 'index.json'), JSON.stringify(data, null, 2), { mode: 0o600 });
  for (const c of data.cards || []) {
    await writeFile(join(DIR, 'cards', c.id + '.md'), '# ' + c.title + '\\n\\n' + c.body.trim() + '\\n', { mode: 0o600 });
  }
  console.log('Pulled', (data.cards || []).length, 'shared cards from', data.nodeId, 'to', DIR);
  return data;
}

async function applyCli() {
  const res = await fetch(URL + '/api/memory/sync?format=markdown', { headers });
  if (!res.ok) throw new Error('Bundle fetch failed: ' + res.status);
  const body = (await res.text()).replace(/\\r\\n/g, '\\n').trim() + '\\n';
  const block = MARK_START + sha(body) + ' -->\\n' + body + MARK_END;
  for (const file of CLI_TARGETS) {
    const dir = file.slice(0, file.lastIndexOf('/'));
    await mkdir(dir, { recursive: true }).catch(() => {});
    const old = await readFile(file, 'utf8').catch(() => '');
    const re = new RegExp(MARK_START + '[0-9a-f]{64} -->\\\\r?\\\\n[\\\\s\\\\S]*?' + MARK_END);
    const next = re.test(old) ? old.replace(re, block) : (old ? old.trimEnd() + '\\n\\n' : '') + block + '\\n';
    await writeFile(file, next, 'utf8');
    console.log('Updated managed memory block in', file);
  }
}

async function push() {
  const idx = JSON.parse(await readFile(join(DIR, 'index.json'), 'utf8').catch(() => '{"cards":[]}'));
  const prevById = new Map((idx.cards || []).map((c) => [c.id, c]));
  const files = await readdir(join(DIR, 'cards')).catch(() => []);
  const cards = [];
  for (const name of files) {
    if (!name.endsWith('.md')) continue;
    const id = name.slice(0, -3);
    const raw = (await readFile(join(DIR, 'cards', name), 'utf8')).replace(/\\r\\n/g, '\\n').trim();
    const m = raw.match(/^#\\s+(.+)\\n+([\\s\\S]*)$/);
    const title = m ? m[1].trim() : (prevById.get(id)?.title || id);
    const body = m ? m[2].trim() : raw;
    if (!body) continue;
    cards.push({ id, title, body, baseRev: prevById.get(id)?.rev || undefined, kind: prevById.get(id)?.kind || 'shared' });
  }
  const res = await fetch(URL + '/api/memory/sync', {
    method: 'POST', headers, body: JSON.stringify({ cards, device: hostname(), vendor: 'cli' }),
  });
  if (!res.ok) throw new Error('Push failed: ' + res.status + ' ' + await res.text());
  const out = await res.json();
  console.log('Pushed:', out.applied?.length || 0, 'applied,', out.unchanged?.length || 0, 'unchanged,', out.conflicts?.length || 0, 'conflicts');
  return out;
}

const cmd = process.argv[2] || 'pull';
if (cmd === 'pull') await pull();
else if (cmd === 'push') await push();
else if (cmd === 'apply-cli') { await pull(); await applyCli(); }
else console.log('Usage: node memory-bridge.mjs [pull|push|apply-cli] (host=' + hostname() + ')');
`;
}
