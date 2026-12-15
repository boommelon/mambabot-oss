import { AcpClient } from './acp-client.js';
import { AcpError } from './acp-errors.js';

// Recreate a protocol decision, NOT a subprocess. A trace can only select a
// capability bit and an integer response code, never a method to call.
export async function replayAcp(sample) {
  const caps = sample?.capabilities;
  if (sample?.format !== 'mambabot-acp-1' || !caps || !Array.isArray(sample.events) ||
      sample.events.length > 32 || typeof caps.load !== 'boolean' || typeof caps.resume !== 'boolean') {
    return { state: 'insufficient' };
  }
  const opening = ['session/load', 'session/resume', 'session/new'];
  const seen = sample.events.filter((e) => opening.includes(e?.method));
  if (!sample.resuming || !seen.length || !seen.every((e) => typeof e.ok === 'boolean')) {
    return { state: 'summary' };
  }
  const declared = { loadSession: caps.load, sessionCapabilities: caps.resume ? { resume: {} } : {} };
  const actual = [];
  const client = Object.create(AcpClient.prototype);
  client.request = async (method) => {
    if (method === 'initialize') return { agentCapabilities: declared };
    actual.push(method);
    const result = seen.find((e) => e.method === method);
    if (result?.ok === false) throw new AcpError(method, { code: result.code });
    return method === 'session/new' ? { sessionId: 'fresh' } : {};
  };
  try { await client.open({ resumeSessionId: 'prior' }); }
  catch (err) { if (!(err instanceof AcpError)) throw err; }
  const recorded = seen.map((e) => e.method);
  const expected = caps.resume ? 'session/resume' : caps.load ? 'session/load' : 'session/new';
  return {
    state: 'replayed', expected, actual, recorded,
    regression: actual[0] !== expected,
    mismatch: actual.join() !== recorded.join(),
  };
}
