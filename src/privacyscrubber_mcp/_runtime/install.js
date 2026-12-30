#!/usr/bin/env node

/**
 * PrivacyScrubber MCP Server Universal Auto-Configurator & Installer
 * Supports: Claude Desktop, Cursor (Global & Workspace), Windsurf, Cline / Roo-Code,
 * Claude Code CLI, VS Code Native MCP, Zed IDE, Google Antigravity, OpenAI Codex CLI
 * 
 * Safely merges 'privacyscrubber' into client configs without corrupting or deleting existing tools.
 */

import fs from 'fs';
import path from 'path';
import os from 'os';
import { execFileSync, spawn } from 'child_process';
import { createRequire } from 'module';
import { fileURLToPath } from 'url';

const __installFilename = fileURLToPath(import.meta.url);
const __installDirname = path.dirname(__installFilename);
const requireCjs = createRequire(import.meta.url);
const mcpShared = requireCjs('./mcp-shared.cjs');
const {
  FREE_TIER_DAILY_LIMIT,
  FREE_INDUSTRY_CHAR_LIMIT,
  EVAL_TIER_DAILY_LIMIT,
  LICENSE_ENV_NAMES,
  resolveHomeDir,
  getCanonicalLicenseFilePath,
  writeRegularFileNoFollowSync,
  writeLicenseFileAtomic,
  removeLicenseFiles,
  evaluateLicenseStatus,
  getUsageFilePath,
  readUsageStateFromDisk,
  formatMcpUpsell
} = mcpShared;

function loadLicenseManager() {
  try {
    return requireCjs(path.join(__installDirname, 'ps-license-manager.cjs'));
  } catch (_) {
    try {
      return requireCjs(path.join(__installDirname, 'ps-license-manager.js'));
    } catch (__) {
      return null;
    }
  }
}

const PKG_VERSION = (() => {
  try {
    return requireCjs('./package.json').version || 'unknown';
  } catch (_) {
    return 'unknown';
  }
})();

// Minimum Node.js major for the MCP server (all tools + ZTDS-LIC-v1). Node 24+ is only
// needed to verify ZTDS-LIC-v2 hybrid post-quantum license keys. Keep in sync with package.json engines.
export const MIN_NODE_MAJOR = 20;
export const PQC_LICENSE_NODE_MAJOR = 24;

const STANDARD_BIN_DIRS = ['/usr/local/bin', '/opt/homebrew/bin', '/usr/bin', '/bin', '/usr/sbin', '/sbin'];

// Targets that live inside a project folder (often committed to git): keep the portable bare `npx`.
const PORTABLE_TARGET_IDS = new Set(['cursor-workspace', 'claude-code-project', 'codex-project', 'vscode']);
// Desktop GUI apps that do not inherit the login-shell PATH (nvm/Volta/Homebrew node is invisible to them).
const GUI_TARGET_IDS = new Set(['claude', 'cursor', 'cursor-storage', 'windsurf', 'cline', 'roo', 'zed', 'antigravity']);
// Coding-agent IDEs/CLIs that benefit from --toolset=agent when rules or hooks are installed.
const CODING_AGENT_TARGET_IDS = new Set([
  'cursor', 'cursor-storage', 'cursor-workspace',
  'claude-code', 'claude-code-project',
  'vscode',
  'codex', 'codex-project',
  'windsurf', 'cline', 'roo', 'zed',
  'antigravity', 'gemini-cli', 'opencode'
]);

function isExecutableFile(p) {
  try {
    const st = fs.statSync(p);
    if (!st.isFile()) return false;
    if (process.platform === 'win32') return true;
    fs.accessSync(p, fs.constants.X_OK);
    return true;
  } catch (_) {
    return false;
  }
}

function compareNodeVersionDirsDesc(a, b) {
  const pa = a.replace(/^v/, '').split('.').map(n => parseInt(n, 10) || 0);
  const pb = b.replace(/^v/, '').split('.').map(n => parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i++) {
    if ((pa[i] || 0) !== (pb[i] || 0)) return (pb[i] || 0) - (pa[i] || 0);
  }
  return 0;
}

export function findOnPath(cmd, envPath = process.env.PATH || '') {
  if (!cmd) return null;
  if (path.isAbsolute(cmd)) return isExecutableFile(cmd) ? cmd : null;
  const exts = process.platform === 'win32' ? ['', '.cmd', '.exe', '.bat'] : [''];
  for (const dir of String(envPath).split(path.delimiter).filter(Boolean)) {
    for (const ext of exts) {
      const candidate = path.join(dir, cmd + ext);
      if (isExecutableFile(candidate)) return candidate;
    }
  }
  return null;
}

// Resolve an absolute npx so GUI apps (Claude Desktop, Cursor, Windsurf...) can start the server
// even when Node comes from nvm, Volta or Homebrew. Order: Volta shim (if running under Volta),
// npx next to the running node (process.execPath), nvm (newest), Homebrew, /usr/local, /usr/bin.
export function resolveNpxBinary({ execPath = process.execPath, home = os.homedir(), platform = process.platform, env = process.env } = {}) {
  if (platform === 'win32') {
    // Windows GUI apps inherit the system PATH and spawning .cmd shims by absolute path needs a shell.
    return { command: 'npx', nodeDir: null, resolved: false };
  }
  const candidates = [];
  const voltaShim = path.join(env.VOLTA_HOME || path.join(home, '.volta'), 'bin', 'npx');
  if (execPath && execPath.includes(`${path.sep}.volta${path.sep}`)) candidates.push(voltaShim);
  if (execPath) candidates.push(path.join(path.dirname(execPath), 'npx'));
  candidates.push(voltaShim);
  const nvmDir = env.NVM_DIR || path.join(home, '.nvm');
  try {
    const versions = fs.readdirSync(path.join(nvmDir, 'versions', 'node')).filter(v => /^v\d+/.test(v)).sort(compareNodeVersionDirsDesc);
    for (const v of versions) {
      if ((parseInt(v.replace(/^v/, ''), 10) || 0) >= MIN_NODE_MAJOR) candidates.push(path.join(nvmDir, 'versions', 'node', v, 'bin', 'npx'));
    }
  } catch (_) {}
  candidates.push('/opt/homebrew/bin/npx', '/usr/local/bin/npx', '/usr/bin/npx');
  for (const c of candidates) {
    if (isExecutableFile(c)) return { command: c, nodeDir: path.dirname(c), resolved: true };
  }
  return { command: 'npx', nodeDir: null, resolved: false };
}

// Build the config entry for one target: absolute npx for per-user configs, PATH env for GUI apps
// (npx is a `#!/usr/bin/env node` script, so node's folder must be on PATH), bare npx for project files.
export function buildTargetSnippet(target, resolution = resolveNpxBinary(), { workspaceAgentToolset = false, useAgentToolset = false } = {}) {
  const base = target.snippet || MCP_CONFIG_SNIPPET;
  const shouldAddAgentToolset =
    (workspaceAgentToolset && PORTABLE_TARGET_IDS.has(target.id)) ||
    (useAgentToolset && CODING_AGENT_TARGET_IDS.has(target.id));

  if (target.format === 'opencode-json' || Array.isArray(base.command)) {
    const cmdArr = Array.isArray(base.command) ? [...base.command] : ['npx', '-y', '@privacyscrubber/mcp-server'];
    if (shouldAddAgentToolset && !cmdArr.some(a => String(a).startsWith('--toolset'))) {
      cmdArr.push('--toolset=agent');
    }
    if (!PORTABLE_TARGET_IDS.has(target.id) && resolution && resolution.resolved) {
      cmdArr[0] = resolution.command;
    }
    return { ...base, command: cmdArr };
  }

  const baseArgs = Array.isArray(base.args) ? [...base.args] : ['-y', '@privacyscrubber/mcp-server'];
  if (shouldAddAgentToolset && !baseArgs.some(a => String(a).startsWith('--toolset'))) {
    baseArgs.push('--toolset=agent');
  }
  const snippet = { ...base, args: baseArgs };
  if (PORTABLE_TARGET_IDS.has(target.id) || !resolution || !resolution.resolved) {
    return snippet;
  }
  snippet.command = resolution.command;
  if (GUI_TARGET_IDS.has(target.id) && target.format !== 'toml' && resolution.nodeDir) {
    const dirs = [resolution.nodeDir, ...STANDARD_BIN_DIRS].filter((d, i, arr) => arr.indexOf(d) === i);
    snippet.env = { ...(base.env || {}), PATH: dirs.join(path.delimiter) };
  }
  return snippet;
}

function isClaudeCodeInstalled(home) {
  return fs.existsSync(path.join(home, '.claude.json')) || fs.existsSync(path.join(home, '.claude')) || Boolean(findOnPath('claude'));
}

function isCodexInstalled(home) {
  const codexHome = process.env.CODEX_HOME || path.join(home, '.codex');
  return fs.existsSync(path.join(codexHome, 'config.toml')) || fs.existsSync(codexHome) || Boolean(findOnPath('codex'));
}

function isGeminiCliInstalled(home) {
  return fs.existsSync(path.join(home, '.gemini', 'settings.json')) || Boolean(findOnPath('gemini'));
}

function isOpenCodeInstalled(home) {
  return fs.existsSync(path.join(home, '.config', 'opencode', 'opencode.json')) || Boolean(findOnPath('opencode'));
}

