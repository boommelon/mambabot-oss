// HTTP routes for Unified Devices, Extensions/Skills/MCP Discovery, Doctor Self-Healing,
// Local Usage Analytics Ledger, and Browser Native Control Console.
import { runDoctor } from './doctor.js';
import {
  activateBrowserTab, captureBrowserScreenshot, closeBrowserTab, historyNavBrowserTab,
  listBrowserTabs, navigateBrowserTab, newBrowserTab,
} from './browser-control.js';
import { HttpError, readBody, sendJson } from './http.js';
import { extensionAction } from './routes-extensions.js';

export const ECOSYSTEM_PATH = /^\/api\/(devices|extensions|doctor|usage\/(analytics|project)|browser\/control)(\/|$)/;

export function createEcosystemRoutes({
  cfg, devices, extensions, usageLedger, analyticsEngine = null, projects, runtimeList, notifications, machines, browser, uploads, clis = null,
}) {
  async function api(req, res, url, method) {
    const path = url.pathname;

    if (path === '/api/devices' && method === 'GET') {
      return sendJson(res, 200, await devices.snapshot());
    }
    if (path === '/api/devices/watchers' && method === 'POST') {
      const body = await readBody(req);
      try {
        return sendJson(res, 200, { watcher: await devices.setWatcher(body.host, body) });
      } catch (err) { throw new HttpError(err.status || 400, err.message); }
    }

    if (path === '/api/extensions' || path.startsWith('/api/extensions/')) {
      const body = method === 'GET' ? {} : await readBody(req);
      try {
        return sendJson(res, 200, await extensionAction({ extensions, runtimeList, projects }, path, method, body));
      } catch (err) {
        throw new HttpError(err.status || 500, err.status ? err.message : '扩展检查失败，请稍后再试');
      }
    }

    if (path === '/api/doctor' && method === 'GET') {
      return sendJson(res, 200, await runDoctor({ cfg, runtimeList, notifications, machines, browser, clis }));
    }

    if (path === '/api/usage/analytics' && method === 'GET') {
      const rawDays = url.searchParams.get('days');
      const days = rawDays === 'all' || rawDays === '0' ? 0 : (Number(rawDays) || 30);
      const scope = url.searchParams.get('scope') || 'all';
      const tzOffset = url.searchParams.get('tzOffset');
      const analytics = analyticsEngine
        ? analyticsEngine.summarize({ days, scope, tzOffset })
        : usageLedger.summarize({ days: days || 30, projects, tzOffset });
      return sendJson(res, 200, { analytics });
    }
    if (path === '/api/usage/project' && method === 'GET') {
      if (!analyticsEngine) throw new HttpError(404, '项目明细不可用');
      const id = url.searchParams.get('id') || '_none';
      const rawDays = url.searchParams.get('days');
      const days = rawDays === 'all' || rawDays === '0' ? 0 : (Number(rawDays) || 30);
      const scope = url.searchParams.get('scope') || 'human';
      const tzOffset = url.searchParams.get('tzOffset');
      return sendJson(res, 200, { project: analyticsEngine.projectDetail(id, { days, scope, tzOffset }) });
    }

    if (path.startsWith('/api/browser/control')) {
      if (!browser) throw new HttpError(404, '浏览器功能未启用');
      if (browser.snapshot().state !== 'ready') throw new HttpError(409, '浏览器尚未启动');
      try {
        if (path === '/api/browser/control/tabs' && method === 'GET') {
          const tabs = await listBrowserTabs();
          return sendJson(res, 200, { tabs: tabs.map(({ ws, ...rest }) => rest) });
        }
        if (method !== 'POST') throw new HttpError(405, '不支持的请求方法');
        const body = await readBody(req);
        if (path === '/api/browser/control/navigate') return sendJson(res, 200, await navigateBrowserTab(body.tabId, body.url));
        if (path === '/api/browser/control/nav') return sendJson(res, 200, await historyNavBrowserTab(body.tabId, body.action));
        if (path === '/api/browser/control/activate') return sendJson(res, 200, await activateBrowserTab(body.tabId));
        if (path === '/api/browser/control/new') return sendJson(res, 200, await newBrowserTab(body.url));
        if (path === '/api/browser/control/close') return sendJson(res, 200, await closeBrowserTab(body.tabId));
        if (path === '/api/browser/control/screenshot') return sendJson(res, 200, await captureBrowserScreenshot(body.tabId, uploads));
      } catch (err) {
        if (err instanceof HttpError) throw err;
        throw new HttpError(err.status || 502, err.message);
      }
    }

    throw new HttpError(404, '接口不存在');
  }

  return { api };
}
