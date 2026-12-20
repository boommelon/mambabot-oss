import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, realpath, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { makeDirs, startApp } from '../helpers.js';
import { LAUNCHER } from '../../src/remote-launcher.js';
import { remotePath } from '../../src/remote-paths.js';

export async function remoteFixture() {
  const dirs = await makeDirs();
  const host = 'workstation';
  const home = join(dirs.root, host);
  const sessions = join(home, '.codex', 'sessions', '2026', '01', '01');
  await mkdir(sessions, { recursive: true });
  await mkdir(join(home, '.mambabot'), { recursive: true });
  await mkdir(join(home, 'workspace'));
  const cwd = await realpath(join(home, 'workspace'));
  const context = await startApp(dirs, { remoteProbe: false, durableRuns: false });
  const { app } = context;
  const hosts = app.devices.remoteHosts;
  hosts.items.push({ name: '工作电脑', host, tools: ['codex'] });
  const relays = [];
  hosts.spawnImpl = () => {
    const proc = spawn(process.execPath, ['-e', LAUNCHER], {
      windowsHide: true, env: { ...process.env, USERPROFILE: home, HOME: home, CODEX_HOME: join(home, '.codex') },
    });
    relays.push(proc);
    return proc;
  };
  const m = { name: '工作电脑', host, id: randomUUID(), roots: [remotePath(cwd)], writable: true };
  app.machines.items.push(m);
  // Sidebar health checks are unrelated to the Node launcher; never use host SSH aliases here.
  app.machines.sftp = async () => ({ code: 0, stdout: '', stderr: '' });
  const { projects, work } = app.taskMcp.projects;
  const project = await projects.create({ name: '视频项目', remote: { machineId: m.id, path: m.roots[0] } });
  const session = randomUUID();
  const timestamp = '2026-01-01T02:00:00.000Z';
  async function seed(id, path) {
    const records = [
      { type: 'session_meta', payload: { id, cwd: path } },
      { type: 'event_msg', payload: { type: 'user_message', message: '整理镜头', images: ['data:image/png;base64,aW1hZ2U='] } },
      { type: 'event_msg', payload: { type: 'agent_message', phase: 'commentary', message: 'excluded' } },
      { type: 'response_item', payload: { type: 'function_call_output', output: 'excluded' } },
      { type: 'event_msg', payload: { type: 'agent_message', phase: 'final_answer', message: '镜头已经按时间顺序排列。' } },
    ];
    await writeFile(join(sessions, 'rollout-2026-01-01-' + id + '.jsonl'), records.map((x) => JSON.stringify({ ...x, timestamp })).join('\n'));
  }
  await seed(session, cwd);
  await seed(randomUUID(), home);
  await writeFile(join(home, '.codex', 'session_index.jsonl'), JSON.stringify({ id: session, thread_name: '剪辑方案' }));
  const recipe = { name: 'render', cwd, bin: process.execPath, args: ['render.cjs'], outputs: ['result.txt'] };
  await writeFile(join(cwd, 'render.cjs'), "const fs = require('node:fs');fs.appendFileSync('result.txt', 'once'); console.log('开始');setTimeout(()=>console.log('结束'),1800)");
  await writeFile(join(home, '.mambabot', 'job-recipes.json'), JSON.stringify([recipe]));
  return { ...context, home, cwd, project, m, session, relays, hosts,
    call: (body, owner = true) => work.invoke(project.id, body, owner),
    async close() {
      await app.close();
      for (const relay of relays) {
        for (const pipe of relay.stdio) pipe?.destroy();
        if (relay.exitCode == null && !relay.killed) relay.kill();
      }
      await dirs.cleanup();
    } };
}
