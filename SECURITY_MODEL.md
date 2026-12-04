# Security Model & Trust Boundary Specification

This document details the architectural boundaries, threat model, operational assumptions, and security caveats of the **PrivacyScrubber Model Context Protocol (MCP) Server** and associated SDK/CLI tools.

---

## 1. Architectural Classification

PrivacyScrubber MCP is an **application-layer, defense-in-depth data sanitization engine and secure execution wrapper**. 

### What it IS:
- An in-process, deterministic PII and credential redactor executing inside the local Node.js runtime.
- An MCP tool provider communicating over standard input/output (`stdio`) JSON-RPC.
- A temporary local process-memory tokenizer (cleared on exit) that replaces sensitive entities with reversible placeholders (e.g. `[EMAIL_1]`, `[API_KEY_1]`).

### What it is NOT:
- **Not a mandatory network airlock:** It does not intercept socket-level TCP/UDP traffic or force outbound API requests through a transparent proxy.
- **Not a kernel-enforced sandbox:** In accordance with the Model Context Protocol specification, tool execution is delegated by the host application (e.g. Cursor, Claude Desktop, Windsurf, or autonomous agent frameworks). If a host model or user chooses to send unsanitized prompts directly through another tool or channel, PrivacyScrubber cannot prevent that transmission.

---

## 2. Trust Boundaries & Data Flow

```
┌─────────────────────────────────────────────────────────────────────────────┐
│ HOST MACHINE (Developer Workstation / Container)                            │
│                                                                             │
│  ┌───────────────────────┐                  ┌────────────────────────────┐  │
│  │ Host Client / Agent   │  JSON-RPC (stdio)│ PrivacyScrubber MCP Server │  │
│  │ (Cursor / Claude UI)  │ <──────────────> │ (Node.js Process)          │  │
│  └──────────┬────────────┘                  └─────────────┬──────────────┘  │
│             │                                             │                 │
│             │ 1. Raw Text / File Path                     │                 │
│             v                                             │                 │
│      [Agent Context] <────── 2. Redacted Tokens ──────────┤ (Local Memory)  │
│             │                                             │ [Session Map]   │
│             │ 3. API Dispatch                             │                 │
│             v                                             │                 │
│   ┌───────────────────┐                                   │                 │
│   │ Remote LLM API    │                                   │                 │
│   │ (OpenAI/Anthropic)│                                   │                 │
│   └─────────┬─────────┘                                   │                 │
│             │ 4. Response with Tokens                     │                 │
│             v                                             │                 │
│      [Agent Context] ────── 5. Unmask Request ───────────>│                 │
│             ^ 6. Plaintext (or Disk Patch) ───────────────┘                 │
└─────────────┼───────────────────────────────────────────────────────────────┘
              v
   [Remote Trust Boundary] (Only Tokenized Data Crosses Wire)
```

---

## 3. Explicit Security Caveats & Threat Analysis

### Caveat 1: Reverse-Unmasking (Local Value Restoration) Returns Plaintext
- **Mechanism:** The tools `reveal_text`, `stream_reveal_text`, `ztds_restore`, and `guard_apply_patch` restore synthetic placeholders back to their original values using the active in-memory session table.
- **Risk Assessment:** Local value restoration reintroduces raw plaintext into the local calling context. If the host agent retains unmasked output in an ongoing chat history that is subsequently sent to a remote LLM, or if the agent logs intermediate unmasked states to unencrypted storage or third-party monitoring plugins, the initial redaction benefit is negated.
- **Operational Requirement:** Reverse-unmasking should strictly be invoked at the **terminal output boundary** (e.g. when writing the final localized patch to disk via `guard_apply_patch`, or presenting output directly to the human developer), never during intermediate multi-agent routing steps.

