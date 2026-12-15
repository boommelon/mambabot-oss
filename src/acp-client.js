import { closeChildTree, eachLine } from './proc.js';
import { APP_VERSION } from './version.js';
import { AcpError } from './acp-errors.js';
import { launchAcp, sessionOptions } from './acp-transport.js';

const MAX_LINE = 16 * 1024 * 1024;

/** One subprocess, one session. JSON-RPC over ACP stdio. */
export class AcpClient {
  constructor(cfg, {
    cwd = cfg.remoteCwd ? cfg.remoteCwd() : cfg.claudeCwd, geminiDir = cfg.geminiDir, servers = [], bypass = false,
    onUpdate = () => {}, onRequest = null, start = null, child = null, onBytes = () => true, runId,
    adapter = null, remoteSpawn = null, diagnostics = null,
  } = {}) {
    Object.assign(this, { cwd, servers, onUpdate, onRequest, adapter, diagnostics });
    this.pending = new Map();
    this.serial = 0;
    this.promptId = null;
    this.promptEnd = null;
    this.child = child || launchAcp(cfg, { cwd, dir: geminiDir || cfg.geminiDir, bypass, start, runId, adapter, remoteSpawn });
    this.child.stdin.on('error', () => this.fail());
    this.child.stderr.resume();
    this.child.on('error', () => this.fail());
    this.child.on('close', () => { this.exited = true; this.fail(); });
    eachLine(this.child.stdout, (line, bytes) => { if (onBytes(bytes)) this.onLine(line); }, {
      max: MAX_LINE,
      onTooLong: () => { this.fail('invalid'); this.close(); },
    });
  }

  onLine(line) {
    let m;
    try { m = JSON.parse(line); } catch { return; }
    if (!m || typeof m !== 'object' || this.failure) return;
    if (m.method) {
      const wrongSession = m.params?.sessionId && this.sessionId && m.params.sessionId !== this.sessionId;
      if (m.method === 'auth/status_update' && this.info?.agentCapabilities?.auth?.status) {
        this.authState = m.params?.state;
        return;
      }
      // History is already in the conversation store. Never route replay into
      // a live message or grant new permission while reconstituting a session.
      if (this.replaying || wrongSession) {
        if (m.id !== undefined) this.answer(m.id, null);
        return;
      }
      if (m.id !== undefined) {
        Promise.resolve().then(() => this.onRequest?.(m.method, m.params, m.id)).then(
          (result) => this.answer(m.id, result),
          () => this.write({ jsonrpc: '2.0', id: m.id, error: { code: -32601, message: 'Unsupported client request' } }),
        );
      } else if (m.method === 'session/update') this.onUpdate(m.params?.update || {});
      return;
    }
    const p = this.pending.get(m.id);
    if (!p) return;
    this.pending.delete(m.id);
    clearTimeout(p.timer);
    const error = m.error ? AcpError.fromWire(p.method, m.error, !this.adapter) : null;
    p.record?.(m.result, error);
    if (m.id === this.promptId) {
      this.promptId = null;
      this.promptEnd = error ? { error: error.toJSON() } : { result: m.result };
    }
    if (error) p.reject(error);
    else p.resolve(m.result);
  }

  write(m) { if (this.child.stdin.writable) this.child.stdin.write(`${JSON.stringify(m)}\n`); }
  answer(id, result) { this.write({ jsonrpc: '2.0', id, result: result ?? { outcome: { outcome: 'cancelled' } } }); }
  request(method, params, timeout = 60000) {
    if (this.failure) return Promise.reject(this.failure);
    return new Promise((resolve, reject) => {
      const id = ++this.serial;
      const record = this.trace?.begin(method);
      const timer = timeout ? setTimeout(() => {
        if (!this.pending.delete(id)) return;
        const error = new AcpError(method, { kind: 'timeout' });
        record?.(null, error);
        reject(error);
      }, timeout) : null;
      this.pending.set(id, { method, resolve, reject, timer, record });
      if (method === 'session/prompt') { this.promptId = id; this.promptEnd = null; }
      this.write({ jsonrpc: '2.0', id, method, params });
    });
  }
  notify(method, params) { this.write({ jsonrpc: '2.0', method, params }); }