function readTodayUsageCount() {
  const today = new Date().toISOString().split('T')[0];
  const state = readUsageStateFromDisk(getUsageFilePath(), today, { checkWritable: false });
  return state.ok ? state.count : null;
}

// Feedback / uninstall survey links carry only the version and today's call count (no PII, no key).
export function buildFeedbackUrl({ mode = null, reason = null, count = readTodayUsageCount(), version = PKG_VERSION } = {}) {
  return mcpShared.buildFeedbackUrl({ mode, reason, count, version });
}

const MCP_CONFIG_SNIPPET = {
  command: "npx",
  args: ["-y", "@privacyscrubber/mcp-server"]
};

export function getSupportedTargets(customWorkspaceDir = null) {
  const home = resolveHomeDir(process.env) || os.homedir();
  const platform = process.platform;
  const targets = [];

  // 1. Claude Desktop
  let claudePath = '';
  if (platform === 'darwin') {
    claudePath = path.join(home, 'Library', 'Application Support', 'Claude', 'claude_desktop_config.json');
  } else if (platform === 'win32') {
    claudePath = path.join(process.env.APPDATA || path.join(home, 'AppData', 'Roaming'), 'Claude', 'claude_desktop_config.json');
  } else {
    claudePath = path.join(home, '.config', 'Claude', 'claude_desktop_config.json');
  }
  targets.push({
    id: 'claude',
    name: 'Claude Desktop',
    path: claudePath,
    autoCreate: fs.existsSync(path.dirname(claudePath))
  });

  // 2. Cursor Global (~/.cursor/mcp.json)
  const cursorGlobalHome = path.join(home, '.cursor', 'mcp.json');
  targets.push({
    id: 'cursor',
    name: 'Cursor (Global ~/.cursor/mcp.json)',
    path: cursorGlobalHome,
    autoCreate: fs.existsSync(path.dirname(cursorGlobalHome))
  });

  // 3. Cursor Global Storage (Application Support / AppData)
  let cursorStoragePath = '';
  if (platform === 'darwin') {
    cursorStoragePath = path.join(home, 'Library', 'Application Support', 'Cursor', 'User', 'globalStorage', 'cursor.mcp', 'mcp.json');
  } else if (platform === 'win32') {
    cursorStoragePath = path.join(process.env.APPDATA || path.join(home, 'AppData', 'Roaming'), 'Cursor', 'User', 'globalStorage', 'cursor.mcp', 'mcp.json');
  } else {
    cursorStoragePath = path.join(home, '.config', 'Cursor', 'User', 'globalStorage', 'cursor.mcp', 'mcp.json');
  }
  targets.push({
    id: 'cursor-storage',
    name: 'Cursor (App Storage)',
    path: cursorStoragePath,
    autoCreate: false
  });

  // 4. Cursor Workspace (if .cursor dir or project exists in cwd)
  const cwd = customWorkspaceDir || process.cwd();
  const cursorWorkspacePath = path.join(cwd, '.cursor', 'mcp.json');
  targets.push({
    id: 'cursor-workspace',
    name: `Cursor (Workspace: ${path.basename(cwd)}/.cursor/mcp.json)`,
    path: cursorWorkspacePath,
    autoCreate: fs.existsSync(path.join(cwd, '.cursor'))
  });

  // 5. Windsurf (~/.codeium/windsurf/mcp_config.json)
  const windsurfPath = path.join(
    platform === 'win32' ? (process.env.USERPROFILE || home) : home,
    '.codeium',
    'windsurf',
    'mcp_config.json'
  );
  targets.push({
    id: 'windsurf',
    name: 'Windsurf (Codeium)',
    path: windsurfPath,
    autoCreate: false
  });

  // 6. Cline (VS Code Extension)
  let clinePath = '';
  if (platform === 'darwin') {
    clinePath = path.join(home, 'Library', 'Application Support', 'Code', 'User', 'globalStorage', 'saoudrizwan.claude-dev', 'settings', 'cline_mcp_settings.json');
  } else if (platform === 'win32') {
    clinePath = path.join(process.env.APPDATA || path.join(home, 'AppData', 'Roaming'), 'Code', 'User', 'globalStorage', 'saoudrizwan.claude-dev', 'settings', 'cline_mcp_settings.json');
  } else {
    clinePath = path.join(home, '.config', 'Code', 'User', 'globalStorage', 'saoudrizwan.claude-dev', 'settings', 'cline_mcp_settings.json');
  }
  targets.push({
    id: 'cline',
    name: 'Cline (VS Code)',
    path: clinePath,
    serverKey: 'mcpServers',
    snippet: MCP_CONFIG_SNIPPET,
    autoCreate: false
  });

  // 7. Roo-Code (VS Code Extension)
  let rooPath = '';
  if (platform === 'darwin') {
    rooPath = path.join(home, 'Library', 'Application Support', 'Code', 'User', 'globalStorage', 'rooveterinaryinc.roo-cline', 'settings', 'cline_mcp_settings.json');
  } else if (platform === 'win32') {
    rooPath = path.join(process.env.APPDATA || path.join(home, 'AppData', 'Roaming'), 'Code', 'User', 'globalStorage', 'rooveterinaryinc.roo-cline', 'settings', 'cline_mcp_settings.json');
  } else {
    rooPath = path.join(home, '.config', 'Code', 'User', 'globalStorage', 'rooveterinaryinc.roo-cline', 'settings', 'cline_mcp_settings.json');
  }
  targets.push({
    id: 'roo',
    name: 'Roo-Code (VS Code)',
    path: rooPath,
    serverKey: 'mcpServers',
    snippet: MCP_CONFIG_SNIPPET,
    autoCreate: false
  });

  // 8. Claude Code CLI (~/.claude.json)
  const claudeCodeHome = path.join(home, '.claude.json');
  targets.push({
    id: 'claude-code',
    name: 'Claude Code CLI (~/.claude.json)',
    path: claudeCodeHome,
    serverKey: 'mcpServers',
    snippet: MCP_CONFIG_SNIPPET,
    autoCreate: false,
    // Never create ~/.claude.json unless Claude Code is actually installed.
    detect: () => isClaudeCodeInstalled(home)
  });

  // 9. Claude Code Project (.mcp.json in workspace)
  const claudeCodeProject = path.join(cwd, '.mcp.json');
  targets.push({
    id: 'claude-code-project',
    name: `Claude Code Project (${path.basename(cwd)}/.mcp.json)`,
    path: claudeCodeProject,
    serverKey: 'mcpServers',
    snippet: MCP_CONFIG_SNIPPET,
    autoCreate: fs.existsSync(claudeCodeProject),
    // Only update an existing ./.mcp.json (or when targeted explicitly); never drop one into an arbitrary folder.
    detect: () => fs.existsSync(claudeCodeProject)
  });

  // 10. VS Code Official Native MCP (.vscode/mcp.json)
  const vscodeNativePath = path.join(cwd, '.vscode', 'mcp.json');
  targets.push({
    id: 'vscode',
    name: `VS Code Native MCP (${path.basename(cwd)}/.vscode/mcp.json)`,
    path: vscodeNativePath,
    serverKey: 'servers',
    snippet: {
      type: "stdio",
      command: "npx",
      args: ["-y", "@privacyscrubber/mcp-server"]
    },
    autoCreate: fs.existsSync(path.join(cwd, '.vscode'))
  });

  // 11. Zed IDE (settings.json)
  let zedPath = '';
  if (platform === 'win32') {
    zedPath = path.join(process.env.APPDATA || path.join(home, 'AppData', 'Roaming'), 'Zed', 'settings.json');
  } else {
    zedPath = path.join(home, '.config', 'zed', 'settings.json');
  }
  targets.push({
    id: 'zed',
    name: 'Zed IDE (settings.json)',
    path: zedPath,
    serverKey: 'context_servers',
    snippet: {
      command: "npx",
      args: ["-y", "@privacyscrubber/mcp-server"]
    },
    autoCreate: false
  });

  // 12. Google Antigravity Plugin (canonical: plugins/privacyscrubber; legacy fallback: plugins/ztds-guard)
  const agyPrimaryPath = path.join(home, '.gemini', 'config', 'plugins', 'privacyscrubber', 'mcp_config.json');
  const agyLegacyPath = path.join(home, '.gemini', 'config', 'plugins', 'ztds-guard', 'mcp_config.json');
  const useAgyLegacy = !fs.existsSync(agyPrimaryPath) && fs.existsSync(agyLegacyPath);
  targets.push({
    id: 'antigravity',
    name: useAgyLegacy ? 'Google Antigravity (ztds-guard legacy)' : 'Google Antigravity (privacyscrubber)',
    path: useAgyLegacy ? agyLegacyPath : agyPrimaryPath,
    serverKey: 'mcpServers',
    entryName: useAgyLegacy ? 'ztds' : 'guard',
    snippet: MCP_CONFIG_SNIPPET,
    autoCreate: false
  });

  // 13. OpenAI Codex CLI (~/.codex/config.toml)
  const codexHome = process.env.CODEX_HOME || path.join(home, '.codex');
  targets.push({
    id: 'codex',
    name: 'OpenAI Codex CLI (~/.codex/config.toml)',
    path: path.join(codexHome, 'config.toml'),
    format: 'toml',
    serverKey: 'mcp_servers',
    entryName: 'privacyscrubber',
    snippet: MCP_CONFIG_SNIPPET,
    autoCreate: false,
    detect: () => isCodexInstalled(home)
  });

  // 14. OpenAI Codex Project (.codex/config.toml in workspace)
  const codexProjectConfig = path.join(cwd, '.codex', 'config.toml');
  targets.push({
    id: 'codex-project',
    name: `OpenAI Codex Project (${path.basename(cwd)}/.codex/config.toml)`,
    path: codexProjectConfig,
    format: 'toml',
    serverKey: 'mcp_servers',
    entryName: 'privacyscrubber',
    snippet: MCP_CONFIG_SNIPPET,
    autoCreate: fs.existsSync(path.join(cwd, '.codex')),
    detect: () => fs.existsSync(codexProjectConfig)
  });

  // 15. Gemini CLI (~/.gemini/settings.json)
  targets.push({
    id: 'gemini-cli',
    name: 'Gemini CLI (~/.gemini/settings.json)',
    path: path.join(home, '.gemini', 'settings.json'),
    serverKey: 'mcpServers',
    snippet: MCP_CONFIG_SNIPPET,
    autoCreate: false,
    detect: () => isGeminiCliInstalled(home)
  });

  // 16. OpenCode (~/.config/opencode/opencode.json)
  targets.push({
    id: 'opencode',
    name: 'OpenCode (~/.config/opencode/opencode.json)',
    path: path.join(home, '.config', 'opencode', 'opencode.json'),
    serverKey: 'mcp',
    format: 'opencode-json',
    snippet: {
      type: 'local',
      command: ['npx', '-y', '@privacyscrubber/mcp-server'],
      enabled: true
    },
    autoCreate: false,
    detect: () => isOpenCodeInstalled(home)
  });

  return targets;
}

