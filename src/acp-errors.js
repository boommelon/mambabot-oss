// ACP error responses are untrusted. Never persist message/data from the wire.
const LABEL = {
  auth: '请在运行 CLI 的电脑上完成官方登录，再检查连接',
  expired: '会话已失效，请新建会话',
  unsupported: '当前 CLI 不支持此操作，请检查版本',
  denied: '访问被拒绝，请核对权限',
  cancelled: '请求已取消',
  timeout: '请求超时，请检查连接',
  disconnected: '连接已中断，请检查 CLI 和电脑状态',
  invalid: '协议数据无效，请检查 CLI 版本',
  unknown: '请求失败，请检查 CLI 状态',
};
const KIND = new Map([[-32000, 'auth'], [-32002, 'expired'], [-32601, 'unsupported'], [-32800, 'cancelled']]);
const REASON = new Map([['auth_required', 'auth'], ['permission_denied', 'denied'], ['session_not_found', 'expired']]);
export const ACP_METHODS = new Set([
  'initialize', 'authenticate', 'auth/status', 'session/new', 'session/prompt', 'session/load',
  'session/resume', 'session/fork', 'session/set_model', 'session/set_mode', 'session/set_config_option', 'session/cancel',
]);

export class AcpError extends Error {
  constructor(method, { code, reason, kind } = {}) {
    const number = Number.isSafeInteger(code) && Math.abs(code) <= 2147483647 ? code : null;
    const cause = KIND.get(number) || (Object.hasOwn(LABEL, kind) ? kind : REASON.get(reason) || 'unknown');
    const action = ACP_METHODS.has(method) ? method : 'request';
    super(`ACP ${action}${number === null ? '' : ' (' + number + ')'}：${LABEL[cause]}`);
    Object.assign(this, { method: action, code: number, kind: cause });
  }

  static fromWire(method, error, legacy = false) {
    // Antigravity historically used -32004 for a missing session.
    const expired = legacy && error.code === -32004 && ['session/resume', 'session/fork'].includes(method);
    return new AcpError(method, { code: error.code, reason: error.data?.reason, kind: expired ? 'expired' : undefined });
  }

  toJSON() { return { method: this.method, code: this.code, kind: this.kind }; }
}
