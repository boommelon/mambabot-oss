# ACP v1 CLI adapters

These optional runtimes use the CLI already installed and signed in **on the
selected computer**. Nothing is enabled, installed, upgraded or signed in by
default. On the server, list the desired IDs in `AW_ACP_PROVIDERS` for local
use and/or `AW_REMOTE_ACP_PROVIDERS` for discovery on already linked computers.
Both take comma-separated IDs. Example: `AW_REMOTE_ACP_PROVIDERS=qwen,kimi`.
A remote runtime is named `qwen@pc` for a linked computer named `pc`.
On Windows the command must resolve directly or through the launcher’s
supported Node shim. CLI setup and account authorization stay in the vendor's
official interface. Recheck the connection after login, then return to the
original chat. A check creates a session without sending a prompt. It does not
prove that the account has quota or that the model can answer.

| ID | Official stdio entry point | Real CLI / OS verified here |
| --- | --- | --- |
| qwen | [qwen --acp](https://qwenlm.github.io/qwen-code-docs/en/users/configuration/settings/) | unverified |
| kimi | [kimi acp](https://moonshotai.github.io/kimi-cli/en/guides/ides.html) | unverified |
| codebuddy | [codebuddy --acp](https://www.codebuddy.ai/docs/cli/acp) | unverified |
| qoder | [qoder --acp](https://docs.qoder.com/cli/acp) | unverified |

The picker uses the negotiated model selector, legacy models, or the CLI
default. The client offers no command bridge, automatic login, automatic
updates, native compression, context meter or side questions for these four
adapters. Agents may request approval, but no bypass flag is inferred.
MCP HTTP/SSE and inline images require declared support. Session history
remains scoped to the same provider, branch tip, machine and working directory.
See [session setup](https://agentclientprotocol.com/protocol/v1/session-setup),
[authentication](https://agentclientprotocol.com/protocol/v1/authentication)
and the [protocol schema](https://agentclientprotocol.com/protocol/v1/schema).

## Contribute a CLI

1. Require a stable command on PATH. In `src/acp-adapters.js`, add
   `adapter('mycli', 'My CLI', ['--acp'], 'https://example.org/docs')` with the
   actual audited command, fixed arguments and vendor URL. The ID is the binary
   name and must be distinct from reserved runtimes and runner properties.
   Do not add free-form commands or arbitrary environment overrides to HTTP.
2. Use `test/fixtures/acp-example.mjs` as the executable reference. The
   `stdio` test in `test/acp-contract.test.js` runs it via Node without any
   commercial account. The API test binds this same agent to a runtime,
   chooses a model, switches the default and verifies two turns via SSE.
3. Run `node scripts/acp-contract.mjs` with Node 22+. The generated JSON
   separates the example's simulated results by feature from real CLI
   compatibility. A broken contract sets a nonzero exit code and labels the
   failing feature `regression`. Run `node --test test/architecture.test.js`
   as well. No real CLI, prompt or account is needed.
4. Before marking a version verified, record CLI version, OS, local/remote
   mode, login state, model selection, two turns, permission denial,
   cancellation, reconnect and unsupported features on that version. Keep
   simulated and native results separate.

## Inspect a failure without sharing the conversation

Start diagnostics and reproduce the problem in one ACP reply. Only the next
reply is captured, for up to two minutes. Preview the sample before saving
it locally. Cancel clears the in-memory slot; a completed sample expires
after ten minutes. The sample omits prompts, accounts, paths, commands,
tool details, raw errors and unrecognized methods. It cannot reproduce
model output, permission side effects or network timing.

Run `node scripts/acp-contract.mjs sample.json` offline. Replay uses a
mock request function, never the recorded CLI or a network service.
`replayed` means a restoration decision could be tested; `mismatch`
compares the original requests to this build, while `regression` flags a
current method inconsistent with the capabilities. `summary` means there
was no complete restore decision; `insufficient` means the sample could
not be interpreted.
