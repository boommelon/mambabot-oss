// Run with PLAYWRIGHT_PATH set to playwright or playwright-core. Only a temporary app is used.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { mkdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { login, makeDirs, request, startApp } from '../test/helpers.js';

process.env.TZ = 'Asia/Shanghai';
const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH || 'playwright');
const out = process.env.E2E_OUT || join(tmpdir(), 'mambabot-scope-e2e');
await mkdir(out, { recursive: true });
const browser = await chromium.launch({ executablePath: process.env.CHROME_BIN || undefined });

async function exercise(mobile, timezoneId) {
  const dirs = await makeDirs();
  const ctx = await startApp(dirs, { localPlanner: true, durableRuns: false });
  ctx.app.scheduler.stop();
  const cookie = await login(ctx.port, ctx.password);
  const api = async (path, body) => {
    const r = await request(ctx.port, body ? 'POST' : 'GET', '/api/' + path, { cookie, body });
    assert.ok(r.status < 300, path + ': ' + r.status);
    return r.json;
  };
  const name = (mobile ? 'touch' : 'desktop') + (timezoneId === process.env.TZ ? '-local' : '-away');
  const viewport = mobile ? { width: 390, height: 844 } : { width: 1440, height: 900 };
  const page = await browser.newPage({ viewport, timezoneId, hasTouch: mobile, isMobile: mobile });
  page.setDefaultTimeout(6000);
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('response', (r) => { if (r.status() >= 400 && !r.url().endsWith('/api/me')) errors.push(r.status() + ' ' + new URL(r.url()).pathname); });
  const click = (loc) => mobile ? loc.tap() : loc.click();
  const hit = (selector, hasText) => click(page.locator(selector, { hasText }).first());
  const openSidebar = async () => { if (mobile && !await page.locator('body.drawer-open').count()) await hit('#menu'); };
  const shot = async (tag) => {
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: join(out, name + '-' + tag + '.png'), animations: 'disabled' });
    const bad = await page.evaluate(() => {
      const dlg = [...document.querySelectorAll('dialog[open]')].at(-1);
      const elements = [document.documentElement, dlg, ...dlg.querySelectorAll('.sheet-body,.dd-detail,.task-form,.dl-sched-sec,.sched-preview,.field,select,.dd-detail-meta,.tasks-bar')];
      return elements.filter((x) => x.clientWidth && (x.scrollWidth > x.clientWidth + 2 || x.getBoundingClientRect().right > innerWidth + 2 || x.getBoundingClientRect().left < -2)).map((x) => x.id || x.className || x.tagName);
    });
    assert.deepEqual(bad, [], name + '-' + tag + ': ' + bad);
  };
  const checkZone = async (selector) => {
    await page.locator(selector).first().waitFor();
    const str = await page.locator(selector).first().innerText();
    assert.equal(str.includes('北京时间'), timezoneId !== process.env.TZ, name + ': ' + str);
  };
  try {
    const { project } = await api('projects', { name: '内容创作' });
    const { project: other } = await api('projects', { name: '行业研报' });
    await api('tasks', { name: '全局日报', prompt: '生成日报', cron: '15 8 * * *' });
    await api('todos', { text: '整理素材', note: '按天汇总', projectId: project.id });
    await page.goto(ctx.origin);
    await page.fill('#password', ctx.password);
    await hit('#login-submit');
    await page.waitForSelector('#app-view:not([hidden])');
    assert.equal(await page.evaluate(() => matchMedia('(pointer:coarse) and (hover:none)').matches), mobile);
    await openSidebar();
    if (!mobile) await page.locator('.proj-item').first().hover();
    await hit('.proj-more');
    await click(page.getByText('工作空间定时任务', { exact: true }));
    await page.waitForSelector('#task-scope');
    assert.equal(await page.inputValue('#task-scope'), project.id);
    assert.equal(await page.locator('#tasks-body .dd-row').count(), 0);
    await hit('.tasks-bar button');
    assert.equal(await page.inputValue('#task-project'), project.id);
    await page.fill('#task-name', '行业动态摘要');
    await page.fill('#task-prompt', '汇总本项目进度');
    await page.waitForSelector('.sched-preview:not(:empty)');
    await checkZone('.sched-preview');
    await shot('create');
    await page.locator('#task-project').scrollIntoViewIfNeeded();
    await page.selectOption('#task-project', '+');
    await hit('#project-cancel');
    assert.equal(await page.inputValue('#task-project'), project.id);
    await page.selectOption('#task-project', '+');
    await page.fill('#project-name', '产品开发');
    await hit('#project-form [type=submit]');
    await page.locator('#project-dialog').waitFor({ state: 'hidden' });
    assert.equal(await page.locator('#task-project option:checked').innerText(), '工作空间 · 产品开发');
    assert.equal(await page.inputValue('#task-prompt'), '汇总本项目进度');
    assert.equal(await page.inputValue('#task-time'), '09:00');
    await page.locator('#task-project').evaluate((x) => x.scrollIntoView({ block: 'center' }));
    await shot('scope');
    await hit('#tasks-body [type=submit]');
    await hit('#tasks-dialog .dd-row-main', '行业动态摘要');
    await page.locator('#tasks-dialog .kv', { hasText: '产品开发' }).waitFor();
    await checkZone('#tasks-dialog .dd-detail-meta');
    await shot('detail');
    await hit('#tasks-dialog button', '编辑');
    await page.selectOption('#task-project', other.id);
    await hit('#tasks-body [type=submit]');
    await page.locator('#tasks-dialog .kv', { hasText: '行业研报' }).waitFor();
    await hit('#tasks-back');
    assert.equal(await page.inputValue('#task-scope'), other.id);
    await page.selectOption('#task-scope', '');
    assert.equal(await page.locator('#tasks-body .dd-row-main').count(), 1);
    await page.selectOption('#task-scope', '*');
    assert.equal(await page.locator('#tasks-body .dd-row-main').count(), 2);
    if (timezoneId === process.env.TZ) {
      await api('tasks', { name: '整理本周拍摄素材', prompt: '按日期整理素材', cron: '30 19 * * 5', projectId: project.id });
      await api('tasks', { name: '每月整理归档', prompt: '整理归档', cron: '0 9 1 * *', enabled: false });
      await page.locator('#tasks-body .dd-row-main', { hasText: '每月整理归档' }).waitFor();
      await page.locator('#task-scope').blur();
      await page.locator('#toast').waitFor({ state: 'hidden' });
    }
    await shot('all');
    await hit('#tasks-dialog [data-close]');
    const centerTab = async (label) => {
      await openSidebar();
      await hit('#open-center');
      await hit(mobile ? '#uc-dir .dd-row-main' : '#uc-nav .uc-nav-item', label);
    };
    await centerTab('待办清单');
    await hit('#uc-todos .td-row-btn', '整理素材');
    await hit('#uc-detail .dd-row-main', '转为定时任务');
    assert.equal(await page.inputValue('#task-project'), project.id);
    assert.equal(await page.inputValue('#task-prompt'), '整理素材\n按天汇总');
    await hit('[data-mode=once]');
    await page.fill('#task-runat', '2031-01-02T09:30');
    await checkZone('.sched-preview');
    await hit('#tasks-body [type=submit]');
    await page.locator('#tasks-body .dd-row-main', { hasText: '整理素材' }).waitFor();
    const { tasks } = await api('tasks');
    assert.equal(tasks.find((t) => t.name === '整理素材').runAt, '2031-01-02T01:30:00.000Z');
    await hit('#tasks-dialog [data-close]');
    const now = new Date();
    await api('tasks', { name: '今日提醒', prompt: '任务', projectId: project.id, scheduleKind: 'once', runAt: new Date(now.setHours(23, 59, 59, 999)).toISOString() });
    await centerTab('每日任务');
    await checkZone('.dl-sched-sec button');
    await shot('daily');
    await hit('.dl-sched-sec button', '今日提醒');
    await page.locator('#tasks-dialog .dd-detail-title', { hasText: '今日提醒' }).waitFor();
    await hit('#tasks-dialog [data-close]');
    if (timezoneId !== process.env.TZ) {
      const settings = async (title) => {
        await openSidebar();
        await hit('#account-btn');
        await hit(mobile ? '#settings-body .set-dir-row' : '#settings-nav .set-nav-item', title);
      };
      await settings('登录与版本');
      await hit('#settings-body .dd-row-main', '环境健康体检');
      await hit('#settings-body button', '开始一次采集');
      await page.getByText('取消采集', { exact: true }).waitFor();
      await shot('diagnostics');
      await hit('#settings-body button', '取消采集');
      await page.getByText('开始一次采集', { exact: true }).waitFor();
      assert.equal((await api('acp/diagnostics')).state, 'off');
      await hit('#settings-dialog [data-close]');

      // UI fixtures only: never install a CLI or change a real account.
      const recovery = { id: 'codex', name: 'Codex', version: '1.0.1', previous: '1.0.0', pausedVersion: null };
      let switched = false;
      await page.route('**/api/cli/recovery', (route) => {
        if (route.request().method() === 'POST') {
          const input = route.request().postDataJSON();
          assert.equal(input.confirm, true);
          switched = input.action === 'rollback';
        }
        const paused = { ...recovery, version: '1.0.0', previous: null, pausedVersion: '1.0.1' };
        return route.fulfill({ json: { items: [switched ? paused : recovery] } });
      });
      await page.route('**/api/cli/install', (route) => route.fulfill({ json: { items: [
        { id: 'gemini@pc', host: 'pc', hostName: '示例电脑', name: 'Antigravity', how: '官方安装脚本', state: 'missing' },
      ] } }));
      await settings('AI 服务与记忆');
      const area = page.locator('.cli-inst', { hasText: 'Antigravity' });
      await area.scrollIntoViewIfNeeded();
      assert.equal(await area.getByRole('button', { name: '安装' }).isVisible(), true);
      await shot('cli');
      await hit('#settings-body button', '回退并暂停');
      await shot('confirm');
      await hit('#confirm-dialog button:not(#confirm-ok)');
      assert.equal(switched, false);
      await hit('#settings-body button', '回退并暂停');
      await hit('#confirm-ok');
      await hit('#settings-body button', '取消暂停');
      assert.equal(switched, true);
      await hit('#confirm-ok');
      await page.getByText('回退并暂停此版本', { exact: true }).waitFor();
      assert.equal(switched, false);
    }
    assert.deepEqual(errors, []);
    console.log(name, 'passed');
  } catch (err) {
    await page.screenshot({ path: join(out, name + '-error.png') });
    console.error(name, errors);
    throw err;
  } finally {
    await page.close();
    await ctx.app.close();
    await dirs.cleanup();
  }
}

try {
  for (const mobile of [true, false]) {
    for (const zone of ['America/Los_Angeles', 'Asia/Shanghai']) await exercise(mobile, zone);
  }
} finally {
  await browser.close();
}
