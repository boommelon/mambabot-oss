// HTTP surface for the Antigravity accounts on this host (gemini-accounts.js): the list the
// settings and the picker show, and the in-app sign-in that adds one.
//   GET  /api/gemini-accounts         accounts (re-scanned from disk) + sign-in state
//   POST /api/gemini-accounts/login   { action: 'start' | 'code' | 'cancel', code? }
import { HttpError, readBody, sendJson } from './http.js';

export function createGeminiAccountRoutes({ cfg, rt }) {
  async function list(res) {
    await rt.rescanGeminiProfiles().catch(() => {});
    const active = rt.activeGeminiAccount();
    return sendJson(res, 200, {
      accounts: rt.visibleGeminiAccounts().map((a) => {
        const svc = rt.geminiService(a.id);
        // The primary profile's id is null: '' selects it in /api/prefs.
        return { id: a.id ?? '', name: rt.geminiLabel(a), primary: Boolean(a.primary), active: a === active,
          email: svc?.email || null, plan: svc?.plan || null, availability: svc?.availability, canRenew: Boolean(svc?.detectedEmail) };
      }),
      login: rt.geminiLogin.view(),
    });
  }

  async function login(req, res) {
    if (!cfg.geminiBin) throw new HttpError(400, '尚未配置 Antigravity');
    const body = await readBody(req);
    const flow = rt.geminiLogin;
    try {
      if (body?.action === 'start') return sendJson(res, 200, { login: await flow.start() });
      if (body?.action === 'renew') {
        const target = typeof body.account === 'string' && rt.geminiAccountById(body.account);
        const service = target && rt.geminiService(target.id);
        if (!service?.detectedEmail) throw new Error('找不到原账号身份，无法重新授权');
        return sendJson(res, 200, { login: await flow.start({ service, dir: target.dir, email: service.detectedEmail }) });
      }
      if (body?.action === 'code') return sendJson(res, 200, { login: flow.submitCode(body.code) });
      if (body?.action === 'cancel') return sendJson(res, 200, { login: await flow.cancel() });
    } catch (err) {
      throw new HttpError(400, err.message);
    }
    throw new HttpError(400, '请选择开始登录、提交授权码或取消');
  }

  /** True when the request was one of these routes. */
  return async function handle(req, res, path, method) {
    if (path === '/api/gemini-accounts' && method === 'GET') { await list(res); return true; }
    if (path === '/api/gemini-accounts/login' && method === 'POST') { await login(req, res); return true; }
    return false;
  };
}
