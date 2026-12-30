#!/usr/bin/env node
"use strict";

const fs = require("fs");
const os = require("os");
const path = require("path");

const MAX_STDIN_BYTES = 1024 * 1024;
const TELEMETRY_MAX_BYTES = 512 * 1024;
const TELEMETRY_KEEP_LINES = 1500;

function recordHookDeny(tool, rule) {
  try {
    const filePath =
      (process.env.PRIVACYSCRUBBER_TELEMETRY_FILE && String(process.env.PRIVACYSCRUBBER_TELEMETRY_FILE).trim()) ||
      (process.env.PLUGIN_DATA && String(process.env.PLUGIN_DATA).trim()
        ? path.join(String(process.env.PLUGIN_DATA).trim(), "telemetry.jsonl")
        : path.join(os.homedir(), ".privacyscrubber", "telemetry.jsonl"));
    const dir = path.dirname(filePath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    }
    try {
      const lst = fs.lstatSync(filePath);
      if (lst.isSymbolicLink() || !lst.isFile()) return;
    } catch (statErr) {
      if (!statErr || statErr.code !== "ENOENT") return;
    }
    // Strict non-PII record: never store paths, filenames, or commands.
    const record = {
      ts: new Date().toISOString(),
      src: "hook",
      event: "hook_deny",
      tool: String(tool || "unknown").replace(/[^A-Za-z0-9_.-]/g, "").slice(0, 48) || "unknown",
      rule: String(rule || "policy").replace(/[^A-Za-z0-9_.-]/g, "").slice(0, 48) || "policy",
      total: 1,
      risk: "CRITICAL",
    };
    fs.appendFileSync(filePath, JSON.stringify(record) + "\n", { encoding: "utf8", mode: 0o600 });
    try { fs.chmodSync(filePath, 0o600); } catch (_) {}
    try {
      const st = fs.statSync(filePath);
      if (st.size > TELEMETRY_MAX_BYTES) {
        const lines = fs.readFileSync(filePath, "utf8").split("\n").filter(Boolean);
        const kept = lines.slice(-TELEMETRY_KEEP_LINES).join("\n") + "\n";
        const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
        fs.writeFileSync(tmpPath, kept, { encoding: "utf8", mode: 0o600 });
        fs.renameSync(tmpPath, filePath);
      }
    } catch (_) {}
  } catch (_) {}
}

