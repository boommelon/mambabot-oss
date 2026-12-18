// HTTP API routes for AI handoff document template config and recent workspace handoff listing (OSS #29).
import { HttpError, readBody, sendJson } from './http.js';
import { DEFAULT_ROOT, FileError } from './projects.js';
import { HandoffDocError, HandoffDocStore, defaultHandoffConfig } from './handoff-doc.js';

export const HANDOFF_DOC_PATH = /^\/api\/handoff-doc(?:\/(config|reset|list))?$/;

export async function createHandoffDocRoutes({ cfg, projects }) {
  const store = new HandoffDocStore(cfg.dataDir);
  await store.load();

  async function api(req, res, url, method) {
    const path = url.pathname;
    const wrap = async (fn) => {
      try {
        return await fn();
      } catch (err) {
        if (err instanceof HandoffDocError || err instanceof FileError) throw new HttpError(err.status, err.message);
        throw err;
      }
    };
    if (path === '/api/handoff-doc/config') {
      if (method === 'GET') return sendJson(res, 200, { config: store.get(), defaults: defaultHandoffConfig() });
      if (method === 'PUT') {
        const body = await readBody(req);
        return wrap(async () => sendJson(res, 200, { config: await store.update(body) }));
      }
      throw new HttpError(405, '不支持的请求方法');
    }
    if (path === '/api/handoff-doc/reset') {
      if (method !== 'POST') throw new HttpError(405, '不支持的请求方法');
      return wrap(async () => sendJson(res, 200, { config: await store.reset() }));
    }
    if (path === '/api/handoff-doc/list') {
      if (method !== 'GET') throw new HttpError(405, '不支持的请求方法');
      const projectKey = url.searchParams.get('project') || DEFAULT_ROOT;
      return wrap(async () => sendJson(res, 200, await store.listDocs({ projects, projectKey })));
    }
    throw new HttpError(404, '接口不存在');
  }

  return { store, api };
}