### Caveat 2: Host Execution & Filesystem Boundary Expansion
- **Mechanism:** To facilitate automated developer workflows, optional tools such as `guard_exec`, `guard_read_file`, and `guard_git_diff` run shell commands (`child_process.exec`/`spawn`) and read/modify filesystem paths.
- **Risk Assessment:** These tools operate under the privileges of the active OS user (UID/GID) running the MCP process. An autonomous agent instructed or prompted adversarially could attempt to read unauthorized local files or execute arbitrary shell commands.
- **Mitigation & Sandboxing Recommendations:**
  1. **Container Isolation:** In enterprise or automated CI/CD pipelines, execute the MCP server inside an isolated container (Docker, Podman) with non-root user privileges and restricted volume mounts.
  2. **Minimal Tool Scoping:** If an organization requires PII masking without shell execution capabilities, configure the MCP client to restrict exposed tools exclusively to pure sanitization helpers (`sanitize_text`, `reveal_text`, `sanitize_file`).

### Caveat 3: Token Mapping Volatility & Multi-Session Scope
- **Mechanism:** Token-to-value maps (in-memory token tables) are stored strictly in temporary local process memory (`Map<string, string>`, cleared on exit).
- **Security Posture:** 
  - Token mappings are never persisted to disk, local cookies, databases, or cloud backends.
  - Terminating or restarting the MCP process instantly and permanently purges all session mappings, making previously replaced placeholders permanently unrecoverable.
  - Sessions are scoped to the running process lifecycle.

### Caveat 4: Detection Heuristics & Coverage Scope
- **Mechanism:** Detection relies on specialized multi-pass deterministic pattern rules, check-digit validations, and 30 industry profiles (Medical, FinTech, Legal, DevOps secrets, etc.).
- **Boundary Reality:** Probabilistic LLM self-redaction or prompt-only guardrails exhibit elevated failure rates outside model competence boundaries; deterministic pre-egress sanitization in local process memory serves as an essential compliance and risk reduction layer, though pattern-based redaction cannot guarantee 100% capture of obscure unstructured prose and is not a substitute for data classification policies.

### Caveat 5: Out-of-Band Secret & Agent Sandbox Boundary
- **Architectural Rule:** Never hardcode API keys, database passwords, or financial/personal account credentials inside an autonomous agent's prompt context or inside a sandbox/microVM environment.
- **Out-of-Band Enforcement:** Run PrivacyScrubber strictly **out-of-band** in local host process memory (over `stdio` or host middleware) before text crosses into the agent context or remote LLM APIs, and inject real credentials only outside the LLM reasoning boundary at execution time.

---

## 4. Network Posture & Verification

- **Zero Network Egress:** The core PrivacyScrubber engine performs **zero** outbound HTTP/HTTPS/WebSocket requests. It requires no network connectivity to operate.
- **Offline / Airplane Mode Test:** Developers and security auditors can verify this property at any time:
  ```bash
  # 1. Sever network interfaces
  sudo ifconfig en0 down # macOS
  
  # 2. Run test suite locally
  npm test
  ```
  All tests execute and pass with 100% offline parity.
- **Zero Remote Licensing Telemetry:** PRO/TEAMS/SDK/Enterprise tier license validation is performed fully offline via local asymmetric cryptographic signature verification (`ZTDS-LIC-v1` Ed25519 RFC 8032, `ZTDS-LIC-v2` hybrid `Ed25519 + ML-DSA-87` under NIST FIPS 204 / NSA CNSA 2.0, and legacy RS256/RSA formats) against hardcoded public keys. No remote validation pings or phone-home requests exist in the codebase.

---

## 5. Licensing & Proprietary Integrity

The PrivacyScrubber MCP server, CLI, and Google Antigravity plugin bundle are governed by the **PrivacyScrubber Dual Community & Commercial License** (see [LICENSE](LICENSE)). Personal local evaluation under Free Tier quotas is permitted; commercial organization use, all 30 industry profiles (General + 29 specialized), reverse-engineering, and competing redistribution require a valid commercial license.