export function parseArgs(rawArgs = process.argv.slice(2)) {
  const options = {
    dryRun: false,
    remove: false,
    all: false,
    workspace: false,
    rules: false,
    hooks: false,
    targets: [],
    help: false
  };

  for (const arg of rawArgs) {
    if (arg === '--dry-run') options.dryRun = true;
    else if (arg === '--remove' || arg === '--uninstall') options.remove = true;
    else if (arg === '--all') options.all = true;
    else if (arg === '--rules') options.rules = true;
    else if (arg === '--hooks') options.hooks = true;
    else if (arg === '--claude') options.targets.push('claude');
    else if (arg === '--claude-code') options.targets.push('claude-code');
    else if (arg === '--cursor') options.targets.push('cursor', 'cursor-storage', 'cursor-workspace');
    else if (arg === '--vscode') options.targets.push('vscode');
    else if (arg === '--zed') options.targets.push('zed');
    else if (arg === '--antigravity') options.targets.push('antigravity');
    else if (arg === '--codex') options.targets.push('codex');
    else if (arg === '--gemini' || arg === '--gemini-cli') options.targets.push('gemini-cli');
    else if (arg === '--opencode') options.targets.push('opencode');
    else if (arg === '--windsurf') options.targets.push('windsurf');
    else if (arg === '--cline') options.targets.push('cline', 'roo');
    else if (arg === '--workspace') {
      options.workspace = true;
      options.targets.push('cursor-workspace', 'claude-code-project', 'codex-project', 'vscode');
      options.rules = true;
      options.hooks = true;
    }
    else if (arg === '--help' || arg === '-h') options.help = true;
  }

  return options;
}

