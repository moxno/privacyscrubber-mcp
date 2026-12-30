# PrivacyScrubber MCP Server

<!-- mcp-name: io.github.moxno/privacyscrubber-mcp -->

Mask private data (emails, phone numbers, IDs, API keys, passwords) on your device before your AI agent sees it, then put the real values back into the answer. Runs 100% locally in memory. Nothing is sent over the network.

Works with Claude Desktop, Claude Code, OpenAI Codex CLI, Cursor, Windsurf, VS Code, Gemini CLI, OpenCode, Cline / Roo Code, Zed, and Google Antigravity.

## Quickstart

1. Install. The installer finds the AI clients on this machine and adds PrivacyScrubber to each:

   ```bash
   npx -y @privacyscrubber/mcp-server install
   ```

2. Restart your IDE (or Claude Desktop).
3. Ask your agent: `mask this text: Contact jane@acme.com, key sk-proj-abcdefghijklmnopqrstuvwx123`
   It calls `mask_text` and only sees `Contact [EMAIL_1], key [SECRET_1]`.
4. Ask it to restore its answer. It calls `restore_text` and the real values come back, on your machine.
5. Optional: activate a license key in one command (`npx -y @privacyscrubber/mcp-server activate <YOUR_KEY>` — no IDE restart needed), see [Activate a license](#activate-a-license). The Free tier needs no key.

To mask a file or a whole folder, ask: `mask the files in ./support-tickets` (`mask_path`).
To check your setup at any time: `npx -y @privacyscrubber/mcp-server doctor`.

**Free tier limits:** 25 masking calls per day (resets at 00:00 UTC) and up to 15,000 characters per call (2,000 with an industry profile). Agent guard calls that find nothing to mask are not counted. `check_status` shows `Today: N/25`.

**Requirements:** Node.js 20 or newer. Node 24+ is only needed to verify post-quantum hybrid `ZTDS-LIC-v2` offline license keys (Ed25519 + ML-DSA-87 FIPS 204).

---

## Native Google Antigravity Plugin & Interactive MCP App Dashboard (`v2.5.13`)

![PrivacyScrubber Google Antigravity Plugin](https://privacyscrubber.com/assets/img/features/mcp-antigravity-plugin.webp)

Install the native plugin bundle (includes the `guard` MCP server with 12 tools, deterministic `PreToolUse` secret-blocking hook, `privacyscrubber-guard` skill, `AGENTS.md` rule, and `ztds-compliance-auditor` subagent):

```bash
agy plugin install https://github.com/moxno/privacyscrubber-mcp
```

Run `check_status` inside any MCP Apps-capable client (Google Antigravity, Claude Desktop, VS Code, Cursor) to open the **live zero-egress security dashboard** (`ui://ztds/dashboard.html`):

![PrivacyScrubber MCP App Security Dashboard](https://privacyscrubber.com/assets/img/features/mcp-app-dashboard.webp)

- **Live Telemetry & Hook Proof:** 7-day / all-time masked entities, `PreToolUse` secret blocks, RAM vault footprint, daily quota (`N/25`), and 1-click SHA-256 attestation receipt copy.
- **3-Tab License Comparison & Offline Activation:** Compare **TEAMS** ($99/mo flat, 7-day free trial), **Solo PRO** ($15/mo or $110 lifetime), and **Developer SDK** ($299/mo) side by side, paste a `PS-...` or `ZTDS-LIC-...` key, and click **Activate Offline** (no IDE restart).
- **SIEM & Compliance Export (`--toolset=full`):** `export_audit_log` writes zero-PII SHA-256 tamper-detectable logs in `CEF`, `RFC 5424 Syslog`, `JSONL`, `JSON`, or `Markdown` (paired with `PSR-2` SHA-256 receipts on every masking call).

### PII MCP Server vs. Developer SDK (Which One Do You Need?)

| Workload | Package | License & Key Rule |
| :--- | :--- | :--- |
| AI IDEs & Coding Agents (Claude Code, Cursor, Claude Desktop, Antigravity, Windsurf, Codex CLI, Gemini CLI, OpenCode) | **`@privacyscrubber/mcp-server`** (local stdio) | Free (`25` calls/day), 7-day `EVAL` (`250` calls/day), `PRO` (`$15/mo` / `$110`), `TEAMS` (`$99/mo` flat), or `SDK` (`$299/mo`). |
| Production Node.js / TypeScript backends, RAG vector lakes, Vercel AI / OpenAI Agents SDK, CI/CD | **`@privacyscrubber/sdk`** ([privacyscrubber.com/sdk/](https://privacyscrubber.com/sdk/)) | `Developer SDK` (`$299/mo` or `$2,990/yr`) or Enterprise only. `PRO`/`TEAMS` human-seat keys are rejected by backend SDK APIs with `LICENSE_TIER_MISMATCH`. |

---

## How it works

Sensitive values are replaced with placeholders such as `[EMAIL_1]` or `[API_KEY_1]` in local memory before the text reaches the model. When the model answers, `restore_text` swaps the placeholders back on your machine. The placeholder map lives only in the server process and is cleared when the IDE session closes.

```text
[Your text / files] --> mask_text / mask_path --> [Placeholders only] --> [AI model]
                               |                                              |
                         (local memory)                                    (answer)
                               |                                              |
[Real values back]  <-- restore_text <----------------------------------------+
```

---

## Tools

### Default toolset: `simple` (3 tools)

| Tool | What it does |
| :--- | :--- |
| `mask_text` | Masks private data in a text. Returns the masked text and a one-line receipt. |
| `restore_text` | Puts the real values back into a text that contains placeholders. |
| `mask_path` | Masks one file (text, code, `.eml`, `.rtf`, `.docx`, `.pdf`, `.xlsx`) or a whole folder. For a folder it walks text files (skips binaries, `node_modules`, `.git`; depth up to 6; 50 files by default, `max_files` up to 200) and returns the masked content per file plus a summary table. |

Common arguments: `profile` (for example `General`, `Dev`, `Medical`, `Finance`, `Legal`, or `auto`; aliases like `hipaa` or `fintech` work too; an unknown name returns an error that lists the valid ones) and `session_id` (keeps separate agents apart; use the same id for mask and restore).

Example call:

```json
{
  "method": "tools/call",
  "params": {
    "name": "mask_text",
    "arguments": { "text": "Contact me at jane.doe@company.com" }
  }
}
```

Response text: `Contact me at [EMAIL_1]` followed by a receipt line.

### Other toolsets

Choose a toolset with `--toolset=<name>` or the `PRIVACYSCRUBBER_TOOLSET` environment variable, for example `PRIVACYSCRUBBER_TOOLSET=full`.

| Toolset | Tools | For |
| :--- | :--- | :--- |
| `simple` (default) | 3 | Mask, restore, mask a file or folder. |
| `agent` | 12 | Coding agents: `guard_read_file`, `guard_exec`, `guard_git_diff`, `guard_apply_patch`, session tools, `check_status`. Default for the Google Antigravity plugin. |
| `core` | 5 | Text and file masking with session hygiene. |
| `ztds` | 5 | `ztds_*` names for ZTDS-standard clients. |
| `full` | 30 | Everything, including `audit_directory_for_pii`, `redact_file`, RAG chunk tools, reports. |

Older tool names keep working in every toolset, so existing setups do not break: `sanitize_text` (= `mask_text`), `reveal_text` (= `restore_text`), `sanitize_file`, `audit_context`, and the rest.

### How the daily cap is counted (Free tier)

- Explicit masking calls count once each: `mask_text`, `mask_path` (one call per folder), `sanitize_text`, `sanitize_file`, `ztds_sanitize`, and similar.
- Pass-through calls (`guard_read_file`, `guard_exec`, `guard_git_diff`, `audit_context`) count only when they find something to mask. Clean reads are free and keep working after the cap is reached.
- `restore_text` / `reveal_text` are never counted.
- When the cap is reached, masking calls return an error that says `Today: 25/25`; output that contains data to mask is withheld, never returned unmasked.

### `check_status` (agent and full toolsets)

```text
PrivacyScrubber MCP Server v2.5.13
Toolset: agent
Tier: FREE
Today: 5/25 (resets 00:00 UTC; clean guard_*/audit_context calls are not counted)
Input size limit: 15,000 chars (General) / 2,000 chars (Industry trial)
```

---

## Activate a license

The Free tier works with no key. To activate a PRO, TEAMS, SDK, or 7-day EVAL license across every IDE on your machine with **no IDE restart required**, run:

```bash
npx -y @privacyscrubber/mcp-server activate <YOUR_KEY>
# Or pipe via stdin so the key never enters shell history:
printf "%s" "$KEY" | npx -y @privacyscrubber/mcp-server activate --stdin
```

This validates the key offline and stores it at `~/.privacyscrubber/license` (`0600` permissions). Running MCP servers detect the file automatically on the very next tool call. Check or remove the stored key anytime with `npx @privacyscrubber/mcp-server status` or `npx @privacyscrubber/mcp-server deactivate`.

Alternatively, set `PRIVACYSCRUBBER_KEY` in the `env` block of a specific client config (overrides `~/.privacyscrubber/license` for that client):

```json
"env": {
  "PRIVACYSCRUBBER_KEY": "YOUR_OPTIONAL_LICENSE_KEY"
}
```

Re-running the installer keeps existing keys. If a key is a placeholder, invalid or expired, the server prints one warning at startup and `check_status` / `status` shows it; the server then runs on the Free tier. Plans & 7-day trial: [privacyscrubber.com/pricing](https://privacyscrubber.com/pricing/?tier=teams&trial=true&utm_source=mcp_readme).

---

## Troubleshooting

- **The IDE does not show the tools:** restart the IDE after installing, then run `npx -y @privacyscrubber/mcp-server doctor`.
- **A desktop app cannot start `npx`** (common with nvm, Volta or Homebrew Node): re-run `npx -y @privacyscrubber/mcp-server install`. It writes the absolute `npx` path and a `PATH` entry into desktop app configs. `doctor` reports a configured command that no longer exists.
- **"Daily Free limit reached":** wait for the reset at 00:00 UTC, or add a license key.
- **"Unknown profile":** use one of the names listed in the error, or `auto`.
- **Uninstall:** `npx -y @privacyscrubber/mcp-server uninstall`.

---

## Other clients and install routes

<details>
<summary>Manual JSON configs, Claude Code, VS Code, Zed, Python (uvx), Antigravity plugin, registry</summary>

The installer is the recommended route. Manual entries are below; if a desktop app cannot find `npx`, replace `"npx"` with the output of `which npx`. Ready-to-copy files: [`examples/configs/`](examples/configs/).

**Installer options:** `--claude`, `--cursor`, `--windsurf`, `--cline`, `--claude-code`, `--vscode`, `--zed`, `--codex`, `--gemini-cli`, `--opencode`, `--antigravity`, `--all` (every installed client), `--workspace` (project configs `.cursor/mcp.json`, `.mcp.json`, `.codex/config.toml`, `.vscode/mcp.json`, plus `CLAUDE.md`, `AGENTS.md`, `.agents/skills/privacyscrubber-guard/SKILL.md`, and IDE hooks using `--toolset=agent`), `--dry-run`, `--remove`.

**Claude Desktop** (`~/Library/Application Support/Claude/claude_desktop_config.json` on macOS, `%APPDATA%\Claude\claude_desktop_config.json` on Windows), **Cursor** (`~/.cursor/mcp.json` or `.cursor/mcp.json`), **Windsurf** (`~/.codeium/windsurf/mcp_config.json`), **Gemini CLI** (`~/.gemini/settings.json`), **Cline / Roo Code** (`cline_mcp_settings.json`):

```json
{
  "mcpServers": {
    "privacyscrubber": {
      "command": "npx",
      "args": ["-y", "@privacyscrubber/mcp-server"]
    }
  }
}
```

**Claude Code CLI & Plugin:**

```bash
claude mcp add privacyscrubber -- npx -y @privacyscrubber/mcp-server --toolset=agent
# Or install MCP + CLAUDE.md + .agents/skills/ + PreToolUse hooks:
npx -y @privacyscrubber/mcp-server install --claude-code --rules --hooks
```

**OpenAI Codex CLI & Skill (`~/.codex/config.toml` or `.codex/config.toml`):**

```bash
codex mcp add privacyscrubber -- npx -y @privacyscrubber/mcp-server --toolset=agent
# Or merge TOML + AGENTS.md + .agents/skills/privacyscrubber-guard/SKILL.md:
npx -y @privacyscrubber/mcp-server install --codex --rules
```

**OpenCode (`~/.config/opencode/opencode.json`):**

```json
{
  "mcp": {
    "privacyscrubber": {
      "type": "local",
      "command": ["npx", "-y", "@privacyscrubber/mcp-server", "--toolset=agent"],
      "enabled": true
    }
  }
}
```

**VS Code native MCP** (`.vscode/mcp.json`):

```json
{
  "servers": {
    "privacyscrubber": {
      "type": "stdio",
      "command": "npx",
      "args": ["-y", "@privacyscrubber/mcp-server"]
    }
  }
}
```

**Zed** (`~/.config/zed/settings.json`):

```json
{
  "context_servers": {
    "privacyscrubber": {
      "command": "npx",
      "args": ["-y", "@privacyscrubber/mcp-server"]
    }
  }
}
```

**Run directly:** `npx -y @privacyscrubber/mcp-server` (stdio).

**Python launcher (uvx / pip):** `uvx privacyscrubber-mcp`, or `pip install privacyscrubber-mcp` then `privacyscrubber-mcp`. Node.js 20+ must be installed on the machine.

**Google Antigravity plugin:** `agy plugin install https://github.com/moxno/privacyscrubber-mcp`. The plugin uses the `agent` toolset and adds a `PreToolUse` hook that routes reads of `.env` files and keys through `guard_read_file`. To store a license key, run `npx -y @privacyscrubber/mcp-server activate <YOUR_KEY>`.

**MCP registry:** listed as `io.github.moxno/privacyscrubber-mcp`.

</details>

---

## Standalone CLI: `ps-guard`

```bash
# Pipe any output through local masking
cat .env | npx -y -p @privacyscrubber/mcp-server ps-guard --profile dev

# Run a command with masked output, or review a staged diff
npx -y -p @privacyscrubber/mcp-server ps-guard -- npm test
npx -y -p @privacyscrubber/mcp-server ps-guard --diff --staged

# IDE hook handler (Claude Code PreToolUse: Read|Edit|MultiEdit|Write|Grep|Glob|Bash; Cursor: beforeReadFile / beforeShellExecution / beforeSubmitPrompt / beforeMCPExecution)
npx -y @privacyscrubber/mcp-server --hook

# Wrap another MCP server so its tool output is masked locally
npx -y @privacyscrubber/mcp-server --wrap <command>
```

---

## Backend code, RAG pipelines and the browser

- **Node.js / TypeScript SDK** for backend services, LangChain / LlamaIndex pipelines and vector DB ingestion: [`@privacyscrubber/sdk`](https://www.npmjs.com/package/@privacyscrubber/sdk) ([docs](https://privacyscrubber.com/sdk/?utm_source=mcp_readme)).
- **Chrome extension** for ChatGPT, Claude, Gemini and other AI chats: [Chrome Web Store](https://chromewebstore.google.com/detail/privacyscrubber-%E2%80%94-pii-red/pimoejgefeilajmmbpghifdmhdlkgjol).
- **Web app:** [privacyscrubber.com](https://privacyscrubber.com/?utm_source=npm&utm_medium=readme&utm_campaign=mcp_server).

---

## Plans

| | Free | PRO | TEAMS | Developer SDK |
| :--- | :--- | :--- | :--- | :--- |
| Masking calls | 25 / day | Unlimited | Unlimited | Unlimited |
| Text per call | 15,000 chars (2,000 with industry profiles) | Unlimited | Unlimited | Unlimited |
| 29 specialized profiles (30 total) | 2,000-char trial per call | All | All | All |
| Custom words and rules | No | Yes | Yes, shared | Yes |
| Backend / RAG integration | No | No | No | Yes (`@privacyscrubber/sdk`) |
| Price | $0 | $15/mo or $110 lifetime | $99/mo flat | $299/mo or $2,990/yr |

[Compare plans and get a key](https://privacyscrubber.com/pricing/?utm_source=mcp_server&utm_medium=readme&utm_campaign=mcp_server). From the terminal: `npx @privacyscrubber/mcp-server trial`.

---

## Security model

1. **Local stdio only:** the server talks to your IDE over standard input/output. It opens no listening ports and makes no network requests.
2. **Temporary placeholder map:** the map between placeholders and real values lives only in process memory and is cleared when the session ends.
3. **Workspace boundary:** file and folder tools only read paths inside the active workspace.

See [SECURITY_MODEL.md](./SECURITY_MODEL.md) and [SECURITY.md](./SECURITY.md).

---

## Standards, research and citations

[![NPM Version](https://img.shields.io/npm/v/@privacyscrubber/mcp-server?color=blue)](https://www.npmjs.com/package/@privacyscrubber/mcp-server)
[![NPM Downloads](https://img.shields.io/npm/dm/@privacyscrubber/mcp-server?color=3b82f6)](https://www.npmjs.com/package/@privacyscrubber/mcp-server)
[![PyPI Version](https://img.shields.io/pypi/v/privacyscrubber-mcp.svg?color=blue)](https://pypi.org/project/privacyscrubber-mcp/)
[![License: Dual Community & Commercial](https://img.shields.io/badge/License-Dual%20Community%20%26%20Commercial-blue.svg)](./LICENSE)
[![DOI](https://zenodo.org/badge/DOI/10.5281/zenodo.22058770.svg)](https://zenodo.org/records/22058770)
[![OSF DOI](https://img.shields.io/badge/OSF%20DOI-10.17605%2FOSF.IO%2F5BYJF-blue.svg)](https://osf.io/5byjf/)
[![SSRN](https://img.shields.io/badge/SSRN-7335581-darkred.svg)](https://papers.ssrn.com/sol3/papers.cfm?abstract_id=7335581)
[![IETF Specification](https://img.shields.io/badge/IETF-ZTDS--Protocol-0284c7.svg)](https://datatracker.ietf.org/doc/draft-sibiryakov-ztds-protocol/)
[![ZTDS Verified](https://ztds.ai/badge/privacyscrubber-mcp.svg)](https://ztds.ai/registry/#privacyscrubber-mcp)
[![Cursor Directory](https://img.shields.io/badge/Cursor%20Directory-Verified%20Plugin-000000.svg)](https://cursor.directory/plugins/privacyscrubber-mcp)
[![Glama.ai](https://glama.ai/mcp/servers/moxno/privacyscrubber-mcp/badge)](https://glama.ai/mcp/servers/moxno/privacyscrubber-mcp)
[![GitHub Stars](https://img.shields.io/github/stars/moxno/privacyscrubber-mcp?style=social)](https://github.com/moxno/privacyscrubber-mcp)

PrivacyScrubber implements the Zero-Trust Data Sanitization (ZTDS) protocol, which supports technical risk minimization under GDPR Art. 32, HIPAA and SOC 2.

| Repository / Archive | Identifier | Focus |
| :--- | :--- | :--- |
| IETF Internet-Draft | [`draft-sibiryakov-ztds-protocol`](https://datatracker.ietf.org/doc/draft-sibiryakov-ztds-protocol/) | The ZTDS Protocol for Frontier AI Ingestion |
| Zenodo / CERN | [`10.5281/zenodo.22058770`](https://zenodo.org/records/22058770) | ZTDS protocol foundation |
| OSF | [`10.17605/OSF.IO/5BYJF`](https://osf.io/5byjf/) | Latency benchmark and memory profiling |
| SSRN | [`7335581`](https://papers.ssrn.com/sol3/papers.cfm?abstract_id=7335581) | Enterprise generative AI governance |
| Law Archive / OSF | [`4wc86`](https://osf.io/preprints/lawarchive/4wc86/) | Attorney-client privilege in AI workflows |

```bibtex
@software{sibiryakov2026privacyscrubber,
  author = {Sibiryakov, Ilya},
  title = {PrivacyScrubber: Zero-Trust Data Sanitization (ZTDS) Engine & MCP Server},
  year = {2026},
  publisher = {Zenodo},
  doi = {10.5281/zenodo.22058770},
  url = {https://github.com/moxno/privacyscrubber-mcp}
}
```

---

## License and intellectual property

Dual Community & Commercial License. Copyright (c) 2026 [Ilya Sibiryakov](https://privacyscrubber.com) (BrandMeWeb). All Rights Reserved. Free for personal and local IDE evaluation under the published quotas; commercial organization deployment, the 29 specialized industry profiles (30 total), reverse engineering and competing redistribution are governed by [LICENSE](./LICENSE).

The ZTDS architecture implemented in this package is proprietary technology of Ilya Sibiryakov (BrandMeWeb), U.S. and international patents pending. Details: [privacyscrubber.com/patents/](https://privacyscrubber.com/patents/).
