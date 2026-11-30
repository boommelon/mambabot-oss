# Gemini account switching

MambaBot can use either Claude Code or Google's official Antigravity CLI. Google
AI subscriptions authenticate through the CLI's own Google sign-in flow. MambaBot
does not accept Google passwords or read OAuth tokens.

Protocol support is not subscription eligibility. Google's FAQ does not support
wrapping consumer Antigravity subscriptions in third-party applications. For a
supported third-party integration, use an eligible Gemini API or Enterprise
setup. This adapter must not be described as an officially supported use of a
consumer Pro subscription.

Install Antigravity CLI from its official site. Sign in as the service user:

```sh
agy acp --login --gemini-dir /absolute/private/google-profile
```

Add these values to the private `~/.config/assistant-web/gemini.env` used by
`scripts/serve.sh` (override its path with `AW_GEMINI_ENV` when needed):

```sh
AW_GEMINI_BIN=/absolute/path/to/agy
AW_GEMINI_DIR=/absolute/private/google-profile
AW_GEMINI_EMAIL=your-account@example.com
AW_GEMINI_PLAN='Google AI Pro'
```

The email and plan are display labels. Set them only after verifying the account;
they are not an entitlement check. Keep the profile directory private (mode 700).
Account verification, when requested by Google, must be completed through Google.

Select **AI service and account** in Settings. Model choices come from the
authenticated CLI. Switching affects subsequent replies, not replies in progress.
The application preserves each service's default model separately.

Gemini stays disabled until a real server-side model request passes. The Settings
panel shows the latest connection status and a separate Gemini web link. The
**Check Gemini connection** button makes one small model request; it cannot
complete Google's account or age verification. `VALIDATION_REQUIRED` can persist
after browser sign-in or a successful phone scan; it does not establish the exact
missing eligibility condition or an account ban. A failed check leaves Claude selected.
Connection checks are limited to once per minute and are not run on a timer.

Gemini uses ACP for streamed replies, tool events, allow/deny requests, images,
and per-run MCP servers. Follow-up messages are queued for the next turn of the
same running Gemini session. Stop cancels that session.

Each Gemini reply starts a fresh session with the visible text of the selected
chat branch. Switching back to Claude also replays that text into a fresh Claude
session. Native hidden state and past image contents are not transferred. Attach
an image again when the next service needs it.

Gemini side questions, manual context compression, real-time context inspection,
and subscription quota reporting are not implemented. No API billing is enabled.

References:
- https://antigravity.google/docs/faq
- https://antigravity.google/docs/cli/acp/
- https://antigravity.google/docs/ide/extensions/acp
- https://antigravity.google/docs/install?tab=cli