export function safeMergeCodexTomlConfig(filePath, snippet = MCP_CONFIG_SNIPPET, remove = false, entryName = 'privacyscrubber') {
  const entry = entryName || 'privacyscrubber';
  const fileExisted = fs.existsSync(filePath);
  const existingContent = fileExisted ? fs.readFileSync(filePath, 'utf8') : '';

  const cmdStr = JSON.stringify((snippet && snippet.command) || 'npx');
  const argsArr = Array.isArray(snippet && snippet.args) ? snippet.args : ['-y', '@privacyscrubber/mcp-server'];
  const argsStr = `[${argsArr.map(a => JSON.stringify(String(a))).join(', ')}]`;
  const blockLines = [
    `[mcp_servers.${entry}]`,
    `command = ${cmdStr}`,
    `args = ${argsStr}`
  ];

  const lines = existingContent.length > 0 ? existingContent.replace(/\r\n/g, '\n').split('\n') : [];
  if (lines.length > 0 && lines[lines.length - 1] === '') {
    lines.pop();
  }

  const headerRx = /^\s*\[\[?\s*([^\[\]]+?)\s*\]\]?\s*(?:#.*)?$/;
  const normalizeHeader = (raw) => raw.replace(/\s*\.\s*/g, '.').replace(/["']/g, '');
  const targetExact = `mcp_servers.${entry}`;
  const targetSubPrefix = `mcp_servers.${entry}.`;

  let inMultilineQuote = null;
  const sections = [];
  let current = { header: null, lines: [] };

  for (const line of lines) {
    let matchedHeader = null;
    if (!inMultilineQuote) {
      const m = line.match(headerRx);
      if (m) {
        matchedHeader = normalizeHeader(m[1]);
      }
    }
    const tripleDouble = (line.match(/"""/g) || []).length;
    const tripleSingle = (line.match(/'''/g) || []).length;
    if (inMultilineQuote === '"""' && tripleDouble % 2 === 1) inMultilineQuote = null;
    else if (inMultilineQuote === "'''" && tripleSingle % 2 === 1) inMultilineQuote = null;
    else if (!inMultilineQuote && tripleDouble % 2 === 1) inMultilineQuote = '"""';
    else if (!inMultilineQuote && tripleSingle % 2 === 1) inMultilineQuote = "'''";

    if (matchedHeader !== null) {
      sections.push(current);
      current = { header: matchedHeader, lines: [line] };
    } else {
      current.lines.push(line);
    }
  }
  sections.push(current);

  let finalSections = [];
  let modified = false;

  if (remove) {
    let removedAny = false;
    for (const sec of sections) {
      if (sec.header === targetExact || (sec.header && sec.header.startsWith(targetSubPrefix))) {
        removedAny = true;
        continue;
      }
      finalSections.push(sec);
    }
    if (!removedAny) {
      return { success: true, modified: false, message: `${entry} was not present` };
    }
    modified = true;
  } else {
    let replacedExact = false;
    for (const sec of sections) {
      if (sec.header === targetExact) {
        if (!replacedExact) {
          const hadTrailingBlank = sec.lines.length > 0 && sec.lines[sec.lines.length - 1].trim() === '';
          finalSections.push({ header: targetExact, lines: hadTrailingBlank ? [...blockLines, ''] : [...blockLines] });
          replacedExact = true;
        }
        modified = true;
        continue;
      }
      finalSections.push(sec);
    }
    if (!replacedExact) {
      const last = finalSections[finalSections.length - 1];
      if (last && last.lines.length > 0 && last.lines[last.lines.length - 1].trim() !== '') {
        last.lines.push('');
      }
      finalSections.push({ header: targetExact, lines: [...blockLines] });
      modified = true;
    }
  }

  let outLines = [];
  for (let i = 0; i < finalSections.length; i++) {
    const secLines = finalSections[i].lines;
    if (secLines.length === 0) continue;
    if (outLines.length > 0 && outLines[outLines.length - 1].trim() !== '' && secLines[0].trim() !== '') {
      outLines.push('');
    }
    outLines.push(...secLines);
  }

  // Trim leading/trailing blank lines and collapse consecutive blank lines
  const collapsed = [];
  for (const l of outLines) {
    if (l.trim() === '') {
      if (collapsed.length === 0 || collapsed[collapsed.length - 1].trim() === '') continue;
    }
    collapsed.push(l);
  }
  while (collapsed.length > 0 && collapsed[collapsed.length - 1].trim() === '') {
    collapsed.pop();
  }

  const updatedToml = collapsed.length > 0 ? collapsed.join('\n') + '\n' : '';
  const serverNames = new Set();
  for (const l of collapsed) {
    const m = l.match(headerRx);
    if (m) {
      const hdr = normalizeHeader(m[1]);
      const srvMatch = hdr.match(/^mcp_servers\.([^.\s]+)(?:\.|$)/);
      if (srvMatch) serverNames.add(srvMatch[1]);
    }
  }

  return {
    success: true,
    modified,
    fileExisted,
    updatedToml,
    serverCount: serverNames.size
  };
}

export function safeMergeMcpConfig(filePath, snippet = MCP_CONFIG_SNIPPET, remove = false, serverKey = 'mcpServers', entryName = 'privacyscrubber') {
  let existingContent = '';
  let configObj = {};
  const fileExisted = fs.existsSync(filePath);

  if (fileExisted) {
    existingContent = fs.readFileSync(filePath, 'utf8');
    if (existingContent.trim()) {
      try {
        configObj = JSON.parse(existingContent);
      } catch (e) {
        // Backup corrupt file before modifying
        const bakPath = `${filePath}.bak.${Date.now()}`;
        fs.writeFileSync(bakPath, existingContent, 'utf8');
        return {
          success: false,
          error: `Existing JSON was invalid (${e.message}). Created backup: ${bakPath}`
        };
      }
    }
  }

  if (typeof configObj !== 'object' || configObj === null || Array.isArray(configObj)) {
    configObj = {};
  }

  const key = serverKey || 'mcpServers';
  const entry = entryName || 'privacyscrubber';

  if (!configObj[key] || typeof configObj[key] !== 'object' || Array.isArray(configObj[key])) {
    configObj[key] = {};
  }

  if (remove) {
    if (configObj[key][entry]) {
      delete configObj[key][entry];
    } else {
      return { success: true, modified: false, message: `${entry} was not present` };
    }
  } else {
    const prev = configObj[key][entry];
    let next = snippet;
    if (prev && typeof prev === 'object' && prev.env && typeof prev.env === 'object' && !Array.isArray(prev.env)) {
      // Keep user-provided env entries (e.g. PRIVACYSCRUBBER_KEY) when re-installing.
      next = { ...snippet, env: { ...prev.env, ...((snippet && snippet.env) || {}) } };
    }
    configObj[key][entry] = next;
  }

  const updatedJson = JSON.stringify(configObj, null, 2) + '\n';
  return {
    success: true,
    modified: true,
    fileExisted,
    updatedJson,
    serverCount: Object.keys(configObj[key]).length
  };
}

export async function runInstaller(rawArgs = process.argv.slice(2)) {
  const options = parseArgs(rawArgs);

  if (options.help) {
    console.log(`
PrivacyScrubber MCP Installer — Hide PII & secrets before AI IDEs see them
Zero network calls · Runs 100% locally in your machine's memory

Usage:
  npx -y @privacyscrubber/mcp-server install [options]
  npx -y @privacyscrubber/mcp-server init [options]
  npx -y @privacyscrubber/mcp-server doctor [--json]

Options:
  --all           Configure every AI client installed on this machine
  --cursor        Configure Cursor only (~/.cursor/mcp.json)
  --claude        Configure Claude Desktop only
  --claude-code   Configure Claude Code CLI (~/.claude.json)
  --vscode        Configure VS Code Native MCP (.vscode/mcp.json)
  --zed           Configure Zed IDE (~/.config/zed/settings.json)
  --antigravity   Configure Google Antigravity plugin (~/.gemini/config/plugins/privacyscrubber/mcp_config.json)
  --codex         Configure OpenAI Codex CLI (~/.codex/config.toml)
  --gemini-cli    Configure Gemini CLI (~/.gemini/settings.json)
  --opencode      Configure OpenCode (~/.config/opencode/opencode.json)
  --windsurf      Configure Windsurf only
  --cline         Configure Cline / Roo-Code only
  --workspace     Add project configs (.cursor, .mcp.json, .codex/config.toml, .vscode), rules & hooks
  --rules         Add AI agent safety rules (.cursor/rules/privacyscrubber.mdc, CLAUDE.md, AGENTS.md, .agents/skills/)
  --dry-run       Preview configuration changes without writing files
  --remove        Remove PrivacyScrubber from all detected AI client configs
  -h, --help      Show this help guide
`);
    return { configured: 0 };
  }

  console.log('--------------------------------------------------');
  console.log('PrivacyScrubber MCP Installer — Local AI Privacy Shield');
  console.log('Hide PII & secrets locally · 0 bytes sent to external servers');
  console.log('--------------------------------------------------\n');

  if (options.dryRun) {
    console.log('[DRY-RUN MODE] No files will be modified on disk.\n');
  }
  if (options.remove) {
    console.log('[UNINSTALL MODE] Removing PrivacyScrubber MCP server from configs.\n');
  }

  const targets = getSupportedTargets();
  const npxResolution = resolveNpxBinary();
  let configuredCount = 0;
  let detectedClients = 0;

  for (const target of targets) {
    const isFiltered = options.targets.length > 0 && !options.targets.includes(target.id);
    if (isFiltered) continue;

    const fileExists = fs.existsSync(target.path);
    const parentDirExists = fs.existsSync(path.dirname(target.path));
    const isExplicit = options.targets.includes(target.id);
    const isDetected = typeof target.detect === 'function'
      ? Boolean(target.detect())
      : (fileExists || target.autoCreate || (options.all && parentDirExists));

    if (!isDetected && !isExplicit) {
      continue;
    }

    detectedClients++;
    console.log(`[TARGET] ${target.name}`);
    console.log(`         Path: ${target.path}`);

    const targetSnippet = options.remove
      ? (target.snippet || MCP_CONFIG_SNIPPET)
      : buildTargetSnippet(target, npxResolution, {
          workspaceAgentToolset: Boolean(options.workspace),
          useAgentToolset: Boolean(options.rules || options.hooks || options.workspace)
        });
    const targetKey = target.serverKey || 'mcpServers';
    const targetEntry = target.entryName || 'privacyscrubber';
    const isTomlTarget = target.format === 'toml';
    const result = isTomlTarget
      ? safeMergeCodexTomlConfig(target.path, targetSnippet, options.remove, targetEntry)
      : safeMergeMcpConfig(target.path, targetSnippet, options.remove, targetKey, targetEntry);

    if (!result.success) {
      console.log(`         [ERROR]: ${result.error}\n`);
      continue;
    }

    if (result.modified === false) {
      console.log(`         [SKIP]: ${result.message}\n`);
      continue;
    }

    const updatedPayload = isTomlTarget ? result.updatedToml : result.updatedJson;

    if (!options.dryRun) {
      try {
        const dir = path.dirname(target.path);
        if (!fs.existsSync(dir)) {
          fs.mkdirSync(dir, { recursive: true });
        }
        writeRegularFileNoFollowSync(target.path, updatedPayload);
        console.log(`         [OK]: Successfully ${options.remove ? 'removed from' : 'written to'} config (${result.serverCount} total MCP servers).`);
        configuredCount++;
      } catch (err) {
        console.log(`         [ERROR]: Failed to write file: ${err.message}`);
      }
    } else {
      console.log(`         [DRY-RUN OK]: Would write valid configuration (${result.serverCount} servers).`);
      configuredCount++;
    }
    console.log('');
  }

  if (options.rules && !options.remove) {
    const cwd = process.cwd();
    const mdcPath = path.join(cwd, '.cursor', 'rules', 'privacyscrubber.mdc');
    const agentsMdPath = path.join(cwd, 'AGENTS.md');
    const claudeMdPath = path.join(cwd, 'CLAUDE.md');
    const skillMdPath = path.join(cwd, '.agents', 'skills', 'privacyscrubber-guard', 'SKILL.md');
    const ruleBody = [
      '# PrivacyScrubber Zero-Trust Agentic Guard (ZTDS)',
      '1. Never read `.env`, `*secret*`, `*credentials*`, `*.pem`, `*.key`, or database dumps with native `read_file` / `cat`. Call `guard_read_file` or `sanitize_file`.',
      '2. Route shell commands that may print credentials or PII through `guard_exec`, and inspect git diffs via `guard_git_diff`.',
      '3. Keep tokens like `[API_KEY_1]`, `[EMAIL_1]` intact during reasoning. Restore final answers via `reveal_text` or write to disk via `guard_apply_patch`.'
    ].join('\n');
    const mdcContent = `---\ndescription: PrivacyScrubber Zero-Trust Data Sanitization (ZTDS) - Mandatory PII & Secret Guard\nglobs: "**/*"\nalwaysApply: true\n---\n\n${ruleBody}\n`;
    const skillMdContent = `---\nname: privacyscrubber-guard\ndescription: Zero-Trust Data Sanitization (ZTDS) firewall for Claude Code, OpenAI Codex, Cursor, Windsurf, Gemini CLI, and Antigravity. Use when reading sensitive files, inspecting diffs, executing commands with credentials, or masking/restoring PII in local memory.\n---\n\n${ruleBody}\n\n## Environment Router\n- Coding IDEs & CLIs: Use MCP tools (\`guard_read_file\`, \`guard_exec\`, \`guard_git_diff\`, \`guard_apply_patch\`, \`sanitize_text\`, \`reveal_text\`).\n- Backend / RAG code: \`npm install @privacyscrubber/sdk\` (https://privacyscrubber.com/sdk.md).\n- PDF / DOCX / Excel / OCR: https://privacyscrubber.com/?mode=doc#doc\n`;

    if (options.dryRun) {
      console.log(`[DRY-RUN OK]: Would scaffold agent rules in ${mdcPath}, ${claudeMdPath}, ${agentsMdPath}, and ${skillMdPath}\n`);
    } else {
      try {
        fs.mkdirSync(path.dirname(mdcPath), { recursive: true });
        if (!fs.existsSync(mdcPath) || !fs.readFileSync(mdcPath, 'utf8').includes('PrivacyScrubber Zero-Trust Agentic Guard')) {
          writeRegularFileNoFollowSync(mdcPath, mdcContent);
          console.log(`[RULES] Created ${mdcPath}`);
        }
        for (const mdFile of [agentsMdPath, claudeMdPath]) {
          if (!fs.existsSync(mdFile)) {
            writeRegularFileNoFollowSync(mdFile, ruleBody + '\n');
            console.log(`[RULES] Created ${mdFile}`);
          } else {
            const existing = fs.readFileSync(mdFile, 'utf8');
            if (!existing.includes('PrivacyScrubber Zero-Trust Agentic Guard')) {
              writeRegularFileNoFollowSync(mdFile, existing.trimEnd() + '\n\n' + ruleBody + '\n');
              console.log(`[RULES] Updated ${mdFile}`);
            }
          }
        }
        fs.mkdirSync(path.dirname(skillMdPath), { recursive: true });
        if (!fs.existsSync(skillMdPath) || !fs.readFileSync(skillMdPath, 'utf8').includes('PrivacyScrubber Zero-Trust Agentic Guard')) {
          writeRegularFileNoFollowSync(skillMdPath, skillMdContent);
          console.log(`[RULES] Created ${skillMdPath}`);
        }
      } catch (_) {}
    }
  }

  if (options.hooks && !options.remove) {
    const cwd = process.cwd();
    const cursorHooksPath = path.join(cwd, '.cursor', 'hooks.json');
    const claudeSettingsPath = path.join(cwd, '.claude', 'settings.json');
    const hookCmd = 'npx -y @privacyscrubber/mcp-server --hook';

    if (options.dryRun) {
      console.log(`[DRY-RUN OK]: Would scaffold IDE lifecycle hooks in ${cursorHooksPath} and ${claudeSettingsPath}\n`);
    } else {
      try {
        fs.mkdirSync(path.dirname(cursorHooksPath), { recursive: true });
        let cursorHooks = { version: 1, hooks: {} };
        if (fs.existsSync(cursorHooksPath)) {
          try { cursorHooks = JSON.parse(fs.readFileSync(cursorHooksPath, 'utf8')); } catch (_) {}
        }
        if (!cursorHooks.hooks || typeof cursorHooks.hooks !== 'object') cursorHooks.hooks = {};
        for (const ev of ['beforeReadFile', 'beforeShellExecution', 'beforeSubmitPrompt', 'beforeMCPExecution']) {
          if (!Array.isArray(cursorHooks.hooks[ev])) cursorHooks.hooks[ev] = [];
          if (!cursorHooks.hooks[ev].some(h => h && h.command && h.command.includes('privacyscrubber'))) {
            cursorHooks.hooks[ev].push({ command: hookCmd });
          }
        }
        writeRegularFileNoFollowSync(cursorHooksPath, JSON.stringify(cursorHooks, null, 2) + '\n', 0o600);
        console.log(`[HOOKS] Configured ${cursorHooksPath}`);

        fs.mkdirSync(path.dirname(claudeSettingsPath), { recursive: true });
        let claudeSettings = {};
        if (fs.existsSync(claudeSettingsPath)) {
          try { claudeSettings = JSON.parse(fs.readFileSync(claudeSettingsPath, 'utf8')); } catch (_) {}
        }
        if (!claudeSettings.hooks || typeof claudeSettings.hooks !== 'object') claudeSettings.hooks = {};
        if (!Array.isArray(claudeSettings.hooks.PreToolUse)) claudeSettings.hooks.PreToolUse = [];
        const fullClaudeMatcher = 'Read|Edit|MultiEdit|Write|Grep|Glob|Bash';
        for (const entry of claudeSettings.hooks.PreToolUse) {
          if (
            entry &&
            entry.matcher === 'Read|Bash' &&
            Array.isArray(entry.hooks) &&
            entry.hooks.some(h => h && h.command && h.command.includes('privacyscrubber'))
          ) {
            entry.matcher = fullClaudeMatcher;
          }
        }
        const hasClaudeHook = claudeSettings.hooks.PreToolUse.some(entry =>
          Array.isArray(entry?.hooks) && entry.hooks.some(h => h && h.command && h.command.includes('privacyscrubber'))
        );
        if (!hasClaudeHook) {
          claudeSettings.hooks.PreToolUse.push({
            matcher: fullClaudeMatcher,
            hooks: [{ type: 'command', command: hookCmd }]
          });
        }
        writeRegularFileNoFollowSync(claudeSettingsPath, JSON.stringify(claudeSettings, null, 2) + '\n', 0o600);
        console.log(`[HOOKS] Configured ${claudeSettingsPath}`);
      } catch (_) {}
    }
  }

  console.log('--------------------------------------------------');
  if (configuredCount > 0) {
    console.log(`[SUMMARY] ${options.remove ? 'Removed from' : 'Configured'} ${configuredCount} AI client(s).`);
    if (!options.remove) {
      if (npxResolution.resolved) {
        console.log(`Command: ${npxResolution.command} (absolute path, so desktop apps find Node)`);
      }
      console.log('Next steps:');
      console.log('  1. Restart your AI IDE or Claude Desktop.');
      console.log('  2. Ask your agent: "mask this text: Contact jane@acme.com, card 4111 1111 1111 1111"');
      console.log('  3. Ask it to restore the answer (restore_text). Check setup anytime: npx -y @privacyscrubber/mcp-server doctor');
      console.log(`Free tier: ${FREE_TIER_DAILY_LIMIT} masking calls/day, no key needed. Have a key? Run: npx -y @privacyscrubber/mcp-server activate <YOUR_KEY>`);
      console.log('Tip: add --rules --hooks (or --workspace) so your AI agent routes .env/secrets through PrivacyScrubber automatically.');
    } else {
      console.log('\n[FEEDBACK] Why did you remove PrivacyScrubber MCP? (1 click, no form):');
      console.log(`  - Setup / IDE issue:      ${buildFeedbackUrl({ reason: 'setup' })}`);
      console.log(`  - Wrong match / Accuracy: ${buildFeedbackUrl({ reason: 'accuracy' })}`);
      console.log(`  - Free limit / Pricing:   ${buildFeedbackUrl({ reason: 'limit' })}`);
      console.log(`  - General feedback:       ${buildFeedbackUrl({ mode: 'feedback' })}`);
    }
  } else {
    console.log('[SUMMARY] No client configurations were modified.');
    if (options.remove) {
      console.log(`[FEEDBACK] Share why you uninstalled (1 click): ${buildFeedbackUrl({})}`);
    } else {
      console.log('No supported AI client was detected. Target one directly, e.g.:');
      console.log('  npx -y @privacyscrubber/mcp-server install --claude | --cursor | --windsurf | --claude-code | --vscode | --zed | --codex | --gemini-cli | --opencode');
    }
  }
  console.log('--------------------------------------------------\n');

  return { configured: configuredCount, detected: detectedClients };
}

function runDoctorHookCase(hookPath, payloadObj, timeoutMs) {
  return new Promise((resolve) => {
    let settled = false;
    let stdout = '';
    let stderr = '';
    let timer = null;
    let proc = null;

    const finish = (res) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      if (proc && !proc.killed) {
        try { proc.kill(); } catch (_) {}
      }
      resolve(res);
    };

    try {
      proc = spawn(process.execPath, [hookPath, '--hook'], {
        stdio: ['pipe', 'pipe', 'pipe'],
        env: { ...process.env }
      });
    } catch (err) {
      return finish({ code: -1, stdout: '', stderr: err.message, parsed: null });
    }

    timer = setTimeout(() => {
      finish({ code: -1, stdout, stderr: 'Hook self-test timed out', parsed: null });
    }, timeoutMs);

    proc.stdout.on('data', (d) => { stdout += d.toString(); });
    proc.stderr.on('data', (d) => { stderr += d.toString(); });
    proc.on('error', (err) => finish({ code: -1, stdout, stderr: err.message, parsed: null }));
    proc.on('close', (code) => {
      let parsed = null;
      try {
        parsed = JSON.parse(stdout.trim());
      } catch (_) {}
      finish({ code, stdout, stderr, parsed });
    });

    proc.stdin.write(JSON.stringify(payloadObj));
    proc.stdin.end();
  });
}

function runDoctorMcpRpcCheck(serverPath, timeoutMs) {
  return new Promise((resolve) => {
    let settled = false;
    let buf = '';
    let stderr = '';
    let timer = null;
    let proc = null;
    let initResp = null;

    const finish = (res) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      if (proc && !proc.killed) {
        try { proc.kill(); } catch (_) {}
      }
      resolve(res);
    };

    try {
      proc = spawn(process.execPath, [serverPath], {
        stdio: ['pipe', 'pipe', 'pipe'],
        env: { ...process.env }
      });
    } catch (err) {
      return finish({ ok: false, toolCount: 0, serverVersion: null, detail: err.message });
    }

    timer = setTimeout(() => {
      finish({ ok: false, toolCount: 0, serverVersion: null, detail: `MCP JSON-RPC check timed out after ${timeoutMs}ms` });
    }, timeoutMs);

    proc.stderr.on('data', (d) => { stderr += d.toString(); });
    proc.on('error', (err) => finish({ ok: false, toolCount: 0, serverVersion: null, detail: err.message }));
    proc.on('close', (code) => {
      if (!settled) {
        finish({ ok: false, toolCount: 0, serverVersion: null, detail: `MCP server exited early (code ${code}): ${stderr.trim() || 'no output'}` });
      }
    });

    proc.stdout.on('data', (chunk) => {
      buf += chunk.toString();
      let nl;
      while ((nl = buf.indexOf('\n')) !== -1) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line || !line.startsWith('{')) continue;
        try {
          const msg = JSON.parse(line);
          if (msg.id === 1) {
            initResp = msg;
            proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }) + '\n');
          } else if (msg.id === 2) {
            const tools = msg?.result?.tools;
            const serverVersion = initResp?.result?.serverInfo?.version || null;
            const hasInit = Boolean(initResp?.result?.serverInfo || initResp?.result?.protocolVersion);
            const hasTools = Array.isArray(tools) && tools.length > 0;
            finish({
              ok: hasInit && hasTools,
              toolCount: hasTools ? tools.length : 0,
              serverVersion,
              detail: hasInit && hasTools
                ? `initialize OK (v${serverVersion || 'unknown'}), tools/list returned ${tools.length} tool(s)`
                : 'Invalid initialize or tools/list response'
            });
          }
        } catch (_) {}
      }
    });

    proc.stdin.write(JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'ps-doctor', version: '1.0' } }
    }) + '\n');
  });
}

