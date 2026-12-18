import { AcpClient } from './acp-client.js';
import { AcpError } from './acp-errors.js';
import { acpAdapter } from './acp-adapters.js';
import { discoverAcpServiceTiers, normalizeVendorCommands } from './vendor-caps.js';

function options(xs) {
  return Array.isArray(xs) ? xs.flatMap((x) => Array.isArray(x?.options) ? x.options : [x]) : [];
}

// Prefer stable ACP config options; fall back to the legacy models extension.
export function acpModels(session) {
  const config = (Array.isArray(session?.configOptions) ? session.configOptions : []).find((c) => c?.category === 'model' && c.type === 'select');
  const source = config ? options(config.options) : options(session?.models?.availableModels);
  const tierSpec = discoverAcpServiceTiers(session);
  const models = [];
  for (const m of source) {
    const value = config ? m?.value : m?.modelId;
    if (typeof value !== 'string' || !value || models.some((x) => x.value === value)) continue;
    models.push({
      value, displayName: typeof m.name === 'string' ? m.name : value, efforts: [], resolvedModel: value,
      ...(tierSpec.serviceTiers.length ? { serviceTiers: tierSpec.serviceTiers, serviceTierConfigId: tierSpec.configId } : {}),
      ...(tierSpec.defaultServiceTier ? { defaultServiceTier: tierSpec.defaultServiceTier } : {}),
    });
  }
  const current = config?.currentValue ?? session?.models?.currentModelId;
  if (!models.length) models.push({ value: 'default', displayName: 'CLI 默认模型', efforts: [] });
  return { config, models, defaultModel: models.find((m) => m.value === current)?.value || models[0].value };
}

export async function selectAcpModel(client, session, requested) {
  const { config, models, defaultModel } = acpModels(session);
  const model = requested || defaultModel;
  if (!models.some((m) => m.value === model)) throw new Error('CLI 的模型列表已变化，请刷新后重新选择');
  if (config && config.currentValue !== model) {
    await client.request('session/set_config_option', { sessionId: session.sessionId, configId: config.id, value: model });
  } else if (!config && session.models?.availableModels?.length && session.models.currentModelId !== model) {
    await client.request('session/set_model', { sessionId: session.sessionId, modelId: model });
  }
  return model;
}

export class AcpService {
  constructor(cfg, id, hosts = null, host = null) {
    this.cfg = cfg;
    this.adapter = acpAdapter(id);
    this.host = host;
    this.hosts = hosts;
    this.models = [];
    this.commandsList = [];
    this.supportsSteer = false;
    this.defaultModel = 'default';
    this.availability = { state: 'unknown', message: '等待 CLI 检查', checkedAt: null };
  }

  commands() { return this.commandsList || []; }
  noteCommands(list) {
    const norm = normalizeVendorCommands(list, { source: this.adapter?.id || 'acp', defaultKind: 'command', defaultPrefix: '/' });
    if (norm.length) this.commandsList = norm;
  }

  async get({ force = false } = {}) {
    if (force) await this.check();
    return { account: null, usage: null, version: this.version, fetchedAt: this.fetchedAt };
  }

  noteFailure(err) {
    const where = this.host ? this.hosts.get(this.host)?.name || this.host : '服务器';
    const auth = err.kind === 'auth';
    const action = auth ? '请在这台电脑的官方 CLI 登录，再检查连接。原任务不会自动发送。'
      : err instanceof AcpError ? err.message : '请检查是否已安装 CLI 且支持 ACP v1。';
    this.availability = {
      state: auth ? 'authentication_required' : 'error', message: `「${where}」上的 ${this.adapter.name}：${action}`,
      checkedAt: new Date().toISOString(), auth: this.auth,
    };
    return this.availability;
  }

  check() {
    if (this.checking) return this.checking;
    this.checking = this.probe().catch((err) => this.noteFailure(err)).finally(() => { this.checking = null; });
    return this.checking;
  }

  async refresh() { return this.check(); }

  async probe() {
    const client = new AcpClient(this.cfg, {
      cwd: this.host ? this.hosts.homeOf(this.host) : this.cfg.claudeCwd,
      adapter: this.adapter, remoteSpawn: this.host ? this.hosts.spawner(this.host, this.adapter.id) : null,
      start: this.cfg.acpSpawn,
    });
    try {
      const info = await client.initialize();
      const version = info?.agentInfo?.version;
      this.version = typeof version === 'string' ? version.match(/^\d+\.\d+\.\d+/)?.[0] || null : null;
      this.supportsSteer = info?.agentCapabilities?.promptCapabilities?.steer === true;
      const methods = Array.isArray(info?.authMethods) ? info.authMethods : [];
      this.auth = {
        protocol: methods.some((x) => x?.id && (x.type ?? 'agent') === 'agent'),
        terminal: methods.some((x) => x?.type === 'terminal'), status: Boolean(info?.agentCapabilities?.auth?.status),
      };
      const session = await client.open();
      const { models, defaultModel } = acpModels(session);
      Object.assign(this, { models, defaultModel, fetchedAt: new Date().toISOString() });
      this.availability = {
        state: 'ready', message: 'ACP 会话连接正常', checkedAt: this.fetchedAt, auth: this.auth,
      };
      const cmds = await client.waitForCommands(400);
      if (cmds) this.noteCommands(cmds);
      return this.availability;
    } finally { client.close(); }
  }
}
