// Remote runtime metadata, capability declarations & plain-language failure explanations.
import { REMOTE_PROVIDERS } from './runtimes.js';
import { ACP_FEATURES, adapterField } from './acp-adapters.js';

export const REMOTE_TOOLS = REMOTE_PROVIDERS;
export const TOOL_NAME = { claude: 'Claude', codex: 'Codex', gemini: 'Antigravity', ...adapterField('name') };
export const CLI_NAME = { ...TOOL_NAME, claude: 'Claude Code' };

// Remote runtimes: no /btw (second process there) and no live Claude context probe,
// while dynamic slash/skill commands and mid-turn live steering match each CLI's protocol.
export const REMOTE_FEATURES = {
  ...ACP_FEATURES,
  claude: { compact: true, btw: false, context: false, commands: true, liveSteer: true },
  codex: { compact: true, btw: false, context: true, commands: true, liveSteer: true },
  gemini: { compact: true, btw: false, context: true, commands: true, liveSteer: true },
};

export const ACCOUNT_FAILURE = /Failed to authenticate|Insufficient (account )?balance|credit balance|invalid api key|not logged in|unauthorized|usage limit|limit reached|hit your (?:\w+ )?limit|out of credits|quota|API Error: 40[123]/i;

/** Tool versions as the CLIs print them: `2.1.337 (Claude Code)`, `codex-cli 0.169.0`. */
export const shortVersion = (v) => (String(v || '').match(/\d+\.\d+\.\d+[\w.-]*/) || [''])[0];

/** A plain-language reason a remote run or check failed, from ssh's and the launcher's stderr. */
export function explainRemote(name, stderr = '', code = null) {
  const s = String(stderr || '');
  let m;
  if ((m = s.match(/MAMBABOT_NO_BIN (\S+)/))) return `「${name}」上没有找到 ${m[1]}（没有安装，或不在 PATH 里）。`;
  if ((m = s.match(/MAMBABOT_NO_CWD ([^\r\n]+)/))) return `「${name}」上没有这个目录：${m[1].trim()}。`;
  if (/MAMBABOT_GONE/.test(s)) return `「${name}」重启过，这条回复没能接上，已中断。`;
  if (/MAMBABOT_LOST/.test(s)) return `和「${name}」断开太久，没能重新连上，这条回复已中断。`;
  if (/MAMBABOT_HOST/.test(s)) return `「${name}」上的执行程序没能启动，请稍后再试。`;
  if ((m = s.match(/MAMBABOT_SPAWN ([^\r\n]+)/))) return `「${name}」上的 CLI 启动失败：${m[1].trim().slice(0, 160)}`;
  if (/node(\.exe)?['"]? *(is not recognized|: (command )?not found)|无法将[“"]?node/i.test(s)) return `「${name}」上没有 Node.js，无法远程启动 CLI。`;
  if (code === 255 || /^ssh: |connection (refused|closed|timed out|reset)|could not resolve|no route to host|network is unreachable|kex_exchange|banner exchange|permission denied \(/im.test(s)) {
    return `连不上「${name}」（离线、休眠或网络断开）。`;
  }
  return null;
}