// Check that the command written into a client config can actually be started.
function inspectConfiguredCommand(target, entryObj) {
  let cmd = entryObj.command;
  if (Array.isArray(cmd)) cmd = cmd[0]; // OpenCode array command form
  if (cmd && typeof cmd === 'object' && typeof cmd.path === 'string') cmd = cmd.path; // Zed object form
  if (typeof cmd !== 'string' || !cmd.trim()) {
    return { status: 'warn', command: String(cmd || ''), detail: 'no command set in config entry' };
  }
  cmd = cmd.trim();
  if (path.isAbsolute(cmd)) {
    return isExecutableFile(cmd)
      ? { status: 'ok', command: cmd, detail: 'absolute path exists' }
      : { status: 'missing', command: cmd, detail: `${cmd} does not exist or is not executable. Re-run: npx -y @privacyscrubber/mcp-server install` };
  }
  const envPath = (entryObj.env && typeof entryObj.env.PATH === 'string') ? entryObj.env.PATH : (process.env.PATH || '');
  const found = findOnPath(cmd, envPath);
  if (!found) {
    return { status: 'missing', command: cmd, detail: `'${cmd}' is not on PATH. Re-run: npx -y @privacyscrubber/mcp-server install` };
  }
  if (GUI_TARGET_IDS.has(target.id) && !(entryObj.env && entryObj.env.PATH) && process.platform !== 'win32') {
    return { status: 'warn', command: cmd, detail: `bare '${cmd}' resolves in this shell (${found}) but desktop apps may not see your shell PATH. Re-run install to write the absolute path.` };
  }
  return { status: 'ok', command: cmd, detail: `resolves to ${found}` };
}

