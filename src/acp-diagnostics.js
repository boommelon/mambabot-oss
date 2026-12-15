import { ACP_METHODS } from './acp-errors.js';

const registries = new WeakMap();
export function acpDiagnosticsFor(cfg) {
  if (!registries.has(cfg)) registries.set(cfg, new AcpDiagnostics());
  return registries.get(cfg);
}

// No event, ID or command from the wire is stored. This bounded, process-local
// slot belongs to one server and only an actual reply can claim it (never a probe).
export class AcpDiagnostics {
  constructor() { this.cancel(); }

  cancel() {
    clearTimeout(this.timer);
    this.state = 'off';
    this.expiresAt = null;
    this.sample = null;
  }

  expireIn(ms) {
    clearTimeout(this.timer);
    this.expiresAt = new Date(Date.now() + ms).toISOString();
    this.timer = setTimeout(() => {
      if (this.state === 'recording') this.complete();
      else this.cancel();
    }, ms);
    this.timer.unref?.();
  }

  start() {
    this.cancel();
    this.state = 'listening';
    this.expireIn(120000);
  }

  complete() {
    if (this.state !== 'recording') return;
    this.state = 'complete';
    this.expireIn(600000);
  }

  view() {
    return { state: this.state, expiresAt: this.expiresAt, sample: this.sample };
  }

  claim(resuming) {
    if (this.state !== 'listening') return null;
    this.state = 'recording';
    const sample = {
      format: 'mambabot-acp-1', resuming: Boolean(resuming), events: [],
      omitted: ['content', 'session identifiers', 'commands', 'permission details', 'paths', 'auth', 'custom methods'],
    };
    this.sample = sample;
    const current = () => this.sample === sample && this.state === 'recording';
    return {
      finish: () => { if (current()) this.complete(); },
      begin: (method) => {
        if (!current() || !ACP_METHODS.has(method)) return undefined;
        const entry = { id: sample.events.length + 1, method };
        sample.events.push(entry);
        if (sample.events.length >= 32) this.complete();
        return (result, error) => {
          if (!current()) return;
          entry.ok = !error;
          if (error) entry.code = Number.isSafeInteger(error.code) ? error.code : null;
          if (method === 'initialize' && !error) {
            const caps = result?.agentCapabilities;
            sample.capabilities = {
              load: caps?.loadSession === true, resume: Boolean(caps?.sessionCapabilities?.resume),
              fork: Boolean(caps?.sessionCapabilities?.fork), image: caps?.promptCapabilities?.image === true,
              authStatus: Boolean(caps?.auth?.status), httpMcp: caps?.mcpCapabilities?.http === true,
            };
            const version = result?.agentInfo?.version;
            sample.version = typeof version === 'string' && /^\d{1,5}\.\d{1,5}\.\d{1,5}$/.test(version) ? version : null;
          }
          if (method === 'session/prompt') this.complete();
        };
      },
    };
  }
}
