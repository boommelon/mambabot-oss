import { spawn } from 'node:child_process';
import { join, resolve } from 'node:path';
import { buildGeminiEnv, detectGeminiFlavor } from './gemini-protocol.js';
import { managedSpawnOptions, sanitizeChildEnv } from './proc.js';

function geminiCommand(cfg, dir, bypass) {
  const bin = cfg.geminiBin;
  if (cfg.geminiSpawn) return {
    bin, args: ['acp', '--disable-telemetry', '--process-per-session', ...(bypass ? ['--dangerously-skip-permissions'] : [])],
  };
  const flavor = detectGeminiFlavor(cfg);
  const gcliHome = flavor === 'gemini-cli' && dir ? join(resolve(dir), '.gcli-home') : '';
  const env = buildGeminiEnv(cfg, gcliHome ? { HOME: gcliHome, USERPROFILE: gcliHome, GEMINI_CLI_HOME: resolve(dir) } : {});
  const args = flavor === 'gemini-cli'
    ? [...(cfg.geminiPrefixArgs || []), ...(cfg.geminiAcpArgs || ['--experimental-acp']), ...(bypass ? ['--yolo'] : [])]
    : [...(cfg.geminiPrefixArgs || []), 'acp', '--gemini-dir', dir, '--disable-telemetry', '--process-per-session', ...(bypass ? ['--dangerously-skip-permissions'] : [])];
  return { bin, args, env };
}

export function launchAcp(cfg, { cwd, dir, bypass, start, runId, adapter, remoteSpawn }) {
  const { bin, args, env } = adapter
    ? { ...adapter, env: sanitizeChildEnv(process.env, { NO_COLOR: '1' }) }
    : geminiCommand(cfg, dir, bypass);
  const remote = adapter ? remoteSpawn : cfg.geminiSpawn;
  const stdio = ['pipe', 'pipe', 'pipe'];
  if (remote) return remote(bin, args, { remoteCwd: cwd, stdio, runId, autoAck: false });
  return start ? start(bin, args, { cwd, env }) : spawn(bin, args, managedSpawnOptions({ cwd, env, stdio, windowsHide: true }));
}

export function sessionOptions({ caps, adapter, systemAppend, cwd, servers }) {
  const mcpServers = typeof servers === 'function' ? servers() : servers || [];
  if (adapter) {
    const supported = mcpServers.filter((s) => s.type === 'http' ? caps.mcpCapabilities?.http === true
      : s.type === 'sse' ? caps.mcpCapabilities?.sse === true : Boolean(s.command));
    return { cwd, mcpServers: supported };
  }
  const append = caps._meta?.antigravity?.systemPrompt?.append && systemAppend;
  return { cwd, mcpServers, ...(append ? { _meta: { antigravity: { systemPrompt: { append } } } } : {}) };
}