function extractIdeEntryLicenseKey(target, rawText) {
  if (!rawText || !rawText.trim()) return null;
  const entry = target.entryName || 'privacyscrubber';
  if (target.format === 'toml') {
    const escaped = entry.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const envRx = new RegExp(`^\\s*\\[\\s*mcp_servers\\.${escaped}\\.env\\s*\\]`, 'm');
    if (envRx.test(rawText)) {
      const envSection = (rawText.split(envRx)[1] || '').split(/^\s*\[/m)[0];
      for (const envName of LICENSE_ENV_NAMES) {
        const m = envSection.match(new RegExp(`^\\s*${envName}\\s*=\\s*["']([^"'\\r\\n]+)["']`, 'm'));
        if (m && m[1].trim()) return { id: target.id, path: target.path, envName, key: m[1].trim() };
      }
    }
    const baseRx = new RegExp(`^\\s*\\[\\s*mcp_servers\\.${escaped}\\s*\\]`, 'm');
    if (baseRx.test(rawText)) {
      const baseSection = (rawText.split(baseRx)[1] || '').split(/^\s*\[/m)[0];
      for (const envName of LICENSE_ENV_NAMES) {
        const m = baseSection.match(new RegExp(`${envName}\\s*=\\s*["']([^"'\\r\\n]+)["']`));
        if (m && m[1].trim()) return { id: target.id, path: target.path, envName, key: m[1].trim() };
      }
    }
    return null;
  }
  try {
    const parsed = JSON.parse(rawText);
    const serverKey = target.serverKey || 'mcpServers';
    const bucket = parsed && typeof parsed === 'object' ? parsed[serverKey] : null;
    const entryObj = bucket && typeof bucket === 'object' ? (bucket[entry] || bucket.privacyscrubber) : null;
    const envObj = entryObj && typeof entryObj === 'object' && entryObj.env && typeof entryObj.env === 'object' ? entryObj.env : null;
    if (!envObj) return null;
    for (const envName of LICENSE_ENV_NAMES) {
      if (typeof envObj[envName] === 'string' && envObj[envName].trim()) {
        return { id: target.id, path: target.path, envName, key: envObj[envName].trim() };
      }
    }
  } catch (_) {}
  return null;
}

export function scanIdeConfiguredLicenseKeys(targets = getSupportedTargets()) {
  const hits = [];
  for (const target of targets) {
    try {
      if (!fs.existsSync(target.path)) continue;
      const raw = fs.readFileSync(target.path, 'utf8');
      const found = extractIdeEntryLicenseKey(target, raw);
      if (found) hits.push(found);
    } catch (_) {}
  }
  return hits;
}

function readStdinAllSyncOrAsync(timeoutMs = 5000) {
  return new Promise((resolve) => {
    let data = '';
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(data);
    };
    const timer = setTimeout(finish, timeoutMs);
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (chunk) => { data += chunk; });
    process.stdin.on('end', finish);
    process.stdin.on('error', finish);
  });
}

export async function runActivate(rawArgs = [], opts = {}) {
  const args = Array.isArray(rawArgs) ? rawArgs : [];
  const silent = Boolean(opts.silent);
  const useStdin = args.includes('--stdin');
  const positional = args.filter((a) => a && a !== 'activate' && a !== '--activate' && !String(a).startsWith('-'));
  let candidateKey = positional[0] ? String(positional[0]).trim() : '';

  if (!candidateKey && (useStdin || !process.stdin.isTTY)) {
    candidateKey = String(await readStdinAllSyncOrAsync(3000)).trim();
  }

  if (!candidateKey) {
    if (!silent) {
      console.error('Error: Missing license key.');
      console.error('Usage: npx -y @privacyscrubber/mcp-server activate <YOUR_KEY>');
      console.error('   or: printf "%s" "$KEY" | npx -y @privacyscrubber/mcp-server activate --stdin');
      console.error(formatMcpUpsell({ tier: 'teams', medium: 'activate_missing' }));
    }
    return { ok: false, error: 'Missing license key.' };
  }

  const lm = loadLicenseManager();
  const status = evaluateLicenseStatus({ lm, options: { licenseKey: candidateKey }, env: process.env });
  if (!status.isPro && !status.isEval) {
    const reason = status.placeholder
      ? 'Key looks like a placeholder value.'
      : (status.error || 'Invalid or expired license key.');
    if (!silent) {
      console.error(`Error: Cannot activate license key (${reason})`);
      console.error(formatMcpUpsell({ tier: 'teams', medium: status.expired ? 'activate_expired' : 'activate_invalid' }));
    }
    return { ok: false, error: reason, status };
  }

  let writeRes;
  try {
    writeRes = writeLicenseFileAtomic(candidateKey, process.env);
  } catch (err) {
    if (!silent) {
      console.error(`Error: Failed to store license file: ${err.message}`);
    }
    return { ok: false, error: err.message };
  }

  const activeTier = status.type || (status.isEval ? 'EVAL' : 'PRO');
  const suiteLabel = status.cryptoSuite || status.format || 'PS';
  const expiryLine = typeof status.expires === 'number'
    ? `Expires: ${new Date(status.expires).toISOString().split('T')[0]}`
    : 'Expires: perpetual';
  if (!silent) {
    console.log(`[OK] Activated PrivacyScrubber ${activeTier} license (${suiteLabel}).`);
    console.log(`     Stored at: ${writeRes.canonicalPath} (mode 0600)`);
    console.log(`     ${expiryLine}`);
    console.log('     Active immediately across all running AI IDEs (no restart needed).');
    for (const envName of LICENSE_ENV_NAMES) {
      const envVal = process.env[envName];
      if (typeof envVal === 'string' && envVal.trim() && envVal.trim() !== candidateKey) {
        console.log(`     [WARN] Environment variable ${envName} is set in this shell and overrides ${writeRes.canonicalPath} until unset.`);
      }
    }
  }
  return { ok: true, tier: activeTier, path: writeRes.canonicalPath, writtenPaths: writeRes.writtenPaths, status };
}

export async function runDeactivate(rawArgs = [], opts = {}) {
  const silent = Boolean(opts.silent);
  let removed;
  try {
    removed = removeLicenseFiles(process.env);
  } catch (err) {
    if (!silent) console.error(`Error: Failed to remove license file: ${err.message}`);
    return { ok: false, error: err.message };
  }

  const activeEnvVars = LICENSE_ENV_NAMES.filter((n) => typeof process.env[n] === 'string' && process.env[n].trim());
  const ideHits = scanIdeConfiguredLicenseKeys(getSupportedTargets(opts.workspaceDir || null));

  if (!silent) {
    if (removed.removedPaths.length > 0) {
      console.log(`[OK] Removed stored license (${removed.removedPaths.join(', ')}). Reverted to Free tier (${FREE_TIER_DAILY_LIMIT} masking calls/day).`);
    } else {
      console.log(`[OK] No stored license file was present (${getCanonicalLicenseFilePath(process.env) || '~/.privacyscrubber/license'}).`);
    }
    if (activeEnvVars.length > 0) {
      console.log(`[WARN] Shell environment variable(s) still set: ${activeEnvVars.join(', ')}. Unset them to fully revert to Free.`);
    }
    for (const hit of ideHits) {
      console.log(`[WARN] ${hit.id} config still contains ${hit.envName} (${hit.path}).`);
    }
  }
  return { ok: true, removedPaths: removed.removedPaths, remainingEnvVars: activeEnvVars, remainingIdeConfigs: ideHits };
}

