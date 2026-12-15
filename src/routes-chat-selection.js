import { HttpError } from './http.js';
import { catalogKey, idOfRuntime, machineField } from './runtimes.js';

/** Model selection is shared. Only starting an interactive turn can also choose a fallback. */
export function createChatSelection({ runtimeOf, resolveRuntime, serviceOf, defaultSel, catalog, remoteSvcs, failover }) {
  function selection(body, conv) {
    const own = runtimeOf(conv);
    let rt = own;
    if (typeof body.runtime === 'string' && body.runtime) {
      rt = resolveRuntime(body.runtime);
      if (!rt) throw new HttpError(400, '没有这个 AI 服务或账号');
    }
    if (!rt || !resolveRuntime(idOfRuntime(rt))) throw new HttpError(409, '当前对话绑定的 AI 服务或账号已停用');
    const key = catalogKey(rt);
    const svc = serviceOf(key);
    const usable = svc?.availability.state === 'ready' || (!rt.machine && svc?.availability.state === 'unknown');
    if (svc && !usable) throw new HttpError(409, svc.availability.message || 'AI 服务暂不可用');
    const same = rt.provider === own.provider && (rt.account || null) === (own.account || null) && (rt.machine || null) === (own.machine || null);
    const fallback = defaultSel(key);
    const explicit = typeof body.model === 'string' && body.model;
    let model = explicit || (same && conv.settings?.model) || fallback.model;
    if (!explicit && !catalog.find(model, key)) model = fallback.model;
    const explicitEffort = typeof body.effort === 'string' && body.effort ? body.effort : '';
    let m;
    try {
      m = catalog.validate(model, null, key);
    } catch (err) {
      throw new HttpError(400, err.message);
    }
    // A legacy flat variant ID (e.g. `gemini-4-carbon-high`) resolves to its base model + effort.
    model = m.value;
    let effort = explicitEffort || m.inferredEffort || ((same && conv.settings?.effort) || fallback.effort || '');
    if (effort && !m.efforts.includes(effort)) {
      if (explicitEffort) throw new HttpError(400, `${m.displayName} 不支持这个推理强度`);
      effort = '';
    }
    return { model, effort, provider: rt.provider, account: rt.account, ...machineField(rt) };
  }

  async function ensureRemote(rt) {
    if (rt?.machine) await remoteSvcs.ensure(catalogKey(rt));
  }

  async function chatSelection(body, conv, allowMove) {
    // A cold start may still be loading the non-default models from Claude.
    if (body.model && catalog.probing && !catalog.find(body.model, 'claude')) {
      const wanted = body.runtime ? resolveRuntime(body.runtime) : runtimeOf(conv);
      if (wanted?.provider === 'claude' && !wanted.machine) await catalog.probing.catch(() => {});
    }
    try {
      return { sel: selection(body, conv) };
    } catch (err) {
      if (!allowMove || err.status !== 409 || !failover) throw err;
      const from = body.runtime ? resolveRuntime(body.runtime) : runtimeOf(conv);
      const chosen = from && await failover.beforeChat(from, async (candidate) => {
        await ensureRemote(candidate.rt);
        return selection({ runtime: candidate.id, model: candidate.model, effort: candidate.effort }, conv);
      });
      if (!chosen) throw err;
      return chosen;
    }
  }

  return { selection, chatSelection, ensureRemote };
}
