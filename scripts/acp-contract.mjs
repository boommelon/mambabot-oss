// node scripts/acp-contract.mjs [diagnostic.json]
import { run } from 'node:test';
import { readFile, stat } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { ACP_ADAPTERS } from '../src/acp-adapters.js';
import { replayAcp } from '../src/acp-replay.js';

if (process.argv[2]) {
  const path = process.argv[2];
  const meta = await stat(path);
  if (!meta.isFile() || meta.size > 65536) throw new Error('Not a bounded diagnostic sample');
  let parsed = null;
  try { parsed = JSON.parse(await readFile(path, 'utf8')); } catch { /* never echo input */ }
  const result = await replayAcp(parsed);
  console.log(JSON.stringify(result, null, 2));
  if (result.regression || result.state !== 'replayed') process.exitCode = 1;
} else {
  const files = ['acp-contract', 'acp-runtime'].map((f) => fileURLToPath(new URL('../test/' + f + '.test.js', import.meta.url)));
  const results = {};
  for await (const { type, data } of run({ files, concurrency: 1 })) {
    if (type === 'test:pass') results[data.name] = 'simulated';
    if (type === 'test:fail') {
      results[data.name] = 'regression';
      process.exitCode = 1;
    }
  }
  if (!Object.keys(results).length) process.exitCode = 1;
  const matrix = ACP_ADAPTERS.map((adapter) => ({
    provider: adapter.id, version: null, os: process.platform, native: 'unverified',
    automaticUpdate: 'unsupported', certifiedVersions: adapter.verifiedVersions,
  }));
  console.log(JSON.stringify({ example: { version: '1.2.3', os: process.platform, results }, matrix }, null, 2));
}