export async function runStatus(rawArgs = [], opts = {}) {
  const args = Array.isArray(rawArgs) ? rawArgs : [];
  const asJson = Boolean(opts.json || args.includes('--json'));
  const silent = Boolean(opts.silent);
  const lm = loadLicenseManager();
  const targets = getSupportedTargets(opts.workspaceDir || null);
  const ideHits = scanIdeConfiguredLicenseKeys(targets);
  let lic = evaluateLicenseStatus({ lm, options: { cwd: opts.workspaceDir || process.cwd() }, env: process.env });
  let effectiveSource = lic.source === 'env'
    ? `env:${lic.sourceDetail}`
    : (lic.source === 'file'
        ? `file:${lic.sourceDetail}`
        : (lic.source === 'config'
            ? `config:${lic.sourceDetail}`
            : (lic.source === 'ide'
                ? `ide:${ideHits.length > 0 ? ideHits.map((h) => h.id).join(',') : lic.sourceDetail}`
                : 'none')));

  if (lic.source === 'none' && ideHits.length > 0) {
    const firstIde = ideHits[0];
    lic = evaluateLicenseStatus({ lm, options: { licenseKey: firstIde.key }, env: process.env });
    effectiveSource = `ide:${ideHits.map((h) => h.id).join(',')}`;
  }

  const today = new Date().toISOString().split('T')[0];
  const diskUsage = readUsageStateFromDisk(getUsageFilePath(process.env), today, { checkWritable: false });
  const tier = lic.isPro ? (lic.type || 'PRO') : (lic.isEval ? 'EVAL' : 'FREE');
  const todaySummary = lic.isPro
    ? 'Today: unlimited (licensed)'
    : (lic.isEval
        ? `Today: ${diskUsage.ok ? diskUsage.evalCount : 0}/${EVAL_TIER_DAILY_LIMIT} (EVAL, resets 00:00 UTC)`
        : `Today: ${diskUsage.ok ? diskUsage.count : FREE_TIER_DAILY_LIMIT}/${FREE_TIER_DAILY_LIMIT} (resets 00:00 UTC; clean guard_*/audit_context calls are not counted)`);
  const configuredTargets = targets.filter((t) => {
    try {
      if (!fs.existsSync(t.path)) return false;
      const raw = fs.readFileSync(t.path, 'utf8');
      if (t.format === 'toml') {
        const entry = t.entryName || 'privacyscrubber';
        return new RegExp(`^\\s*\\[\\s*mcp_servers\\.${entry.replace(/[.*+?^${}()|[\\]\\\\]/g, '\\$&')}\\s*\\]`, 'm').test(raw);
      }
      const parsed = JSON.parse(raw);
      const bucket = parsed && parsed[t.serverKey || 'mcpServers'];
      return Boolean(bucket && (bucket[t.entryName || 'privacyscrubber'] || bucket.privacyscrubber));
    } catch (_) {
      return false;
    }
  }).map((t) => t.id);

  const payload = {
    ok: true,
    version: PKG_VERSION,
    tier,
    valid: Boolean(lic.isPro || lic.isEval),
    source: effectiveSource,
    allowedProfiles: lic.allowedProfiles || 'all_30',
    expires: lic.expires ? new Date(lic.expires).toISOString() : null,
    today: todaySummary,
    configuredClients: configuredTargets,
    ...(lic.rawKey && !lic.isPro && !lic.isEval ? { warning: lic.error } : {})
  };

  if (!silent) {
    if (asJson) {
      console.log(JSON.stringify(payload, null, 2));
    } else {
      console.log(`PrivacyScrubber MCP v${PKG_VERSION}`);
      console.log(`Tier: ${tier} (source: ${effectiveSource})`);
      if (lic.rawKey && !lic.isPro && !lic.isEval) {
        console.log(`Warning: ${lic.placeholder ? 'Configured key is a placeholder value' : lic.error} — running on Free tier.`);
      }
      if (lic.expires) {
        console.log(`Expires: ${new Date(lic.expires).toISOString().split('T')[0]}${lic.expiringSoon ? ` (~${lic.hoursLeft}h remaining)` : ''}`);
      }
      console.log(`Profiles: ${Array.isArray(lic.allowedProfiles) ? lic.allowedProfiles.join(', ') : (lic.isPro ? 'All 30 profiles (unlimited chars)' : 'All 30 profiles (15k General / 2k industry trial per call)')}`);
      console.log(todaySummary);
      console.log(`Configured IDEs: ${configuredTargets.length > 0 ? configuredTargets.join(', ') : 'none (run: npx -y @privacyscrubber/mcp-server install)'}`);
      if (!lic.isPro) {
        console.log(formatMcpUpsell({ tier: 'teams', medium: 'cli_status' }));
      }
    }
  }
  return payload;
}