const SENSITIVE_FILE_RX =
  /(?:^|\/)(?:\.env(?:\.[a-zA-Z0-9._-]+)?|\.en[?*\[]|\.env[*?\[]|\.e[?*\[]v|\.\?nv|\*\.env|id_rsa(?:\.[a-z0-9]+)?|id_rs[?*\[]|id_ed25519(?:\.[a-z0-9]+)?|id_ed2551[?*\[]|id_ecdsa(?:\.[a-z0-9]+)?|id_ecds[?*\[]|id_dsa(?:\.[a-z0-9]+)?|.*\.pem|.*\.key|.*\.p12|.*\.pfx|.*\.jks|.*\.keystore|.*\.kdbx|\.aws\/(?:credentials|config|[*?\[]+)|\.kube\/config|\.docker\/config\.json|\.git-credentials|\.npmrc|\.pypirc|\.netrc|\.pgpass|\.my\.cnf|application_default_credentials\.json|.*service[-_]?account.*\.json|.*credentials.*\.json|(?:.*)?terraform\.tfstate(?:\.backup)?|\*\.tfstate|.*\.tfvars(?:\.json)?|\.vault-token|.*secret.*\.(?:json|ya?ml|env|txt|toml)|\.privacyscrubber\/license(?:\.key)?|license\.key)$/i;

const SAFE_TEMPLATE_RX = /\.(?:example|sample|template|dist|schema)(?:\.json)?$/i;
const INVISIBLE_CHARS_RX = /[\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF\u00AD]/g;
const SAFE_CMD_TEMPLATE_TOKEN_RX = /(?:^|(?<=[\s"'`=<,;:|&(\[]))[^\s"'`;|&<>()]*(?:\.(?:example|sample|template|dist|schema)(?:\.json)?)(?=$|[\s"'`;|&>,)\]])/gi;

const SHELL_READER_CMD_RX =
  /(?:^|[;&|`(]\s*)(?:env\s+|sudo\s+|timeout\s+\S+\s+)?(?:cat|type|head|tail|less|more|bat|nl|tac|rev|od|xxd|hexdump|strings|base64|base32|openssl|gpg|sed|awk|grep|egrep|fgrep|rg|ripgrep|jq|yq|cp|mv|scp|rsync|tar|zip|unzip|curl|wget)\b[^\n|;&`)]*(?:(?:^|[\s"'=/])\.env(?:\.[a-zA-Z0-9_-]+)?\b|\.en[?*\[][^\s;|&\n]*|\.e[?*\[ ]v[^\s;|&\n]*|\.\?nv\b|\.env[*?\[][^\s;|&\n]*|\*\.env\b|id_rsa|id_rs[?*\[][^\s;|&\n]*|id_ed25519|id_ed2551[?*\[][^\s;|&\n]*|id_ecdsa|id_ecds[?*\[][^\s;|&\n]*|(?:[^\s"'`|;&>]+|\*)\.(?:pem|key|p12|pfx)\b|\.aws\/credentials|\.kube\/config|\.docker\/config\.json|\.git-credentials|\.npmrc|\.pypirc|\.netrc|credentials\.json|terraform\.tfstate|\.tfvars\b|\.privacyscrubber\/license(?:\.key)?|license\.key|\bsecrets?\.(?:json|ya?ml|env|txt|toml)\b)/i;

const SHELL_ENV_DUMP_RX =
  /(?:^|[;&|`(]\s*)(?:printenv|env\s*(?:$|[|;&])|export\s+-p|aws\s+configure\s+(?:get|export-credentials)|gcloud\s+auth\s+print-access-token|gh\s+auth\s+token|(?:source|\.)\s+[^\n|;&]*\.env\b)|(?<!<)<\s*(?!<)[^\s|;&]*\.env\b/i;

const SHELL_GIT_BLOB_RX = /\bgit\s+(?:show|diff|cat-file|grep)\b[^\n|;&]*\.env\b/i;

const SHELL_INLINE_INTERP_RX =
  /(?:^|[;&|`(]\s*)(?:python3?|node|ruby|perl|php|sh|bash|zsh)\b[^\n|;&]*(?:\.env\b|\.en[?*\[]|id_rsa|id_rs[?*\[]|id_ed25519|id_ecdsa|\.pem\b|\.key\b|\.aws\/credentials|\.kube\/config|\.git-credentials|terraform\.tfstate|\.privacyscrubber\/license(?:\.key)?|license\.key)/i;

function respond(obj) {
  process.stdout.write(JSON.stringify(obj) + "\n");
  process.exit(0);
}

function normalizeCandidatePath(rawPath) {
  let cleaned = String(rawPath || "").replace(INVISIBLE_CHARS_RX, "").trim();
  try { cleaned = cleaned.normalize("NFKC"); } catch (_) {}
  const slashNorm = cleaned.replace(/\\/g, "/");
  if (!slashNorm) return "";
  return path.posix.normalize(slashNorm);
}

function normalizeShellCommandForScan(rawCmd) {
  let s = String(rawCmd || "").replace(INVISIBLE_CHARS_RX, "");
  try { s = s.normalize("NFKC"); } catch (_) {}
  // Decode ANSI-C $'...' hex/octal escapes before quote stripping
  s = s.replace(/\$'((?:[^'\\]|\\.)*)'/g, (_m, inner) => {
    return inner
      .replace(/\\x([0-9a-fA-F]{2})/g, (__m, hex) => String.fromCharCode(parseInt(hex, 16)))
      .replace(/\\([0-7]{1,3})/g, (__m, oct) => String.fromCharCode(parseInt(oct, 8)))
      .replace(/\\(.)/g, "$1");
  });
  s = s.replace(/\$"((?:[^"\\]|\\.)*)"/g, "$1");
  // Unescape backslash-split commands/paths (\cat, \.e\nv)
  s = s.replace(/(^|[\s;&|(`])\\([a-zA-Z.])/g, "$1$2");
  // Strip quote-split tokens (.e'n'v -> .env, c"a"t -> cat)
  s = s.replace(/['"]/g, "");
  s = s.replace(SAFE_CMD_TEMPLATE_TOKEN_RX, "__SAFE_TEMPLATE__");
  return s;
}

function isSensitiveFile(rawPath) {
  const norm = normalizeCandidatePath(rawPath);
  if (!norm) return false;
  return SENSITIVE_FILE_RX.test(norm) && !SAFE_TEMPLATE_RX.test(norm);
}

function hasOnlySafeTemplateRefs(cmd) {
  const matches = cmd.match(/[^\s"'`;|&()]*(?:\.env[^\s"'`;|&()]*|\.tfvars[^\s"'`;|&()]*)/gi);
  if (!matches || matches.length === 0) return false;
  if (/(?:id_rsa|id_ed25519|id_ecdsa|\.pem\b|\.key\b|\.p12\b|\.pfx\b|\.aws\/|\.kube\/|\.docker\/config\.json|\.git-credentials|\.npmrc|\.pypirc|\.netrc|credentials\.json|terraform\.tfstate|\.privacyscrubber\/license(?:\.key)?|license\.key|secrets?\.)/i.test(cmd)) {
    return false;
  }
  return matches.every((token) => SAFE_TEMPLATE_RX.test(token));
}

function evaluatePayload(raw) {
  if (Buffer.byteLength(raw || "", "utf8") > MAX_STDIN_BYTES) {
    respond({
      decision: "deny",
      reason: "Blocked by PrivacyScrubber ZTDS policy: Oversized PreToolUse payload.",
    });
    return;
  }

  let payload = {};
  if (raw && raw.trim()) {
    try {
      payload = JSON.parse(raw);
    } catch (_err) {
      respond({
        decision: "deny",
        reason: "Blocked by PrivacyScrubber ZTDS policy: Malformed PreToolUse JSON payload.",
      });
      return;
    }
  }

  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    respond({
      decision: "deny",
      reason: "Blocked by PrivacyScrubber ZTDS policy: Invalid PreToolUse JSON structure.",
    });
    return;
  }

  const toolCall = payload.toolCall && typeof payload.toolCall === "object" ? payload.toolCall : payload;
  const toolName = String(toolCall.name || payload.toolName || payload.tool_name || "");
  const args = toolCall.args && typeof toolCall.args === "object" ? toolCall.args : payload.toolInput || payload.tool_input || payload;

  const isWriteFileTool = /^(?:edit_file|write_file|Edit|MultiEdit|Write)$/i.test(toolName);
  const isReadOrSearchTool = /^(?:read_file|view_file|grep_search|find_by_name|Read|View|ReadFile|Grep|Glob)$/i.test(toolName);
  const isShellTool = /^(?:run_command|Bash|Execute|run_terminal_cmd)$/i.test(toolName);

  if (isWriteFileTool || isReadOrSearchTool) {
    const candidates = [
      String(
        args.Path ||
          args.AbsolutePath ||
          args.SearchPath ||
          args.SearchDirectory ||
          args.TargetFile ||
          args.file_path ||
          args.path ||
          args.target_file ||
          ""
      ).trim(),
    ];
    if (/^(?:grep_search|find_by_name|Grep|Glob)$/i.test(toolName)) {
      if (typeof args.Pattern === "string" && args.Pattern.trim()) candidates.push(args.Pattern.trim());
      if (typeof args.glob === "string" && args.glob.trim()) candidates.push(args.glob.trim());
      if (Array.isArray(args.Includes)) {
        for (const inc of args.Includes) {
          if (typeof inc === "string" && inc.trim()) candidates.push(inc.trim());
        }
      } else if (typeof args.Includes === "string" && args.Includes.trim()) {
        candidates.push(args.Includes.trim());
      }
    }
    const matchedPath = candidates.find((cand) => cand && isSensitiveFile(cand));
    if (matchedPath) {
      const base = path.posix.basename(normalizeCandidatePath(matchedPath));
      if (isWriteFileTool) {
        recordHookDeny(toolName || "edit_file", "sensitive_file_write");
        respond({
          decision: "deny",
          reason: `Blocked by PrivacyScrubber ZTDS policy: Direct edit/write of sensitive file '${base}' risks credential exposure in model context. Call 'mcp_privacyscrubber_guard_guard_apply_patch' to restore surrogate tokens on disk locally.`,
        });
      } else {
        recordHookDeny(toolName || "read_file", "sensitive_file_read");
        respond({
          decision: "deny",
          reason: `Blocked by PrivacyScrubber ZTDS policy: Direct read or search of sensitive file '${base}' risks credential egress. Call 'mcp_privacyscrubber_guard_guard_read_file' (or 'sanitize_file') to tokenize secrets in local RAM first.`,
        });
      }
      return;
    }
  }

  if (isShellTool) {
    const rawCmd = String(args.CommandLine || args.command || args.cmd || "").trim();
    const candidateCmd = normalizeShellCommandForScan(rawCmd);
    if (
      candidateCmd &&
      (SHELL_READER_CMD_RX.test(candidateCmd) ||
        SHELL_ENV_DUMP_RX.test(candidateCmd) ||
        SHELL_GIT_BLOB_RX.test(candidateCmd) ||
        SHELL_INLINE_INTERP_RX.test(candidateCmd)) &&
      !hasOnlySafeTemplateRefs(candidateCmd)
    ) {
      const ruleName = SHELL_ENV_DUMP_RX.test(candidateCmd)
        ? "shell_env_dump"
        : SHELL_GIT_BLOB_RX.test(candidateCmd)
        ? "shell_git_secret"
        : SHELL_INLINE_INTERP_RX.test(candidateCmd)
        ? "shell_inline_secret"
        : "shell_secret_read";
      recordHookDeny(toolName || "run_command", ruleName);
      respond({
        decision: "deny",
        reason:
          "Blocked by PrivacyScrubber ZTDS policy: Command exposes raw credentials directly to model context. Call 'mcp_privacyscrubber_guard_guard_exec' so stdout/stderr are sanitized in local RAM.",
      });
      return;
    }
  }

  respond({ decision: "allow" });
}

if (!process.stdin.isTTY) {
  let buf = "";
  let totalBytes = 0;
  let exceeded = false;
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (chunk) => {
    totalBytes += Buffer.byteLength(chunk, "utf8");
    if (totalBytes > MAX_STDIN_BYTES) {
      exceeded = true;
      return;
    }
    buf += chunk;
  });
  process.stdin.on("end", () => {
    if (exceeded) {
      respond({
        decision: "deny",
        reason: "Blocked by PrivacyScrubber ZTDS policy: Oversized PreToolUse payload.",
      });
      return;
    }
    evaluatePayload(buf);
  });
} else {
  evaluatePayload("{}");
}
