import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { Lanes } from '../src/lanes.js';
import { RemoteHosts } from '../src/remote-runtimes.js';

const child = () => Object.assign(new EventEmitter(), { signals: [], kill(s) { this.signals.push(s); } });

test('asymmetric links learn independent upload and download windows and share a single chat gate', () => {
  let clock = 0;
  const lanes = new Lanes(() => clock);
  const sample = (direction, bytes, ms, status = 0) => {
    const task = child();
    lanes.copy('host', task, bytes, direction);
    clock += ms;
    task.emit('close', status);
  };
  const window = (direction) => lanes.options('host', direction)[1];
  sample('get', 1024 * 1024, 1000);
  assert.equal(window('get'), '64');
  assert.equal(window('put'), '4');
  sample('put', 120 * 1024, 10000);
  assert.equal(window('put'), '1');
  assert.equal(window('get'), '64');
  sample('put', 1024 * 1024, 1000, 1);
  sample('put', 1024, 1);
  const down = child(), up = child();
  lanes.copy('host', down, 1024 * 1024, 'get');
  lanes.copy('host', up, 1024 * 1024, 'put');
  const done = lanes.chat('host');
  done();
  clock += 2000;
  for (const c of [down, up]) {
    assert.deepEqual(c.signals, ['SIGSTOP', 'SIGCONT']);
    c.emit('close', 0);
  }
  assert.equal(window('get'), '64');
  assert.equal(window('put'), '1');
  assert.equal(lanes.options('other', 'put')[1], '4');
});

test('the attachment uploader explicitly chooses the put lane, without any network connection', async () => {
  let selected = null;
  const hosts = new RemoteHosts({ dataDir: '.' });
  hosts.homeOf = () => '/home/example';
  hosts.osOf = () => 'linux';
  hosts.sftp = async (_host, _commands, _timeout, bytes, direction) => {
    selected = { bytes, direction };
    return { code: 0 };
  };
  await hosts.upload('host', [{ id: 'test', name: 'sample', size: 65536, path: '/fixture' }]);
  assert.deepEqual(selected, { bytes: 65536, direction: 'put' });
});