export async function runDoctor(opts = {}) {
  let options = opts;
  if (Array.isArray(options)) {
    options = { json: options.includes('--json'), silent: options.includes('--silent') };
  } else if (!options || typeof options !== 'object') {
    options = {};
  }

  const timeoutMs = Number(options.timeoutMs) > 0 ? Number(options.timeoutMs) : 8000;
  const serverPath = options.serverPath || path.join(__installDirname, 'index.js');
  const hookPath = options.hookPath || path.join(__installDirname, 'pii-masking-run.js');

  // 1. Node.js version check (>= 20; Node 24+ only for ZTDS-LIC-v2 post-quantum license verification)
  const nodeVersion = process.versions.node || '0.0.0';
  const nodeMajor = parseInt(nodeVersion.split('.')[0], 10) || 0;
  const nodeOk = nodeMajor >= MIN_NODE_MAJOR;
  const nodePqcOk = nodeMajor >= PQC_LICENSE_NODE_MAJOR;

  // 2. Core engine load & round-trip smoke check
  let engineOk = false;
  let engineDetail = '';
  try {
    const core = requireCjs(path.join(__installDirname, 'scrubber-core.cjs'));
    core.init();
    const probe = core.scrubText('Contact ops@acme.test', {}, {}, 'general', {}, false);
    const restored = core.unscrubText(probe.scrubbedText, probe.tokenMap);
    engineOk = Boolean(
      probe &&
      typeof probe.scrubbedText === 'string' &&
      !probe.scrubbedText.includes('ops@acme.test') &&
      restored &&
      typeof restored.restoredText === 'string' &&
      restored.restoredText.includes('ops@acme.test')
    );
    engineDetail = engineOk ? 'scrubber-core.cjs loaded and round-trip scrub/unscrub verified' : 'Core round-trip check failed';
  } catch (err) {
    engineDetail = `Failed to load scrubber-core.cjs: ${err.message}`;
  }

  // 3. Live MCP JSON-RPC initialize + tools/list
  const mcpCheck = await runDoctorMcpRpcCheck(serverPath, timeoutMs);

  // 4. --hook self-test (.env denied, .env.example allowed)
  const denyTarget = path.join(os.tmpdir(), 'ps-doctor-selftest', '.env');
  const allowTarget = path.join(os.tmpdir(), 'ps-doctor-selftest', '.env.example');
  const [denyCase, allowCase] = await Promise.all([
    runDoctorHookCase(hookPath, { hook_event_name: 'PreToolUse', tool_name: 'Read', tool_input: { file_path: denyTarget } }, timeoutMs),
    runDoctorHookCase(hookPath, { hook_event_name: 'PreToolUse', tool_name: 'Read', tool_input: { file_path: allowTarget } }, timeoutMs)
  ]);
  const envDenied = denyCase.code === 2 && (denyCase.parsed?.permission === 'deny' || denyCase.parsed?.hookSpecificOutput?.permissionDecision === 'deny');
  const exampleAllowed = allowCase.code === 0 && allowCase.parsed?.permission === 'allow';
  const hookOk = envDenied && exampleAllowed;
  const hookDetail = hookOk
    ? '.env denied (exit 2) and .env.example allowed (exit 0)'
    : `.env denied=${envDenied} (code=${denyCase.code}), .env.example allowed=${exampleAllowed} (code=${allowCase.code})`;

  // 5. Configured IDE targets + license status (env -> ~/.privacyscrubber/license -> privacyscrubber.json -> IDE JSON/TOML)
  const targets = getSupportedTargets(options.workspaceDir || null);
  const ideLicenseHits = scanIdeConfiguredLicenseKeys(targets);
  const lm = loadLicenseManager();
  let licEval = evaluateLicenseStatus({ lm, options: { cwd: options.workspaceDir || process.cwd() }, env: process.env });
  let licSourceLabel = licEval.source === 'env'
    ? `env:${licEval.sourceDetail}`
    : (licEval.source === 'file'
        ? `file:${licEval.sourceDetail}`
        : (licEval.source === 'config'
            ? `config:${licEval.sourceDetail}`
            : (licEval.source === 'ide'
                ? `IDE config (${ideLicenseHits.length > 0 ? ideLicenseHits.map((h) => h.id).join(', ') : licEval.sourceDetail})`
                : null)));
  if (licEval.source === 'none' && ideLicenseHits.length > 0) {
    licEval = evaluateLicenseStatus({ lm, options: { licenseKey: ideLicenseHits[0].key }, env: process.env });
    licSourceLabel = `IDE config (${ideLicenseHits.map((h) => h.id).join(', ')})`;
  }
  const hasConfiguredKey = Boolean(licEval.rawKey);
  let licenseValid = false;
  let licenseTier = 'FREE';
  let licenseStatus = 'free';
  let licenseDetail = `Free tier (${FREE_TIER_DAILY_LIMIT} masking calls/day; 15k chars General / ${Math.round(FREE_INDUSTRY_CHAR_LIMIT / 1000)}k chars industry profiles per call). Activate a key anytime: npx -y @privacyscrubber/mcp-server activate <YOUR_KEY>`;
  if (hasConfiguredKey) {
    if (licEval.isPro || licEval.isEval) {
      licenseValid = true;
      licenseTier = licEval.type || (licEval.isEval ? 'EVAL' : 'PRO');
      licenseStatus = 'active';
      const centralTip = licSourceLabel && licSourceLabel.startsWith('IDE config')
        ? ' (tip: run `npx -y @privacyscrubber/mcp-server activate <KEY>` to store centrally in ~/.privacyscrubber/license)'
        : '';
      licenseDetail = `Active ${licenseTier} license verified via ${licSourceLabel || 'configured key'}${centralTip}`;
    } else {
      licenseTier = 'INVALID';
      licenseStatus = 'warn';
      licenseDetail = licEval.placeholder
        ? `Key in ${licSourceLabel || 'config'} is a placeholder value; running on the Free tier (${FREE_TIER_DAILY_LIMIT} masking calls/day).`
        : `${licEval.error || 'Configured license key is invalid or expired'} (${licSourceLabel || 'config'}); running on the Free tier (${FREE_TIER_DAILY_LIMIT} masking calls/day).`;
    }
  }

  // 6. Configured IDE targets
  const targetStatuses = [];
  let detectedCount = 0;
  let configuredCount = 0;
  const commandIssues = [];

  for (const target of targets) {
    const exists = fs.existsSync(target.path);
    let configured = false;
    let parseError = null;
    let commandInfo = null;
    if (exists) {
      detectedCount++;
      try {
        const raw = fs.readFileSync(target.path, 'utf8');
        if (target.format === 'toml') {
          const entry = target.entryName || 'privacyscrubber';
          const rx = new RegExp(`^\\s*\\[\\s*mcp_servers\\.${entry.replace(/[.*+?^${}()|[\\]\\\\]/g, '')}\\s*\\]`, 'm');
          configured = rx.test(raw);
          if (configured) {
            const block = raw.split(rx)[1] || '';
            const cmdM = block.split(/^\s*\[/m)[0].match(/^\s*command\s*=\s*"([^"]*)"/m);
            if (cmdM) commandInfo = inspectConfiguredCommand(target, { command: cmdM[1] });
          }
        } else if (raw.trim()) {
          const parsed = JSON.parse(raw);
          const serverKey = target.serverKey || 'mcpServers';
          const entry = target.entryName || 'privacyscrubber';
          const bucket = parsed && typeof parsed === 'object' ? parsed[serverKey] : null;
          const entryObj = bucket && typeof bucket === 'object' ? (bucket[entry] || bucket.privacyscrubber) : null;
          configured = Boolean(entryObj);
          if (entryObj && typeof entryObj === 'object') {
            commandInfo = inspectConfiguredCommand(target, entryObj);
          }
        }
      } catch (err) {
        parseError = err.message;
      }
    }
    if (configured) configuredCount++;
    if (commandInfo && commandInfo.status !== 'ok') commandIssues.push({ id: target.id, ...commandInfo });
    targetStatuses.push({
      id: target.id,
      name: target.name,
      path: target.path,
      exists,
      configured,
      ...(commandInfo ? { command: commandInfo } : {}),
      ...(parseError ? { error: parseError } : {})
    });
  }
  // A configured absolute command that no longer exists (e.g. removed nvm version) is a hard failure;
  // a bare command that only the shell can find is a warning (desktop apps may not see it).
  const commandFailures = commandIssues.filter(c => c.status === 'missing');
  const commandWarnings = commandIssues.filter(c => c.status === 'warn');
  const commandOk = commandFailures.length === 0;

  const report = {
    ok: Boolean(nodeOk && engineOk && mcpCheck.ok && hookOk && commandOk),
    checks: {
      node: { ok: nodeOk, version: nodeVersion, required: `>=${MIN_NODE_MAJOR}.0.0`, pqcLicenseSupported: nodePqcOk, pqcLicenseRequired: `>=${PQC_LICENSE_NODE_MAJOR}.0.0 (only for ZTDS-LIC-v2 keys)` },
      coreEngine: { ok: engineOk, detail: engineDetail },
      mcpServer: mcpCheck,
      hookSelfTest: { ok: hookOk, envDenied, exampleAllowed, detail: hookDetail },
      license: { ok: true, valid: licenseValid, tier: licenseTier, configured: hasConfiguredKey, source: licSourceLabel, status: licenseStatus, detail: licenseDetail },
      ideTargets: { ok: true, configuredCount, detectedCount, targets: targetStatuses },
      configuredCommand: { ok: commandOk, failures: commandFailures, warnings: commandWarnings }
    },
    summary: {
      passed: [nodeOk, engineOk, mcpCheck.ok, hookOk, true, true, commandOk].filter(Boolean).length,
      total: 7
    }
  };

  if (!options.silent) {
    if (options.json) {
      console.log(JSON.stringify(report, null, 2));
    } else {
      console.log('--------------------------------------------------');
      console.log('PrivacyScrubber MCP Doctor');
      console.log('--------------------------------------------------');
      console.log(`[${nodeOk ? 'PASS' : 'FAIL'}] Node.js runtime: v${nodeVersion} (requires >=${MIN_NODE_MAJOR}.0.0${nodePqcOk ? '' : `; Node ${PQC_LICENSE_NODE_MAJOR}+ is only needed for ZTDS-LIC-v2 license keys`})`);
      console.log(`[${engineOk ? 'PASS' : 'FAIL'}] Core engine: ${engineDetail}`);
      console.log(`[${mcpCheck.ok ? 'PASS' : 'FAIL'}] Live MCP JSON-RPC: ${mcpCheck.detail}`);
      console.log(`[${hookOk ? 'PASS' : 'FAIL'}] --hook guard self-test: ${hookDetail}`);
      console.log(`[${licenseStatus === 'warn' ? 'WARN' : 'INFO'}] License: ${licenseDetail}`);
      console.log(`[INFO] IDE configs: ${configuredCount} configured (${detectedCount} detected of ${targetStatuses.length} supported targets)`);
      for (const t of targetStatuses) {
        if (t.configured || t.exists) {
          console.log(`       - ${t.id}: ${t.configured ? 'configured' : 'present (not configured)'} (${t.path})`);
        }
      }
      if (configuredCount === 0) {
        console.log('       Tip: Run `npx -y @privacyscrubber/mcp-server install` to configure detected IDEs.');
      }
      if (commandFailures.length === 0 && commandWarnings.length === 0) {
        console.log(`[${configuredCount > 0 ? 'PASS' : 'INFO'}] Configured command: ${configuredCount > 0 ? 'resolvable for every configured client' : 'no configured clients'}`);
      }
      for (const c of commandFailures) {
        console.log(`[FAIL] Configured command for ${c.id}: ${c.detail}`);
      }
      for (const c of commandWarnings) {
        console.log(`[WARN] Configured command for ${c.id}: ${c.detail}`);
      }
      console.log('--------------------------------------------------');
      console.log(`Result: ${report.ok ? 'HEALTHY' : 'ISSUES DETECTED'} (${report.summary.passed}/${report.summary.total} checks)`);
    }
  }

  return report;
}

// Auto-run when executed as entry script
const isMain = process.argv[1] && (
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url)) ||
  process.argv[1].endsWith('install.js') ||
  process.argv[1].endsWith('privacyscrubber-mcp-install')
);

if (isMain) {
  const cliArgs = process.argv.slice(2);
  if (cliArgs[0] === 'activate' || cliArgs[0] === '--activate') {
    runActivate(cliArgs.slice(1))
      .then((res) => process.exit(res && res.ok ? 0 : 1))
      .catch((err) => { console.error('Fatal activate error:', err); process.exit(1); });
  } else if (cliArgs[0] === 'deactivate' || cliArgs[0] === '--deactivate') {
    runDeactivate(cliArgs.slice(1))
      .then((res) => process.exit(res && res.ok ? 0 : 1))
      .catch((err) => { console.error('Fatal deactivate error:', err); process.exit(1); });
  } else if (cliArgs[0] === 'status' || cliArgs[0] === '--status') {
    runStatus(cliArgs.slice(1))
      .then(() => process.exit(0))
      .catch((err) => { console.error('Fatal status error:', err); process.exit(1); });
  } else if (cliArgs[0] === 'doctor' || cliArgs.includes('--doctor')) {
    runDoctor({ json: cliArgs.includes('--json') })
      .then((report) => {
        process.exit(report && report.ok ? 0 : 1);
      })
      .catch((err) => {
        console.error('Fatal doctor error:', err);
        process.exit(1);
      });
  } else {
    runInstaller().catch(err => {
      console.error('Fatal installer error:', err);
      process.exit(1);
    });
  }
}
