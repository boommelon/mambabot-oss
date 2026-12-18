// Comprehensive unit & integration tests for MambaBot v0.28.0:
// - Private #37: Xvfb display conflict fallback, hidepid=2/sticky-bit safety, restart display adoption
// - Private #41: Percent-encoded paths, literal %20 priority, zero double-decode/traversal, CommonMark 4 forms
// - Private #42: assistant-tasks MCP list_projects / create_project / update_project, unified guards, concurrency, SSE
// - OSS #30: Per-project recent-chat collapse logic, exemptions (active/running/pinned/selected), uiConfig limit
// - OSS #29: Handoff doc config/template validation, workspace doc listing, rollout migration, prompt builder
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { EventEmitter } from 'node:events';
import { mkdir, realpath, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { login, makeDirs, readEvents, request, startApp } from './helpers.js';
import { PNG } from './zipfix.js';
import { detectSavedDisplay, parseDisplayNumber, reclaimDisplay, startXvfbDisplay } from '../src/browser-display.js';
import { loadConfig } from '../src/config.js';
import { imageRefs, looksLikeFileRef, parseInline } from '../public/markdown.js';
import { isSafeTaskTool } from '../src/task-tool-policy.js';
import { createUiAdapter } from '../src/ui-config.js';
import { WIDGET_IDS } from '../src/ui-layout-schema.js';
import { selectVisibleProjectChats } from '../public/sidebar-collapse.js';
import { buildHandoffPrompt, buildResumePrompt, slugifyHandoffTopic } from '../public/handoff-format.js';
import { normalizeHandoffDir } from '../src/handoff-doc.js';
import { listBackupEntries } from '../src/backup.js';

const enc = encodeURIComponent;

/* ---------------- #37: BrowserOS Xvfb display fallback & safety ---------------- */

test('#37: parseDisplayNumber and loadConfig track explicit vs default display cleanly', () => {
  assert.equal(parseDisplayNumber(':99'), 99);
  assert.equal(parseDisplayNumber('105'), 105);
  assert.equal(parseDisplayNumber('invalid', 99), 99);
  assert.equal(parseDisplayNumber(-1, 99), 99);

  const prev = process.env.AW_BROWSER_DISPLAY;
  try {
    delete process.env.AW_BROWSER_DISPLAY;
    const def = loadConfig();
    assert.equal(def.browserDisplay, 99);
    assert.equal(def.browserDisplayExplicit, false);

    const ov = loadConfig({ browserDisplay: ':120' });
    assert.equal(ov.browserDisplay, 120);
    assert.equal(ov.browserDisplayExplicit, true);
  } finally {
    if (prev !== undefined) process.env.AW_BROWSER_DISPLAY = prev;
  }
});

test('#37: reclaimDisplay respects hidepid=2 (live PID + ENOENT cmdline) and /tmp sticky-bit EPERM', async () => {
  const quiet = { info() {}, warn() {}, error() {} };
  const removed = [];

  // Case 1: Live process owned by another user under hidepid=2 -> kill(pid, 0) throws EPERM,
  // /proc/<pid>/cmdline throws ENOENT. MUST return false and NOT delete the lock!
  const hidepidOk = await reclaimDisplay(99, {
    xauth: '/app/Xauthority',
    log: quiet,
    killFn: () => { throw Object.assign(new Error('EPERM'), { code: 'EPERM' }); },
    fsOps: {
      existsSync: () => true,
      readFile: async (p) => (p.endsWith('-lock') ? ' 12345\n' : Promise.reject(Object.assign(new Error('ENOENT'), { code: 'ENOENT' }))),
      rm: async (p) => { removed.push(p); },
    },
  });
  assert.equal(hidepidOk, false, 'live foreign process under hidepid=2 must never be treated as stale');
  assert.equal(removed.length, 0, 'foreign lock must remain untouched');

  // Case 2: Dead process (ESRCH) whose lock is owned by another UID on sticky /tmp -> rm throws EPERM.
  // MUST return false cleanly instead of throwing.
  const stickyOk = await reclaimDisplay(99, {
    xauth: '/app/Xauthority',
    log: quiet,
    killFn: () => { throw Object.assign(new Error('ESRCH'), { code: 'ESRCH' }); },
    fsOps: {
      existsSync: () => true,
      readFile: async () => ' 54321\n',
      rm: async () => { throw Object.assign(new Error('EPERM'), { code: 'EPERM' }); },
    },
  });
  assert.equal(stickyOk, false, 'sticky-bit EPERM must return false so fallback can proceed');
});

test('#37: startXvfbDisplay falls back from occupied :99 and skips foreign lockless sockets; explicit refuses', async () => {
  const quiet = { info() {}, warn() {}, error() {} };
  const files = new Set(['/tmp/.X99-lock', '/tmp/.X11-unix/X99', '/tmp/.X11-unix/X100']); // :99 locked foreign, :100 lockless foreign socket!
  const xauthCalls = [];
  const spawned = [];

  const makeFs = () => ({
    existsSync: (p) => files.has(p),
    readFile: async (p) => (p === '/tmp/.X99-lock' ? '9999\n' : '/usr/bin/Xvfb\0:99\0-auth\0/other/xauth\0'),
    rm: async (p) => { files.delete(p); },
  });

  // Explicit mode refuses with clear explanation and leaves foreign :99 intact
  await assert.rejects(
    () => startXvfbDisplay({
      preferred: 99,
      explicit: true,
      xauth: '/mine/Xauthority',
      log: quiet,
      fsOps: makeFs(),
      killFn: () => {},
      runFn: async () => {},
      spawnFn: () => { throw new Error('should not spawn'); },
      sleepFn: async () => {},
    }),
    /AW_BROWSER_DISPLAY/,
  );

  // Default mode skips :99 (foreign lock) and :100 (foreign socket without lock), allocates :101 cleanly!
  const res = await startXvfbDisplay({
    preferred: 99,
    explicit: false,
    xauth: '/mine/Xauthority',
    log: quiet,
    fsOps: makeFs(),
    killFn: () => {},
    runFn: async (cmd, args) => { xauthCalls.push([cmd, args]); },
    spawnFn: (cmd, args) => {
      spawned.push([cmd, args]);
      const child = new EventEmitter();
      child.pid = 7777;
      child.unref = () => {};
      const dispNum = args[0].slice(1);
      // Simulate TOCTOU collision on :101 -> early exit; succeed on :102!
      if (dispNum === '101') {
        setImmediate(() => child.emit('exit', 1));
      } else {
        files.add(`/tmp/.X11-unix/X${dispNum}`);
      }
      return child;
    },
    sleepFn: async () => {},
  });

  assert.equal(res.display, ':102');
  assert.equal(res.displayNum, 102);
  assert.equal(res.pid, 7777);
  assert.equal(xauthCalls[xauthCalls.length - 1][1][3], ':102');
  assert.equal(spawned[0][1][0], ':101');
  assert.equal(spawned[1][1][0], ':102');
  assert.ok(files.has('/tmp/.X99-lock'), 'foreign :99 lock untouched');

  // Restart display detection restores saved.display and falls back to /proc/<xvfb>/cmdline
  assert.equal(await detectSavedDisplay({ display: ':102', xvfb: 7777 }, 99), ':102');
  assert.equal(
    await detectSavedDisplay({ xvfb: 7777 }, 99, { readFileFn: async () => 'Xvfb\0:104\0-screen\0' }),
    ':104',
  );
});

/* ---------------- #41: Percent-encoded paths & CommonMark 4 forms ---------------- */

test('#41: Markdown parser supports <...> with spaces, #L anchors, and nested imageRefs', () => {
  const toks = parseInline('[报告](<docs/my report.pdf>) [源码](src/server.js#L10-L20)');
  assert.equal(toks.filter((t) => t.type === 'filelink').length, 2);
  assert.equal(looksLikeFileRef('docs/my report.pdf'), true);
  assert.equal(looksLikeFileRef('src/server.js#L10-L20'), true);
  assert.equal(looksLikeFileRef('https://example.com/a.pdf'), false);

  const refs = imageRefs('**![嵌套图](a%20b.png)** 与 ![尖括号](< c d.png >) 与 ![裸空格](dir/my pic.png)');
  assert.deepEqual(refs, ['a%20b.png', 'c d.png', 'dir/my pic.png']);
});

test('#41 + #42 + #29: end-to-end server integration (encoded paths, project MCP, handoff docs)', async () => {
  const dirs = await makeDirs();
  const codexHome = join(dirs.root, 'codex-home');
  const geminiDir = join(dirs.root, 'gemini-dir');
  const ctx = await startApp(dirs, { codexHome, geminiDir });
  const cookie = await login(ctx.port, ctx.password);
  const api = (method, p, body) => request(ctx.port, method, p, { cookie, body });

  try {
    // --- #41: Percent-encoded paths with spaces, middots, CJK, literal %20, and security traps ---
    const fancyDir = join(dirs.claudeCwd, 'Demo · 示例空间');
    await mkdir(fancyDir, { recursive: true });
    await writeFile(join(fancyDir, 'shot 01.png'), PNG);
    await writeFile(join(fancyDir, 'literal%20name.png'), PNG);
    await writeFile(join(fancyDir, 'literal name.png'), Buffer.from('not-png'));
    const mixedDir = join(dirs.claudeCwd, '100% done');
    await mkdir(mixedDir, { recursive: true });
    await writeFile(join(mixedDir, 'fig 1.png'), PNG);
    await writeFile(join(dirs.claudeCwd, '.env'), 'SECRET=1');
    await symlink('/etc/hosts', join(fancyDir, 'escape link.txt'));

    const encodedDir = 'Demo%20%C2%B7%20%E7%A4%BA%E4%BE%8B%E7%A9%BA%E9%97%B4';
    const encodedAbs = `${dirs.claudeCwd}/${encodedDir}/shot%2001.png`;
    assert.equal((await api('GET', `/api/files/raw?path=${enc(encodedAbs)}`)).status, 200);
    assert.equal((await api('GET', `/api/files/raw?path=${enc(`${encodedDir}/shot%2001.png#L1-L5`)}`)).status, 200);
    assert.equal((await api('GET', `/api/files/raw?path=${enc('100% done/fig%201.png')}`)).status, 200);
    assert.equal((await api('GET', `/api/projects/default/raw?path=${enc(`${encodedDir}/shot%2001.png`)}`)).status, 200);
    assert.equal((await api('GET', `/api/projects/default/raw?path=${enc(`file://${encodedAbs}`)}`)).status, 200);

    // Literal %20 filename wins over decoded space filename!
    const litRes = await api('GET', `/api/files/raw?path=${enc('Demo · 示例空间/literal%20name.png')}`);
    assert.equal(litRes.status, 200);
    assert.equal(litRes.headers['content-type'], 'image/png');

    // Security invariants: %00 -> 400, %2e%2e traversal -> 403, double-encoded %252e%252e -> 404 (never double-decoded!),
    // encoded .env -> 403, encoded symlink escape -> 403, encoded configDir -> 403!
    assert.equal((await api('GET', `/api/files/raw?path=${enc('shot%00.png')}`)).status, 400);
    assert.equal((await api('GET', `/api/projects/default/file?path=${enc('%2e%2e%2foutside.txt')}`)).status, 403);
    assert.equal((await api('GET', `/api/projects/default/file?path=${enc('%252e%252e%252foutside.txt')}`)).status, 404);
    assert.equal((await api('GET', `/api/projects/default/file?path=${enc('.%65nv')}`)).status, 403);
    assert.equal((await api('GET', `/api/projects/default/file?path=${enc(`${encodedDir}/escape%20link.txt`)}`)).status, 403);
    assert.equal((await api('GET', `/api/files/raw?path=${enc(`${dirs.configDir.replace(/\//g, '%2F')}%2Fauth.json`)}`)).status, 403);

    // snapshotReplyImages snapshots percent-encoded Markdown image paths into msg.media
    const conv = (await api('POST', '/api/conversations', {})).json.conversation.id;
    const sent = await api('POST', `/api/conversations/${conv}/messages`, {
      text: `echo ![编码图](${encodedAbs}) ![相对编码](${encodedDir}/shot%2001.png)`,
    });
    assert.equal(sent.status, 201, sent.text);
    const { events } = await readEvents(ctx.port, `/api/conversations/${conv}/events?run=${sent.json.run.id}&after=0`, cookie);
    assert.ok(events.some((e) => e.type === 'meta' && e.media?.[encodedAbs]), 'encoded image snapshotted');

    // --- #42: assistant-tasks MCP list_projects / create_project / update_project ---
    assert.equal(isSafeTaskTool('list_projects'), true);
    assert.equal(isSafeTaskTool('mcp__assistant-tasks__list_projects'), true);
    assert.equal(isSafeTaskTool('assistant-tasks · list_projects'), true);
    assert.equal(isSafeTaskTool('create_project'), false, 'create_project must require approval');
    assert.equal(isSafeTaskTool('update_project'), false, 'update_project must require approval');

    const { taskMcp } = ctx.app;
    const [, toolsRes] = await taskMcp.handle({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
    const toolNames = toolsRes.result.tools.map((t) => t.name);
    for (const tn of ['list_projects', 'create_project', 'update_project']) {
      assert.ok(toolNames.includes(tn), `missing MCP tool ${tn}`);
    }
    const listTool = toolsRes.result.tools.find((t) => t.name === 'list_projects');
    assert.equal(listTool.annotations?.readOnlyHint, true);

    const projectEvents = [];
    const sseReq = http.get({
      host: '127.0.0.1', port: ctx.port, path: '/api/events',
      headers: { Host: `127.0.0.1:${ctx.port}`, Cookie: cookie },
    });
    const sseReady = new Promise((resolve) => {
      let buf = '';
      sseReq.on('response', (res) => {
        res.setEncoding('utf8');
        res.on('data', (chunk) => {
          buf += chunk;
          resolve();
          const frames = buf.split('\n\n');
          buf = frames.pop();
          for (const frame of frames) {
            const evMatch = frame.match(/^event:\s*(\S+)/m);
            const dataMatch = frame.match(/^data:\s*(.+)/m);
            if (evMatch?.[1] === 'projects' && dataMatch) {
              try { projectEvents.push(JSON.parse(dataMatch[1])); } catch { /* ignore */ }
            }
          }
        });
      });
    });
    await sseReady;

    // Create existing directory workspace via MCP
    const extDir = join(dirs.root, 'mcp-workspace');
    await mkdir(extDir, { recursive: true });
    const created = await taskMcp.call('create_project', { name: 'MCP 工作空间', dir: extDir, pinned: true });
    assert.equal(created.created.name, 'MCP 工作空间');
    assert.equal(created.created.dir, await realpath(extDir));
    assert.equal(created.created.pinned, true);
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(projectEvents[projectEvents.length - 1]?.action, 'create');

    // Immediately create a scheduled task scoped to the new projectId!
    const taskRes = await taskMcp.call('create_scheduled_task', {
      name: '工作空间巡检', cron: '0 9 * * *', prompt: 'ok', projectId: created.created.id,
    });
    assert.equal(taskRes.created.projectId, created.created.id);

    // Parallel creates with same name allocate distinct directories without spurious 409
    const [p1, p2] = await Promise.all([
      taskMcp.call('create_project', { name: '并发项目' }),
      taskMcp.call('create_project', { name: '并发项目' }),
    ]);
    assert.notEqual(p1.created.dir, p2.created.dir);

    // Update rename & unpin
    const updated = await taskMcp.call('update_project', { id: created.created.id, name: 'MCP 工作空间 v2', pinned: false });
    assert.equal(updated.updated.name, 'MCP 工作空间 v2');
    assert.equal(updated.updated.pinned, false);
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(projectEvents[projectEvents.length - 1]?.action, 'update');
    sseReq.destroy();

    // Guarded directories refused (configDir, dataDir, hidden .aws, geminiDir, codexHome)
    const hiddenAws = join(dirs.root, '.aws');
    await mkdir(hiddenAws, { recursive: true });
    for (const badDir of [dirs.configDir, dirs.dataDir, hiddenAws, codexHome, geminiDir]) {
      await mkdir(badDir, { recursive: true }).catch(() => {});
      await assert.rejects(() => taskMcp.call('create_project', { name: '越权', dir: badDir }), /凭据|服务数据|敏感/);
    }
    await assert.rejects(() => taskMcp.call('create_project', { name: '混传', dir: extDir, machineId: 'm1', remoteDir: '/tmp' }), /不能同时指定/);
    await assert.rejects(() => taskMcp.call('update_project', { id: created.created.id }), /至少提供/);

    // --- #29: Handoff doc config, validation, workspace doc listing & backup whitelist ---
    const hCfg0 = await api('GET', '/api/handoff-doc/config');
    assert.equal(hCfg0.status, 200);
    assert.equal(hCfg0.json.config.dir, 'docs/handoffs');
    assert.equal(hCfg0.json.config.writeMemoryCard, false);

    assert.equal((await api('PUT', '/api/handoff-doc/config', { dir: '../escape' })).status, 400);
    assert.equal((await api('PUT', '/api/handoff-doc/config', { dir: '.hidden/handoff' })).status, 400);
    assert.equal((await api('PUT', '/api/handoff-doc/config', { dir: '/etc/handoff' })).status, 400);
    assert.equal((await api('PUT', '/api/handoff-doc/config', { template: '   ' })).status, 400);

    const hSave = await api('PUT', '/api/handoff-doc/config', {
      dir: 'notes/handoff',
      writeMemoryCard: true,
      template: '# 交接：{{topic}}\n日期：{{date}}',
    });
    assert.equal(hSave.status, 200);
    assert.equal(hSave.json.config.dir, 'notes/handoff');
    assert.equal(hSave.json.config.writeMemoryCard, true);

    // Backup includes handoff-doc.json once written
    const backupEntries = await listBackupEntries(dirs.dataDir);
    assert.ok(backupEntries.includes('handoff-doc.json'));

    // Empty workspace returns [] cleanly without 404
    const hEmpty = await api('GET', `/api/handoff-doc/list?project=${created.created.id}`);
    assert.equal(hEmpty.status, 200);
    assert.deepEqual(hEmpty.json.docs, []);

    // Write 2 handoff docs + 1 non-md + 1 hidden file -> only sorted .md files returned
    const hDir = join(extDir, 'notes', 'handoff');
    await mkdir(hDir, { recursive: true });
    await writeFile(join(hDir, '2026-12-17-old.md'), '# old');
    await writeFile(join(hDir, '2026-12-18-new.md'), '# new');
    await writeFile(join(hDir, '.secret.md'), '# hidden');
    await writeFile(join(hDir, 'ignore.txt'), 'txt');
    const hList = await api('GET', `/api/handoff-doc/list?project=${created.created.id}`);
    assert.equal(hList.status, 200);
    assert.equal(hList.json.docs.length, 2);
    assert.ok(hList.json.docs.some((d) => d.relPath === 'notes/handoff/2026-12-18-new.md'));

    // Reset restores defaults
    const hReset = await api('POST', '/api/handoff-doc/reset', {});
    assert.equal(hReset.status, 200);
    assert.equal(hReset.json.config.dir, 'docs/handoffs');
    assert.equal(hReset.json.config.writeMemoryCard, false);

    // --- #30: uiConfig sidebar.projectChatLimit validation & live update ---
    const uiRes = await api('PUT', '/api/ui-config', { sidebar: { projectChatLimit: 10 } });
    assert.equal(uiRes.status, 200);
    assert.equal(uiRes.json.uiConfig.sidebar.projectChatLimit, 10);
    assert.equal((await api('PUT', '/api/ui-config', { sidebar: { projectChatLimit: 7 } })).status, 400);
    const uiAll = await api('PUT', '/api/ui-config', { sidebar: { projectChatLimit: 0 } });
    assert.equal(uiAll.status, 200);
    assert.equal(uiAll.json.uiConfig.sidebar.projectChatLimit, 0);
  } finally {
    await ctx.app.close();
    await dirs.cleanup();
  }
});

/* ---------------- #30: Pure folding & exemption invariants ---------------- */

test('#30: selectVisibleProjectChats folds beyond N while preserving running, approval, pinned, active, and batch-selected chats', () => {
  const mk = (id, extra = {}) => ({ id, title: id, updatedAt: '2026-12-18T00:00:00Z', running: false, pinned: false, activityState: 'idle', ...extra });
  const chats = [
    mk('c1'), mk('c2'), mk('c3'), mk('c4'), mk('c5'),
    mk('c6', { running: true, activityState: 'running' }),
    mk('c7'),
    mk('c8'), // will be activeConvId
    mk('c9'), // will be batch selected
    mk('c10'),
  ];

  // Active chat inside top 5 (c1) MUST count toward the 5 slots -> shows c1..c5 + running c6 (6 visible, 4 hidden)
  const activeTop = selectVisibleProjectChats(chats, { limit: 5, expanded: false, activeConvId: 'c1' });
  assert.deepEqual(activeTop.visible.map((c) => c.id), ['c1', 'c2', 'c3', 'c4', 'c5', 'c6']);
  assert.equal(activeTop.hiddenCount, 4);

  // Active chat beyond top 5 (c8) + batch-selected (c9) stay visible -> c1..c5 + running c6 + c8 + c9 (8 visible, 2 hidden)
  const folded = selectVisibleProjectChats(chats, {
    limit: 5,
    expanded: false,
    activeConvId: 'c8',
    selectedIds: new Set(['c9']),
  });
  assert.deepEqual(folded.visible.map((c) => c.id), ['c1', 'c2', 'c3', 'c4', 'c5', 'c6', 'c8', 'c9']);
  assert.equal(folded.hiddenCount, 2);
  assert.equal(folded.expandable, true);
  assert.equal(folded.expanded, false);

  // Expanded shows all 10 and remains expandable (so user can collapse back)
  const exp = selectVisibleProjectChats(chats, { limit: 5, expanded: true, activeConvId: 'c8' });
  assert.equal(exp.visible.length, 10);
  assert.equal(exp.hiddenCount, 0);
  assert.equal(exp.expandable, true);
  assert.equal(exp.expanded, true);

  // Limit 0 (all) never folds
  const all = selectVisibleProjectChats(chats, { limit: 0, expanded: false });
  assert.equal(all.visible.length, 10);
  assert.equal(all.expandable, false);

  // Regular count <= limit does not show toggle even with extra running chat
  const small = selectVisibleProjectChats(chats.slice(0, 6), { limit: 5, expanded: false });
  assert.equal(small.visible.length, 6);
  assert.equal(small.expandable, false);
});

/* ---------------- #29: Prompt builder & rollout migration ---------------- */

test('#29: handoff prompt includes anti-secret warning, optional 1-line memory card, and rolls out once to v0.27 configs', async () => {
  assert.equal(normalizeHandoffDir('docs/handoff/'), 'docs/handoff');
  assert.equal(slugifyHandoffTopic('  登录 / 重构 2026! '), '登录-重构-2026');

  const out = buildHandoffPrompt({
    topic: '登录重构',
    conversationTitle: '修复登录态',
    dir: 'docs/handoffs',
    template: '# {{topic}} ({{date}})\n原对话：{{conversation}}',
    writeMemoryCard: true,
    memoryEnabled: true,
    now: new Date(2026, 11, 18),
  });
  assert.equal(out.relPath, 'docs/handoffs/2026-12-18-登录重构.md');
  assert.match(out.prompt, /严禁.*密码.*API Key.*令牌.*私钥/);
  assert.match(out.prompt, /memory_upsert/);
  assert.match(out.prompt, /接手「登录重构」先读 `docs\/handoffs\/2026-12-18-登录重构\.md`/);
  assert.match(buildResumePrompt(out.relPath), /docs\/handoffs\/2026-12-18-登录重构\.md/);

  // Rollout test: a v0.27 saved ui-config.json (knowing the previous 21 widgets, without 'handoff')
  // gets 'handoff' added to composer_plus automatically once; if owner removes it, it stays removed!
  const dirs = await makeDirs();
  try {
    await mkdir(dirs.dataDir, { recursive: true });
    const v27Widgets = WIDGET_IDS.filter((id) => id !== 'handoff');
    const v27Layout = {
      desktop: { composer_bar: [{ id: 'voice', display: 'icon' }], composer_plus: [{ id: 'upload' }, { id: 'compact' }], topbar_tools: [{ id: 'notify' }], topbar_menu: [{ id: 'files' }] },
      touch: { composer_bar: [{ id: 'voice', display: 'icon' }], composer_plus: [{ id: 'upload' }, { id: 'compact' }], topbar_tools: [{ id: 'notify' }], topbar_menu: [{ id: 'files' }] },
    };
    await writeFile(join(dirs.dataDir, 'ui-config.json'), JSON.stringify({
      schemaVersion: 2, layoutVersion: 2, epoch: 'v27', rev: 5, widgets: v27Widgets,
      config: { preset: 'standard', layout: v27Layout },
    }));
    const ui1 = await createUiAdapter({ cfg: { dataDir: dirs.dataDir }, runtimeList: () => [] });
    assert.ok(ui1.get().layout.desktop.composer_plus.some((x) => x.id === 'handoff'), 'handoff rolled out to desktop');
    assert.ok(ui1.get().layout.touch.composer_plus.some((x) => x.id === 'handoff'), 'handoff rolled out to touch');

    // Owner removes handoff -> saved envelope records WIDGET_IDS including handoff -> reload keeps it removed
    await ui1.editLayout({ ops: [{ op: 'remove', widget: 'handoff' }], surface: 'both' });
    const ui2 = await createUiAdapter({ cfg: { dataDir: dirs.dataDir }, runtimeList: () => [] });
    assert.ok(!ui2.get().layout.desktop.composer_plus.some((x) => x.id === 'handoff'), 'removed handoff stays removed');
  } finally {
    await dirs.cleanup();
  }
});