  prompt(sessionId, prompt) {
    if (this.promptId != null) return Promise.reject(new AcpError('session/prompt', { kind: 'invalid' }));
    return this.request('session/prompt', { sessionId, prompt }, 0);
  }

  state() { return { serial: this.serial, promptId: this.promptId, promptEnd: this.promptEnd }; }
  rejoin({ serial, promptId, promptEnd }) {
    Object.assign(this, { serial, promptId, promptEnd });
    if (promptEnd) return promptEnd.error
      ? Promise.reject(new AcpError('session/prompt', promptEnd.error)) : Promise.resolve(promptEnd.result);
    return new Promise((resolve, reject) => this.pending.set(promptId, { method: 'session/prompt', resolve, reject, timer: null }));
  }

  fail(kind = 'disconnected') {
    this.failure ||= new AcpError('request', { kind });
    for (const p of this.pending.values()) {
      clearTimeout(p.timer);
      const error = new AcpError(p.method, { kind });
      p.record?.(null, error);
      p.reject(error);
    }
    this.pending.clear();
    this.trace?.finish();
  }
  close() {
    if (this.closed) return;
    this.closed = true;
    this.trace?.finish();
    closeChildTree(this.child, { graceMs: 2500 });
  }

  async initialize() {
    this.info = await this.request('initialize', {
      protocolVersion: 1, clientCapabilities: {}, clientInfo: { name: 'mambabot', version: APP_VERSION },
    });
    if (this.info?.protocolVersion != null && this.info.protocolVersion !== 1) throw new AcpError('initialize', { kind: 'invalid' });
    return this.info;
  }

  async authStatus() {
    if (!this.info?.agentCapabilities?.auth?.status) return 'unknown';
    const status = await this.request('auth/status', {});
    this.authState = status?.state;
    return this.authState;
  }

  // Explicit only. Terminal methods are handled by the user on the trusted
  // host; never turn agent-provided arguments or environment into a command.
  async authenticate(methodId) {
    const method = this.info?.authMethods?.find((m) => m.id === methodId);
    if (!method || (method.type ?? 'agent') !== 'agent') throw new AcpError('authenticate', { kind: 'unsupported' });
    await this.request('authenticate', { methodId }, 120000);
    return this.authStatus();
  }

  async open({ resumeSessionId = null, forkSessionId = null, systemAppend = '' } = {}) {
    this.trace = this.diagnostics?.claim(Boolean(resumeSessionId));
    if (!this.info) await AcpClient.prototype.initialize.call(this);
    const caps = this.info?.agentCapabilities || {};
    if (this.adapter && await this.authStatus() === 'unauthenticated') throw new AcpError('auth/status', { code: -32000 });
    const base = sessionOptions({ cwd: this.cwd, servers: this.servers, adapter: this.adapter, caps, systemAppend });
    this.systemAppended = Boolean(base._meta);
    this.resumed = this.forked = this.resumeFallback = false;
    const methods = [];
    if (resumeSessionId) {
      if (caps.sessionCapabilities?.resume) methods.push('session/resume');
      if (caps.loadSession === true) methods.push('session/load');
    } else if (forkSessionId && caps.sessionCapabilities?.fork) methods.push('session/fork');
    const prior = resumeSessionId || forkSessionId;
    for (const method of methods) {
      this.replaying = true;
      try {
        const result = await this.request(method, { ...base, sessionId: prior });
        const fork = method === 'session/fork';
        if (fork ? !result?.sessionId : result?.sessionId && result.sessionId !== prior) {
          throw new AcpError(method, { kind: 'invalid' });
        }
        this.sessionId = fork ? result.sessionId : prior;
        this.session = { ...result, sessionId: this.sessionId };
        this.resumed = !fork;
        this.forked = fork;
        return this.session;
      } catch (err) {
        if (this.exited || this.failure) throw err;
        if (err.kind === 'expired' || err.code === -32002) break;
        if (err.code !== -32601) throw err;
      } finally { this.replaying = false; }
    }
    this.resumeFallback = Boolean(resumeSessionId);
    this.session = await this.request('session/new', base);
    this.sessionId = this.session?.sessionId;
    if (typeof this.sessionId !== 'string' || !this.sessionId) throw new AcpError('session/new', { kind: 'invalid' });
    return this.session;
  }
}
