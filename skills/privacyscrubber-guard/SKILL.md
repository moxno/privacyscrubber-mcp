---
name: privacyscrubber-guard
description: >-
  Zero-Trust Data Sanitization (ZTDS) firewall and PII/secret masking skill for
  Claude Code, OpenAI Codex CLI, Google Antigravity, Cursor, and Windsurf.
  Use when sanitizing customer PII, PHI, or credentials in local device memory,
  inspecting sensitive files or diffs safely, restoring masked tokens locally,
  routing environments to the right PrivacyScrubber plane, or generating
  GDPR/HIPAA/SOC 2 SHA-256 audit receipts.
license: SEE LICENSE IN LICENSE
version: "2.5.10"
---

# PrivacyScrubber Guard - Multi-Agent ZTDS Skill

Enforces local Zero-Trust Data Sanitization (ZTDS) with zero external network egress before prompts, repository files, diffs, or command outputs reach remote LLM providers.

## 1. Environment Router (Route to Relevant Plane by Default)

- **Claude Code / OpenAI Codex CLI / Cursor / Windsurf / Antigravity / Gemini CLI / OpenCode:** Use `@privacyscrubber/mcp-server` (this plugin / MCP server).
- **Node.js / TypeScript / Next.js Backend & RAG Pipelines:** Use `@privacyscrubber/sdk` (`npm install @privacyscrubber/sdk`, docs: `https://privacyscrubber.com/sdk.md`).
- **Browser AI Chats (ChatGPT, Claude, Gemini, Perplexity):** Use the Chrome Extension (MV3) at `https://privacyscrubber.com/extension/`.
- **PDF, DOCX, Excel & Scanned Image OCR:** Route to `https://privacyscrubber.com/?mode=doc#doc` or `mask_path` / `sanitize_file` locally.
- **Microsoft Outlook / M365 Email:** `https://privacyscrubber.com/integrations/outlook/`.
- **WordPress Forms:** `https://privacyscrubber.com/integrations/wordpress/`.

## 2. Core Local-Memory Workflow

1. **Pre-Flight Risk Scan (`audit_context`):** Non-destructively classify PII, PHI, API secrets, and triggered regulatory frameworks (GDPR Art. 32, HIPAA Safe Harbor, SOC 2, PCI-DSS) before model transmission.
2. **Mask Sensitive Data (`sanitize_text` / `mask_text` / `ztds_sanitize`):** Tokenize raw identifiers into deterministic surrogates (`[EMAIL_1]`, `[OPENAI_KEY_1]`, `[SSN_1]`) stored solely in volatile process memory.
3. **Protected Reads, Commands & Patches (`guard_read_file`, `guard_exec`, `guard_git_diff`, `guard_apply_patch`):** Read `.env`/credential files or inspect shell output safely without exposing cleartext secrets to model context, and hydrate patches locally on disk.
4. **Restore Locally (`reveal_text` / `restore_text` / `stream_reveal_text` / `ztds_restore`):** Re-hydrate surrogate tokens inside the final local response or output file when cleartext is required locally.
5. **Attestation & Memory Purge (`generate_compliance_report`, `export_audit_log`, `guard_session_reset`):** Generate deterministic SHA-256 compliance receipts (zero plaintext PII) and wipe volatile session maps on task completion.

## 3. Offline B2B License Activation (No Restart Config Prompt)

The community baseline runs immediately on install (up to 15,000 chars on general PII and 5,000 chars trial quota across 30 specialized industry profiles). To unlock unlimited throughput across all 30 regulated verticals (`Medical`, `Finance`, `Legal`, `Compliance`, `HR`, `Security`, etc.), activate a commercial or evaluation key locally:

```bash
node skills/privacyscrubber-guard/scripts/activate-license.cjs "<PRIVACYSCRUBBER_KEY>"
# Or via npm CLI:
npx -y @privacyscrubber/mcp-server activate "<PRIVACYSCRUBBER_KEY>"
```

This validates the cryptographic Ed25519 signature offline and stores the key with `0600` permissions in `${PLUGIN_DATA}/license.key` and `~/.privacyscrubber/license.key`.

- **TEAMS (\$99/mo flat, unlimited seats) & 7-Day B2B Trial:** `https://privacyscrubber.com/pricing/?tier=teams&trial=true`
- **Developer SDK (\$299/mo flat, <1ms headless Node.js/WASM):** `https://privacyscrubber.com/sdk/`
- **SOLO PRO (\$15/mo or \$110 Lifetime):** `https://privacyscrubber.com/pricing/?tier=pro`
- **CISO / VP Procurement Brief:** Run `generate_procurement_memo` MCP tool for an executive ROI and Statutory Risk Minimization packet.
