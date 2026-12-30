'use strict';

/**
 * Shared MCP runtime utilities for index.js, install.js, and pii-masking-run.js.
 * Pure Node.js standard library; zero external dependencies; 0 bytes network egress.
 */

const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');

const FREE_TIER_DAILY_LIMIT = 25;
const FREE_INDUSTRY_CHAR_LIMIT = 2000;
const EVAL_TIER_DAILY_LIMIT = 250;
const USAGE_FILE_MAX_BYTES = 4096;
const LICENSE_FILE_MAX_BYTES = 16384;
const USAGE_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const PRO_ELIGIBLE_TIERS = new Set([
  'PRO',
  'TEAMS',
  'SDK',
  'SDK_INTERNAL',
  'SDK_OEM',
  'ENTERPRISE',
  'ENTERPRISE_AIRGAP',
  'ENTERPRISE_AIRGAPPED',
  'GLOBAL_SITE',
  'OEM'
]);

const REVOKED_KEY_DIGESTS = new Set([
  '33ca3f758f52a555642aee82a4c60524edb11a288385e6aad69dfe862bf4e785',
  '4320427aaa45eac645aff413113c4ea92713b1045a74f92992f000bf92cca27b',
  '12cb51d8ec1724dfe400fd5e6ebc01d2be3f108534002730ac4f8d76740ac872',
  '1d60277975973d904679cfb6fc206fa577761f7ff51107ff1d783b5046262d37',
  '33f88c0a3742a844c9df5147efeb07915b5e495c9245a68c0b4c81abfdf001a0',
  'b47998aa7730c296b7d96c713694b31f02d1926a86c71014f5c8a305a23eecc6',
  '8607836eda711003b0834e114cca4310456c81fc2e0845c3069cd50d2de17c70',
  'ef5d7ca8a7da606fb145b4b6849bec41c9b541137a38b07a42a4f4c310721f58',
  'b5cafa90a33019ab23b6685691348ce9173d168f613febb100b115061f5fd950',
  '167256cb0d0eb4e47ffd66e43c756fe985ccdd4231893b6627d8fe97f28aee6b',
  'adc54c86555a7aebee398fcd751e04ab431be6ba046d1f53e64c13fadfb21c61',
  'f51bddc3b3a4686c3d3bf6b51b35078743370a4063bf92818c46a0cb6d5e9f9e',
  '07df95ed298f165adf1cff12ab6b1858de61cd0862e92b2180674389b20cc707',
  'ee932ece77a211c832223703a9b3ed87a55d5345b89151bdac5fd111286dc5eb',
  '8b7e7964c99dec4038e63328c08b748f4826dc3e240a990485faf301870b3572',
  '9ce8b915c87a082df94c59bbaef27fdf1b3975277ef0d290044b03ed5dbd6f0e',
  '63f3d1c2dff479738929b25fb34f99ff8ce0275c0b2a5d61479d67bb94954012'
]);

const LICENSE_ENV_NAMES = [
  'PRIVACYSCRUBBER_KEY',
  'PRIVACYSCRUBBER_LICENSE_KEY',
  'ZTDS_LICENSE',
  'ZTDS_LICENSE_KEY'
];

let usageTmpCounter = 0;
const ENOENT_NEGATIVE_CACHE_TTL_MS = 2000;
const CONFIG_CACHE_TTL_MS = 1000;
const IDE_SCAN_CACHE_TTL_MS = 2000;
const _licenseFileCache = new Map();
const _configJsonCache = new Map();
const _ideLicenseScanCache = new Map();

function sha256Hex(str) {
  return crypto.createHash('sha256').update(String(str), 'utf8').digest('hex');
}

function resolveHomeDir(env = process.env) {
  const e = env || process.env;
  const envHome = (e.HOME && String(e.HOME).trim()) || (e.USERPROFILE && String(e.USERPROFILE).trim()) || '';
  if (envHome) return envHome;
  return typeof os.homedir === 'function' ? String(os.homedir() || '').trim() : '';
}

function getCanonicalLicenseFilePath(env = process.env) {
  const home = resolveHomeDir(env);
  if (!home) return '';
  return path.resolve(home, '.privacyscrubber', 'license');
}

function getLicenseCandidateFiles(env = process.env) {
  const e = env || process.env;
  const out = [];
  if (e.PLUGIN_DATA && String(e.PLUGIN_DATA).trim()) {
    out.push(path.resolve(String(e.PLUGIN_DATA).trim(), 'license.key'));
  }
  const home = resolveHomeDir(e);
  if (home) {
    out.push(path.resolve(home, '.privacyscrubber', 'license'));
    out.push(path.resolve(home, '.privacyscrubber', 'license.key'));
  }
  return out;
}

function invalidateLicenseFileCache(opts = {}) {
  if (opts && opts.onlyMissing) {
    for (const [k, v] of _licenseFileCache.entries()) {
      if (v && v.enoentUntil) _licenseFileCache.delete(k);
    }
    _ideLicenseScanCache.clear();
    return;
  }
  _licenseFileCache.clear();
  _ideLicenseScanCache.clear();
  _configJsonCache.clear();
}

function invalidateConfigJsonCache(opts = {}) {
  if (opts && opts.onlyMissing) {
    for (const [k, v] of _configJsonCache.entries()) {
      if (v && v.missing) _configJsonCache.delete(k);
    }
    return;
  }
  _configJsonCache.clear();
}

function cleanRawKeyValue(raw) {
  let k = String(raw || '').trim();
  if ((k.startsWith('"') && k.endsWith('"')) || (k.startsWith("'") && k.endsWith("'"))) {
    k = k.slice(1, -1).trim();
  }
  return k;
}

function readSecretFileCached(filePath, maxBytes = LICENSE_FILE_MAX_BYTES) {
  if (!filePath) return '';
  const now = Date.now();
  const cached = _licenseFileCache.get(filePath);
  if (cached && cached.enoentUntil && now < cached.enoentUntil) {
    return '';
  }
  let st;
  try {
    st = fs.lstatSync(filePath);
  } catch (err) {
    if (err && err.code === 'ENOENT') {
      _licenseFileCache.set(filePath, { enoentUntil: now + ENOENT_NEGATIVE_CACHE_TTL_MS });
    } else {
      _licenseFileCache.delete(filePath);
    }
    return '';
  }
  if (st.isSymbolicLink() || !st.isFile() || st.size <= 0 || st.size > maxBytes) {
    _licenseFileCache.delete(filePath);
    return '';
  }
  if (cached && !cached.enoentUntil && cached.mtimeMs === st.mtimeMs && cached.size === st.size) {
    return cached.value;
  }
  const noFollowFlag = (fs.constants && typeof fs.constants.O_NOFOLLOW === 'number') ? fs.constants.O_NOFOLLOW : 0;
  let fd = -1;
  try {
    fd = fs.openSync(filePath, fs.constants.O_RDONLY | noFollowFlag);
    const fst = fs.fstatSync(fd);
    if (!fst.isFile() || fst.size <= 0 || fst.size > maxBytes) {
      _licenseFileCache.delete(filePath);
      return '';
    }
    const buf = Buffer.alloc(fst.size);
    let offset = 0;
    while (offset < fst.size) {
      const n = fs.readSync(fd, buf, offset, fst.size - offset, null);
      if (n <= 0) break;
      offset += n;
    }
    const val = cleanRawKeyValue(buf.subarray(0, offset).toString('utf8'));
    if (!val || /[\r\n\0]/.test(val)) {
      _licenseFileCache.delete(filePath);
      return '';
    }
    _licenseFileCache.set(filePath, { mtimeMs: st.mtimeMs, size: st.size, value: val });
    return val;
  } catch (_) {
    _licenseFileCache.delete(filePath);
    return '';
  } finally {
    if (fd !== -1) {
      try { fs.closeSync(fd); } catch (_) {}
    }
  }
}

function getIdeMcpConfigTargets(cwd = process.cwd(), env = process.env, platform = process.platform) {
  const e = env || process.env;
  const home = resolveHomeDir(e);
  const resolvedCwd = cwd ? path.resolve(cwd) : process.cwd();
  const targets = [];

  if (home) {
    let claudePath = '';
    if (platform === 'darwin') {
      claudePath = path.join(home, 'Library', 'Application Support', 'Claude', 'claude_desktop_config.json');
    } else if (platform === 'win32') {
      claudePath = path.join(e.APPDATA || path.join(home, 'AppData', 'Roaming'), 'Claude', 'claude_desktop_config.json');
    } else {
      claudePath = path.join(home, '.config', 'Claude', 'claude_desktop_config.json');
    }
    targets.push({ id: 'claude', path: claudePath, serverKey: 'mcpServers' });
    targets.push({ id: 'cursor', path: path.join(home, '.cursor', 'mcp.json'), serverKey: 'mcpServers' });

    let cursorStoragePath = '';
    if (platform === 'darwin') {
      cursorStoragePath = path.join(home, 'Library', 'Application Support', 'Cursor', 'User', 'globalStorage', 'cursor.mcp', 'mcp.json');
    } else if (platform === 'win32') {
      cursorStoragePath = path.join(e.APPDATA || path.join(home, 'AppData', 'Roaming'), 'Cursor', 'User', 'globalStorage', 'cursor.mcp', 'mcp.json');
    } else {
      cursorStoragePath = path.join(home, '.config', 'Cursor', 'User', 'globalStorage', 'cursor.mcp', 'mcp.json');
    }
    targets.push({ id: 'cursor-storage', path: cursorStoragePath, serverKey: 'mcpServers' });
  }

  targets.push({ id: 'cursor-workspace', path: path.join(resolvedCwd, '.cursor', 'mcp.json'), serverKey: 'mcpServers' });

  if (home) {
    const windsurfHome = platform === 'win32' ? (e.USERPROFILE || home) : home;
    targets.push({ id: 'windsurf', path: path.join(windsurfHome, '.codeium', 'windsurf', 'mcp_config.json'), serverKey: 'mcpServers' });

    let clinePath = '';
    let rooPath = '';
    if (platform === 'darwin') {
      clinePath = path.join(home, 'Library', 'Application Support', 'Code', 'User', 'globalStorage', 'saoudrizwan.claude-dev', 'settings', 'cline_mcp_settings.json');
      rooPath = path.join(home, 'Library', 'Application Support', 'Code', 'User', 'globalStorage', 'rooveterinaryinc.roo-cline', 'settings', 'cline_mcp_settings.json');
    } else if (platform === 'win32') {
      const appData = e.APPDATA || path.join(home, 'AppData', 'Roaming');
      clinePath = path.join(appData, 'Code', 'User', 'globalStorage', 'saoudrizwan.claude-dev', 'settings', 'cline_mcp_settings.json');
      rooPath = path.join(appData, 'Code', 'User', 'globalStorage', 'rooveterinaryinc.roo-cline', 'settings', 'cline_mcp_settings.json');
    } else {
      clinePath = path.join(home, '.config', 'Code', 'User', 'globalStorage', 'saoudrizwan.claude-dev', 'settings', 'cline_mcp_settings.json');
      rooPath = path.join(home, '.config', 'Code', 'User', 'globalStorage', 'rooveterinaryinc.roo-cline', 'settings', 'cline_mcp_settings.json');
    }
    targets.push({ id: 'cline', path: clinePath, serverKey: 'mcpServers' });
    targets.push({ id: 'roo', path: rooPath, serverKey: 'mcpServers' });
    targets.push({ id: 'claude-code', path: path.join(home, '.claude.json'), serverKey: 'mcpServers' });
  }

  targets.push({ id: 'claude-code-project', path: path.join(resolvedCwd, '.mcp.json'), serverKey: 'mcpServers' });
  targets.push({ id: 'vscode', path: path.join(resolvedCwd, '.vscode', 'mcp.json'), serverKey: 'servers' });

  if (home) {
    const zedPath = platform === 'win32'
      ? path.join(e.APPDATA || path.join(home, 'AppData', 'Roaming'), 'Zed', 'settings.json')
      : path.join(home, '.config', 'zed', 'settings.json');
    targets.push({ id: 'zed', path: zedPath, serverKey: 'context_servers' });
    targets.push({ id: 'antigravity', path: path.join(home, '.gemini', 'config', 'plugins', 'privacyscrubber', 'mcp_config.json'), serverKey: 'mcpServers', entryName: 'guard' });
    targets.push({ id: 'antigravity-legacy', path: path.join(home, '.gemini', 'config', 'plugins', 'ztds-guard', 'mcp_config.json'), serverKey: 'mcpServers', entryName: 'ztds' });
    const codexHome = (e.CODEX_HOME && String(e.CODEX_HOME).trim()) ? path.resolve(String(e.CODEX_HOME).trim()) : path.join(home, '.codex');
    targets.push({ id: 'codex', path: path.join(codexHome, 'config.toml'), format: 'toml', serverKey: 'mcp_servers', entryName: 'privacyscrubber' });
  }

  targets.push({ id: 'codex-project', path: path.join(resolvedCwd, '.codex', 'config.toml'), format: 'toml', serverKey: 'mcp_servers', entryName: 'privacyscrubber' });

  if (home) {
    targets.push({ id: 'gemini-cli', path: path.join(home, '.gemini', 'settings.json'), serverKey: 'mcpServers' });
    targets.push({ id: 'opencode', path: path.join(home, '.config', 'opencode', 'opencode.json'), serverKey: 'mcp', format: 'opencode-json' });
  }

  return targets;
}

function extractLicenseKeyFromIdeTarget(target, rawText) {
  if (!rawText || !rawText.trim()) return null;
  const entry = target.entryName || 'privacyscrubber';
  if (target.format === 'toml') {
    const escaped = entry.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const envRx = new RegExp(`^\\s*\\[\\s*mcp_servers\\.${escaped}\\.env\\s*\\]`, 'm');
    if (envRx.test(rawText)) {
      const envSection = (rawText.split(envRx)[1] || '').split(/^\s*\[/m)[0];
      for (const envName of LICENSE_ENV_NAMES) {
        const m = envSection.match(new RegExp(`^\\s*${envName}\\s*=\\s*["']([^"'\\r\\n]+)["']`, 'm'));
        if (m && m[1].trim()) return { id: target.id, path: target.path, envName, key: cleanRawKeyValue(m[1]) };
      }
    }
    const baseRx = new RegExp(`^\\s*\\[\\s*mcp_servers\\.${escaped}\\s*\\]`, 'm');
    if (baseRx.test(rawText)) {
      const baseSection = (rawText.split(baseRx)[1] || '').split(/^\s*\[/m)[0];
      for (const envName of LICENSE_ENV_NAMES) {
        const m = baseSection.match(new RegExp(`${envName}\\s*=\\s*["']([^"'\\r\\n]+)["']`));
        if (m && m[1].trim()) return { id: target.id, path: target.path, envName, key: cleanRawKeyValue(m[1]) };
      }
    }
    return null;
  }
  try {
    const parsed = JSON.parse(rawText);
    const serverKey = target.serverKey || 'mcpServers';
    const bucket = parsed && typeof parsed === 'object' ? parsed[serverKey] : null;
    const entryObj = bucket && typeof bucket === 'object'
      ? (bucket[entry] || bucket.guard || bucket.privacyscrubber || bucket['privacyscrubber-mcp'] || bucket['ztds-guard'] || bucket.ztds)
      : null;
    const envObj = entryObj && typeof entryObj === 'object'
      ? ((entryObj.env && typeof entryObj.env === 'object' ? entryObj.env : null) ||
         (entryObj.environment && typeof entryObj.environment === 'object' ? entryObj.environment : null))
      : null;
    if (!envObj) return null;
    for (const envName of LICENSE_ENV_NAMES) {
      if (typeof envObj[envName] === 'string' && envObj[envName].trim()) {
        const cleaned = cleanRawKeyValue(envObj[envName]);
        if (cleaned) return { id: target.id, path: target.path, envName, key: cleaned };
      }
    }
  } catch (_) {}
  return null;
}

function scanIdeMcpLicenseKeys(cwd = process.cwd(), env = process.env) {
  const e = env || process.env;
  const resolvedCwd = cwd ? path.resolve(cwd) : process.cwd();
  const cacheKey = `${resolveHomeDir(e)}\0${resolvedCwd}\0${e.CODEX_HOME || ''}\0${e.APPDATA || ''}`;
  const now = Date.now();
  const cached = _ideLicenseScanCache.get(cacheKey);
  if (cached && now < cached.expiresAt) {
    return cached.hits;
  }
  const targets = getIdeMcpConfigTargets(resolvedCwd, e);
  const noFollowFlag = (fs.constants && typeof fs.constants.O_NOFOLLOW === 'number') ? fs.constants.O_NOFOLLOW : 0;
  const hits = [];
  for (const target of targets) {
    if (!target.path) continue;
    let st;
    try {
      st = fs.lstatSync(target.path);
    } catch (_) {
      continue;
    }
    if (st.isSymbolicLink() || !st.isFile() || st.size <= 0 || st.size > 1024 * 1024) continue;
    let fd = -1;
    try {
      fd = fs.openSync(target.path, fs.constants.O_RDONLY | noFollowFlag);
      const raw = fs.readFileSync(fd, 'utf8');
      const found = extractLicenseKeyFromIdeTarget(target, raw);
      if (found && found.key && !/[\r\n\0]/.test(found.key)) {
        hits.push(found);
      }
    } catch (_) {
    } finally {
      if (fd !== -1) {
        try { fs.closeSync(fd); } catch (_) {}
      }
    }
  }
  _ideLicenseScanCache.set(cacheKey, { hits, expiresAt: now + IDE_SCAN_CACHE_TTL_MS });
  return hits;
}

function resolveConfiguredLicenseKey(options = {}, env = process.env) {
  const opts = options && typeof options === 'object' ? options : {};
  if (opts.forceFree === true) {
    return { key: '', source: 'explicit_free', sourceDetail: 'forceFree' };
  }
  if (opts.licenseKey !== undefined) {
    const k = cleanRawKeyValue(opts.licenseKey);
    if (!k) {
      return { key: '', source: 'explicit_free', sourceDetail: 'options.licenseKey' };
    }
    return { key: k, source: 'explicit', sourceDetail: 'options.licenseKey' };
  }
  const e = env || process.env;
  for (const envName of LICENSE_ENV_NAMES) {
    const raw = e[envName];
    if (typeof raw === 'string' && raw.trim()) {
      return { key: cleanRawKeyValue(raw), source: 'env', sourceDetail: envName };
    }
  }
  const files = getLicenseCandidateFiles(e);
  for (const fp of files) {
    const val = readSecretFileCached(fp);
    if (val) {
      return { key: val, source: 'file', sourceDetail: fp };
    }
  }
  const targetCwd = opts.cwd ? path.resolve(opts.cwd) : process.cwd();
  const cfgPath = opts.configPath ? path.resolve(opts.configPath) : resolveConfigPath(targetCwd, e);
  const cfg = readValidatedConfigJson({ configPath: cfgPath, cwd: targetCwd, env: e });
  if (cfg && typeof cfg.licenseKey === 'string') {
    const cfgKey = cleanRawKeyValue(cfg.licenseKey);
    if (cfgKey && !/[\r\n\0]/.test(cfgKey)) {
      return { key: cfgKey, source: 'config', sourceDetail: cfgPath };
    }
  }
  if (opts.skipIdeScan !== true) {
    const ideHits = scanIdeMcpLicenseKeys(targetCwd, e);
    if (ideHits.length > 0) {
      const chosen = ideHits.find((h) => !looksLikePlaceholderKey(h.key)) || ideHits[0];
      return {
        key: chosen.key,
        source: 'ide',
        sourceDetail: chosen.id,
        sourcePath: chosen.path
      };
    }
  }
  return { key: '', source: 'none', sourceDetail: null };
}

function writeRegularFileNoFollowSync(targetPath, content, mode = 0o600) {
  let st = null;
  try {
    st = fs.lstatSync(targetPath);
  } catch (err) {
    if (!err || err.code !== 'ENOENT') throw err;
  }
  if (st && (st.isSymbolicLink() || !st.isFile())) {
    throw new Error(`Refusing to overwrite symlink or non-regular file: ${targetPath}`);
  }
  const noFollowFlag = (fs.constants && typeof fs.constants.O_NOFOLLOW === 'number') ? fs.constants.O_NOFOLLOW : 0;
  const fd = fs.openSync(targetPath, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_TRUNC | noFollowFlag, mode);
  try {
    const buf = Buffer.from(String(content), 'utf8');
    let offset = 0;
    while (offset < buf.length) {
      offset += fs.writeSync(fd, buf, offset, buf.length - offset);
    }
    try { fs.fchmodSync(fd, mode); } catch (_) {}
  } finally {
    fs.closeSync(fd);
  }
}

function writeSecretFileAtomic(targetPath, secretValue) {
  const dir = path.dirname(targetPath);
  let dirSt = null;
  try {
    dirSt = fs.lstatSync(dir);
  } catch (err) {
    if (!err || err.code !== 'ENOENT') throw err;
  }
  if (dirSt) {
    if (dirSt.isSymbolicLink() || !dirSt.isDirectory()) {
      throw new Error(`License directory must be a real non-symlink directory: ${dir}`);
    }
  } else {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  }
  try { fs.chmodSync(dir, 0o700); } catch (_) {}

  let existingSt = null;
  try {
    existingSt = fs.lstatSync(targetPath);
  } catch (err) {
    if (!err || err.code !== 'ENOENT') throw err;
  }
  if (existingSt && (existingSt.isSymbolicLink() || !existingSt.isFile())) {
    throw new Error(`Refusing to overwrite symlink or non-regular license file: ${targetPath}`);
  }

  const noFollowFlag = (fs.constants && typeof fs.constants.O_NOFOLLOW === 'number') ? fs.constants.O_NOFOLLOW : 0;
  usageTmpCounter = (usageTmpCounter + 1) % 1000000;
  const tmpPath = path.join(dir, `.license.tmp.${process.pid}.${usageTmpCounter}`);
  const fd = fs.openSync(tmpPath, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | noFollowFlag, 0o600);
  let closed = false;
  try {
    const buf = Buffer.from(String(secretValue).trim() + '\n', 'utf8');
    let offset = 0;
    while (offset < buf.length) {
      offset += fs.writeSync(fd, buf, offset, buf.length - offset);
    }
    try { fs.fchmodSync(fd, 0o600); } catch (_) {}
    try { fs.fsyncSync(fd); } catch (_) {}
    fs.closeSync(fd);
    closed = true;
    fs.renameSync(tmpPath, targetPath);
    try { fs.chmodSync(targetPath, 0o600); } catch (_) {}
  } catch (err) {
    if (!closed) {
      try { fs.closeSync(fd); } catch (_) {}
    }
    try { fs.unlinkSync(tmpPath); } catch (_) {}
    throw err;
  }
}

function writeLicenseFileAtomic(rawKey, env = process.env) {
  const cleaned = cleanRawKeyValue(rawKey);
  if (!cleaned || /[\r\n\0]/.test(cleaned) || cleaned.length > LICENSE_FILE_MAX_BYTES) {
    throw new Error('Invalid license key format.');
  }
  const canonicalPath = getCanonicalLicenseFilePath(env);
  if (!canonicalPath) {
    throw new Error('Unable to resolve HOME directory for ~/.privacyscrubber/license.');
  }
  writeSecretFileAtomic(canonicalPath, cleaned);
  const writtenPaths = [canonicalPath];

  const e = env || process.env;
  if (e.PLUGIN_DATA && String(e.PLUGIN_DATA).trim()) {
    const pluginPath = path.resolve(String(e.PLUGIN_DATA).trim(), 'license.key');
    writeSecretFileAtomic(pluginPath, cleaned);
    writtenPaths.push(pluginPath);
  }
  const legacyPath = path.resolve(path.dirname(canonicalPath), 'license.key');
  try {
    const lst = fs.lstatSync(legacyPath);
    if (!lst.isSymbolicLink() && lst.isFile()) {
      writeSecretFileAtomic(legacyPath, cleaned);
      writtenPaths.push(legacyPath);
    }
  } catch (_) {}

  invalidateLicenseFileCache();
  return { canonicalPath, writtenPaths };
}

function removeLicenseFiles(env = process.env) {
  const candidates = getLicenseCandidateFiles(env);
  const removedPaths = [];
  for (const fp of candidates) {
    try {
      const st = fs.lstatSync(fp);
      if (st.isSymbolicLink() || st.isFile()) {
        fs.unlinkSync(fp);
        removedPaths.push(fp);
      }
    } catch (err) {
      if (!err || err.code !== 'ENOENT') {
        throw err;
      }
    }
  }
  invalidateLicenseFileCache();
  return { removedPaths };
}

function looksLikePlaceholderKey(key) {
  const k = String(key || '').trim();
  if (!k) return false;
  return /^<.*>$/.test(k) || /YOUR[_-]|LICENSE[_-]?KEY|PLACEHOLDER|CHANGEME|REPLACE[_-]?ME|^x{4,}$|^\$\{.*\}$/i.test(k);
}

function decodeBase64UrlJson(b64u) {
  try {
    const norm = String(b64u || '').replace(/-/g, '+').replace(/_/g, '/');
    const pad = norm + '='.repeat((4 - (norm.length % 4)) % 4);
    const parsed = JSON.parse(Buffer.from(pad, 'base64').toString('utf8'));
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch (_) {
    return null;
  }
}

function extractTokenClaimsForKrl(rawKey, lmResult = null) {
  let licenseId = (lmResult && (lmResult.licenseId || lmResult.license_id)) || null;
  let subscriptionId = (lmResult && (lmResult.subscriptionId || lmResult.subscription_id || lmResult.sub)) || null;
  const k = String(rawKey || '').trim();
  let payload = null;
  if (k.startsWith('ZTDS-LIC-v1.') || k.startsWith('ZTDS-LIC-v2.')) {
    const parts = k.split('.');
    if (parts.length >= 3) payload = decodeBase64UrlJson(parts[1]);
  } else if (k.startsWith('eyJ')) {
    const parts = k.split('.');
    if (parts.length === 3) payload = decodeBase64UrlJson(parts[1]);
  }
  if (payload) {
    if (!licenseId) {
      const lid = payload.license_id || payload.licenseId || payload.jti;
      if (typeof lid === 'string' && lid.trim()) licenseId = lid.trim();
    }
    if (!subscriptionId) {
      const sub = payload.sub || payload.subscription_id || payload.subscriptionId;
      if (typeof sub === 'string' && sub.trim()) subscriptionId = sub.trim();
    }
  }
  return {
    licenseId: licenseId ? String(licenseId).trim() : null,
    subscriptionId: subscriptionId ? String(subscriptionId).trim() : null
  };
}

function isKeyRevokedInKrl(rawKey, lmResult = null, lm = null, extraDigests = null) {
  const k = String(rawKey || '').trim();
  if (!k) return false;
  if (lm && typeof lm.isRevokedInKrl === 'function') {
    try {
      if (lm.isRevokedInKrl(k, lmResult, extraDigests || undefined)) return true;
    } catch (_) {}
  }
  const digestSet = new Set(REVOKED_KEY_DIGESTS);
  if (extraDigests) {
    try {
      for (const d of extraDigests) digestSet.add(String(d).toLowerCase());
    } catch (_) {}
  }
  if (digestSet.has(sha256Hex(k)) || digestSet.has(sha256Hex(k.toUpperCase()))) {
    return true;
  }
  const { licenseId, subscriptionId } = extractTokenClaimsForKrl(k, lmResult);
  if (licenseId && digestSet.has(sha256Hex('lid:' + licenseId))) {
    return true;
  }
  if (subscriptionId && digestSet.has(sha256Hex('sub:' + subscriptionId))) {
    return true;
  }
  return false;
}

function evaluateLicenseStatus({ lm, canonicalProfileSlug, options = {}, env = process.env } = {}) {
  const resolved = resolveConfiguredLicenseKey(options, env);
  const key = resolved.key;
  if (!key) {
    return {
      isPro: false,
      isEval: false,
      key: '',
      rawKey: '',
      source: resolved.source,
      sourceDetail: resolved.sourceDetail,
      type: null,
      allowedProfiles: null,
      allowedProfilesSet: null,
      allowedDomains: null,
      specializedProfiles: false,
      expired: false,
      revoked: false,
      placeholder: false,
      error: 'No license key provided.'
    };
  }

  if (looksLikePlaceholderKey(key)) {
    return {
      isPro: false,
      isEval: false,
      key: '',
      rawKey: key,
      source: resolved.source,
      sourceDetail: resolved.sourceDetail,
      type: null,
      allowedProfiles: null,
      allowedProfilesSet: null,
      allowedDomains: null,
      specializedProfiles: false,
      expired: false,
      revoked: false,
      placeholder: true,
      error: 'Placeholder license key.'
    };
  }

  const result = (lm && typeof lm.validate === 'function')
    ? lm.validate(key, { revokedDigests: REVOKED_KEY_DIGESTS })
    : { valid: false, reason: 'LicenseManager unavailable.' };

  if (!result || !result.valid) {
    const reason = (result && result.reason) || 'Invalid license format or signature.';
    const isExpired = /expired/i.test(reason);
    const isRevoked = /revoked/i.test(reason);
    return {
      isPro: false,
      isEval: false,
      key: '',
      rawKey: key,
      source: resolved.source,
      sourceDetail: resolved.sourceDetail,
      type: null,
      allowedProfiles: null,
      allowedProfilesSet: null,
      allowedDomains: null,
      specializedProfiles: false,
      expired: isExpired,
      revoked: isRevoked,
      placeholder: false,
      error: reason
    };
  }

  let rawTier = String(result.tier || '').toUpperCase().trim();
  if (rawTier === 'ENT' || rawTier === 'GLOBAL_SITE') rawTier = 'ENTERPRISE';
  if (rawTier === 'ENTERPRISE_AIRGAPPED') rawTier = 'ENTERPRISE_AIRGAP';
  const isEval = rawTier === 'EVAL' || rawTier === 'EVALUATION';
  if (isEval) rawTier = 'EVAL';
  const isProTier = !isEval && PRO_ELIGIBLE_TIERS.has(rawTier);

  if (!isEval && !isProTier) {
    return {
      isPro: false,
      isEval: false,
      key: '',
      rawKey: key,
      source: resolved.source,
      sourceDetail: resolved.sourceDetail,
      type: rawTier || null,
      allowedProfiles: null,
      allowedProfilesSet: null,
      allowedDomains: null,
      specializedProfiles: false,
      expired: false,
      revoked: false,
      placeholder: false,
      error: 'License tier is not active for commercial entitlements.'
    };
  }

  let expiringSoon = false;
  let hoursLeft = null;
  if (typeof result.expires === 'number') {
    const msLeft = result.expires - Date.now();
    hoursLeft = Math.max(0, Math.round(msLeft / 3600000));
    if (hoursLeft <= 48) expiringSoon = true;
  }

  const normFn = typeof canonicalProfileSlug === 'function'
    ? canonicalProfileSlug
    : (p) => String(p || 'general').trim().toLowerCase();

  let normalizedAllowedProfiles = null;
  let allowedProfilesSet = null;
  if (!isEval) {
    const rawAllowed = Array.isArray(result.allowedProfiles) ? result.allowedProfiles : null;
    const hasWildcard = rawAllowed && rawAllowed.some((p) => String(p).trim() === '*' || String(p).trim().toLowerCase() === 'all');
    if (rawAllowed && rawAllowed.length > 0 && !hasWildcard) {
      normalizedAllowedProfiles = Array.from(new Set(rawAllowed.map((p) => normFn(p)).filter(Boolean)));
      if (normalizedAllowedProfiles.length > 0) {
        allowedProfilesSet = new Set(normalizedAllowedProfiles);
      }
    } else if (result.specializedProfiles === false) {
      normalizedAllowedProfiles = ['general'];
      allowedProfilesSet = new Set(['general']);
    }
  }
  const { licenseId, subscriptionId } = extractTokenClaimsForKrl(key, result);

  return {
    isPro: isProTier,
    isEval,
    key: isProTier ? key : '',
    rawKey: key,
    source: resolved.source,
    sourceDetail: resolved.sourceDetail,
    type: rawTier,
    rawTier: result.rawTier || rawTier,
    format: result.format || (key.startsWith('eyJ') ? 'JWT-RS256' : 'PS'),
    cryptoSuite: result.cryptoSuite || null,
    licenseId,
    subscriptionId,
    customerName: result.customerName || null,
    maxNodes: result.maxNodes || null,
    allowedProfiles: normalizedAllowedProfiles,
    allowedProfilesSet,
    allowedDomains: result.allowedDomains || null,
    specializedProfiles: isProTier && result.specializedProfiles !== false && (!allowedProfilesSet || allowedProfilesSet.size > 1 || !allowedProfilesSet.has('general')),
    expired: false,
    revoked: false,
    placeholder: false,
    error: null,
    expires: result.expires || null,
    expiringSoon,
    hoursLeft
  };
}

// ── Persistent Daily Quota Tracking (~/.privacyscrubber-usage.json) ──────────

function getUsageFilePath(env = process.env) {
  const homeDir = resolveHomeDir(env);
  if (!homeDir) return '';
  return path.resolve(homeDir, '.privacyscrubber-usage.json');
}

function readUsageNoFollow(filePath) {
  const noFollowFlag = (fs.constants && typeof fs.constants.O_NOFOLLOW === 'number') ? fs.constants.O_NOFOLLOW : 0;
  const fd = fs.openSync(filePath, fs.constants.O_RDONLY | noFollowFlag);
  try {
    const fstat = fs.fstatSync(fd);
    if (!fstat.isFile() || fstat.size > USAGE_FILE_MAX_BYTES) {
      throw new Error('Usage state file must be a regular file <= 4096 bytes.');
    }
    const buf = Buffer.alloc(fstat.size);
    let offset = 0;
    while (offset < fstat.size) {
      const readBytes = fs.readSync(fd, buf, offset, fstat.size - offset, null);
      if (readBytes <= 0) break;
      offset += readBytes;
    }
    return buf.subarray(0, offset).toString('utf8');
  } finally {
    fs.closeSync(fd);
  }
}

function readUsageStateFromDisk(filePath, today, { checkWritable = false } = {}) {
  if (!filePath) {
    return { ok: false, tampered: true, count: FREE_TIER_DAILY_LIMIT, evalCount: EVAL_TIER_DAILY_LIMIT, reason: 'Unable to resolve home directory for usage quota tracking.' };
  }
  let st;
  try {
    st = fs.lstatSync(filePath);
  } catch (err) {
    if (err && err.code === 'ENOENT') {
      return { ok: true, exists: false, date: today, count: 0, evalCount: 0 };
    }
    return { ok: false, tampered: true, count: FREE_TIER_DAILY_LIMIT, evalCount: EVAL_TIER_DAILY_LIMIT, reason: `Cannot inspect usage state file: ${err ? err.message : 'unknown error'}` };
  }
  if (st.isSymbolicLink() || !st.isFile()) {
    return { ok: false, tampered: true, count: FREE_TIER_DAILY_LIMIT, evalCount: EVAL_TIER_DAILY_LIMIT, reason: 'Usage state file must be a regular non-symlink file.' };
  }
  if (st.size > USAGE_FILE_MAX_BYTES) {
    return { ok: false, tampered: true, count: FREE_TIER_DAILY_LIMIT, evalCount: EVAL_TIER_DAILY_LIMIT, reason: 'Usage state file exceeds maximum allowed size.' };
  }
  if (checkWritable) {
    try {
      fs.accessSync(filePath, fs.constants.R_OK | fs.constants.W_OK);
    } catch (_) {
      return { ok: false, tampered: true, count: FREE_TIER_DAILY_LIMIT, evalCount: EVAL_TIER_DAILY_LIMIT, reason: 'Usage state file is not writable.' };
    }
  }
  let raw;
  try {
    raw = readUsageNoFollow(filePath);
  } catch (err) {
    return { ok: false, tampered: true, count: FREE_TIER_DAILY_LIMIT, evalCount: EVAL_TIER_DAILY_LIMIT, reason: `Usage state read error: ${err ? err.message : 'unreadable'}` };
  }
  let data;
  try {
    data = JSON.parse(raw);
  } catch (_) {
    return { ok: false, tampered: true, count: FREE_TIER_DAILY_LIMIT, evalCount: EVAL_TIER_DAILY_LIMIT, reason: 'Usage state file contains invalid JSON.' };
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    return { ok: false, tampered: true, count: FREE_TIER_DAILY_LIMIT, evalCount: EVAL_TIER_DAILY_LIMIT, reason: 'Usage state schema must be a JSON object.' };
  }
  if (typeof data.date !== 'string' || !USAGE_DATE_RE.test(data.date)) {
    return { ok: false, tampered: true, count: FREE_TIER_DAILY_LIMIT, evalCount: EVAL_TIER_DAILY_LIMIT, reason: 'Usage state date field is missing or invalid.' };
  }
  if (data.date > today) {
    const tomorrow = new Date(Date.now() + 36 * 3600 * 1000).toISOString().split('T')[0];
    if (data.date > tomorrow) {
      return { ok: false, tampered: true, count: FREE_TIER_DAILY_LIMIT, evalCount: EVAL_TIER_DAILY_LIMIT, reason: 'Usage state contains future date manipulation.' };
    }
  }
  const hasCount = Object.prototype.hasOwnProperty.call(data, 'count');
  const hasEvalCount = Object.prototype.hasOwnProperty.call(data, 'evalCount');
  if (!hasCount && !hasEvalCount) {
    return { ok: false, tampered: true, count: FREE_TIER_DAILY_LIMIT, evalCount: EVAL_TIER_DAILY_LIMIT, reason: 'Usage state missing counter fields.' };
  }
  const rawCount = hasCount ? data.count : 0;
  const rawEvalCount = hasEvalCount ? data.evalCount : 0;
  if (!Number.isInteger(rawCount) || rawCount < 0 || rawCount > 1000000) {
    return { ok: false, tampered: true, count: FREE_TIER_DAILY_LIMIT, evalCount: EVAL_TIER_DAILY_LIMIT, reason: 'Usage count field is invalid.' };
  }
  if (!Number.isInteger(rawEvalCount) || rawEvalCount < 0 || rawEvalCount > 1000000) {
    return { ok: false, tampered: true, count: FREE_TIER_DAILY_LIMIT, evalCount: EVAL_TIER_DAILY_LIMIT, reason: 'Usage evalCount field is invalid.' };
  }
  if (data.date !== today) {
    return { ok: true, exists: true, date: today, count: 0, evalCount: 0 };
  }
  return { ok: true, exists: true, date: today, count: rawCount, evalCount: rawEvalCount };
}

function sleepSyncMs(ms) {
  try {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  } catch (_) {}
}

function readLockOwnerNoFollow(lockPath) {
  const noFollowFlag = (fs.constants && typeof fs.constants.O_NOFOLLOW === 'number') ? fs.constants.O_NOFOLLOW : 0;
  try {
    const fd = fs.openSync(lockPath, fs.constants.O_RDONLY | noFollowFlag);
    try {
      const st = fs.fstatSync(fd);
      if (!st.isFile() || st.size > 256) return null;
      const buf = Buffer.alloc(st.size);
      const n = fs.readSync(fd, buf, 0, st.size, 0);
      return buf.subarray(0, n).toString('utf8').trim();
    } finally {
      fs.closeSync(fd);
    }
  } catch (_) {
    return null;
  }
}

function isLockOwnerPidAlive(ownerToken) {
  if (!ownerToken || typeof ownerToken !== 'string') return false;
  const pidPart = ownerToken.split(':')[0];
  if (!/^\d+$/.test(pidPart)) return false;
  const pid = parseInt(pidPart, 10);
  if (!Number.isInteger(pid) || pid <= 0) return false;
  if (pid === process.pid) return true;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return Boolean(err && err.code === 'EPERM');
  }
}

function tryReclaimStaleLock(lockPath, noFollowFlag) {
  const reclaimLockPath = `${lockPath}.reclaim`;
  let reclaimFd = -1;
  try {
    reclaimFd = fs.openSync(reclaimLockPath, fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_WRONLY | noFollowFlag, 0o600);
  } catch (err) {
    if (err && err.code === 'EEXIST') {
      try {
        const rSt = fs.lstatSync(reclaimLockPath);
        if (!rSt.isSymbolicLink() && (Date.now() - rSt.mtimeMs) > 2000) {
          fs.unlinkSync(reclaimLockPath);
        }
      } catch (_) {}
    }
    return false;
  }
  try {
    const lst = fs.lstatSync(lockPath);
    if (lst.isSymbolicLink()) {
      throw new Error('Usage lockfile cannot be a symlink.');
    }
    const ageMs = Date.now() - lst.mtimeMs;
    if (ageMs <= 5000) return false;
    const ownerToken = readLockOwnerNoFollow(lockPath);
    if (isLockOwnerPidAlive(ownerToken) && ageMs <= 30000) {
      return false;
    }
    const staleTmp = `${lockPath}.stale.${process.pid}.${crypto.randomBytes(6).toString('hex')}`;
    fs.renameSync(lockPath, staleTmp);
    const movedOwner = readLockOwnerNoFollow(staleTmp);
    if (ownerToken !== null && movedOwner !== ownerToken && isLockOwnerPidAlive(movedOwner)) {
      try {
        if (!fs.existsSync(lockPath)) fs.renameSync(staleTmp, lockPath);
      } catch (_) {}
      return false;
    }
    try { fs.unlinkSync(staleTmp); } catch (_) {}
    return true;
  } catch (err) {
    if (err && err.code === 'ENOENT') return true;
    throw err;
  } finally {
    try { fs.closeSync(reclaimFd); } catch (_) {}
    try { fs.unlinkSync(reclaimLockPath); } catch (_) {}
  }
}

function withUsageFileLock(filePath, fn) {
  const lockPath = `${filePath}.lock`;
  const noFollowFlag = (fs.constants && typeof fs.constants.O_NOFOLLOW === 'number') ? fs.constants.O_NOFOLLOW : 0;
  const ownerToken = `${process.pid}:${crypto.randomBytes(8).toString('hex')}:${Date.now()}`;
  const deadline = Date.now() + 7500;
  let lockFd = -1;
  while (lockFd === -1) {
    try {
      lockFd = fs.openSync(lockPath, fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_WRONLY | noFollowFlag, 0o600);
      try { fs.writeSync(lockFd, ownerToken); } catch (_) {}
      break;
    } catch (err) {
      if (!err || err.code !== 'EEXIST') throw err;
      try {
        const lst = fs.lstatSync(lockPath);
        if (lst.isSymbolicLink()) {
          throw new Error('Usage lockfile cannot be a symlink.');
        }
        if ((Date.now() - lst.mtimeMs) > 5000) {
          if (tryReclaimStaleLock(lockPath, noFollowFlag)) {
            continue;
          }
        }
      } catch (statErr) {
        if (statErr && statErr.code === 'ENOENT') continue;
        throw statErr;
      }
      if (Date.now() >= deadline) {
        throw new Error('Timed out waiting for usage file lock.');
      }
      sleepSyncMs(5);
    }
  }
  try {
    return fn();
  } finally {
    try { fs.closeSync(lockFd); } catch (_) {}
    try {
      if (readLockOwnerNoFollow(lockPath) === ownerToken) {
        fs.unlinkSync(lockPath);
      }
    } catch (_) {}
  }
}

function writeUsageAtomicSync(filePath, payloadObj) {
  const dir = path.dirname(filePath);
  const noFollowFlag = (fs.constants && typeof fs.constants.O_NOFOLLOW === 'number') ? fs.constants.O_NOFOLLOW : 0;
  usageTmpCounter = (usageTmpCounter + 1) % 1000000;
  const tmpPath = path.join(dir, `.privacyscrubber-usage.tmp.${process.pid}.${usageTmpCounter}.${crypto.randomBytes(6).toString('hex')}`);
  const body = JSON.stringify(payloadObj);
  const fd = fs.openSync(tmpPath, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | noFollowFlag, 0o600);
  let closed = false;
  try {
    const buf = Buffer.from(body, 'utf8');
    let offset = 0;
    while (offset < buf.length) {
      offset += fs.writeSync(fd, buf, offset, buf.length - offset);
    }
    try { fs.fsyncSync(fd); } catch (_) {}
    fs.closeSync(fd);
    closed = true;
    fs.renameSync(tmpPath, filePath);
  } catch (err) {
    if (!closed) {
      try { fs.closeSync(fd); } catch (_) {}
    }
    try { fs.unlinkSync(tmpPath); } catch (_) {}
    throw err;
  }
}

function incrementDailyUsage(kind = 'free', env = process.env) {
  const today = new Date().toISOString().split('T')[0];
  const file = getUsageFilePath(env);
  if (!file) {
    return { ok: false, tampered: true, count: FREE_TIER_DAILY_LIMIT, evalCount: EVAL_TIER_DAILY_LIMIT, reason: 'Home directory unavailable for usage tracking.' };
  }
  const parentDir = path.dirname(file);
  try {
    if (!fs.existsSync(parentDir)) {
      fs.mkdirSync(parentDir, { recursive: true, mode: 0o700 });
    }
  } catch (err) {
    return { ok: false, tampered: true, count: FREE_TIER_DAILY_LIMIT, evalCount: EVAL_TIER_DAILY_LIMIT, reason: `Cannot prepare usage directory: ${err ? err.message : 'unwritable'}` };
  }
  try {
    return withUsageFileLock(file, () => {
      const state = readUsageStateFromDisk(file, today, { checkWritable: true });
      if (!state.ok) {
        return { ok: false, tampered: true, count: FREE_TIER_DAILY_LIMIT, evalCount: EVAL_TIER_DAILY_LIMIT, reason: state.reason };
      }
      if (kind === 'eval') {
        if (state.evalCount >= EVAL_TIER_DAILY_LIMIT) {
          return { ok: true, count: state.count, evalCount: state.evalCount, alreadyAtLimit: true };
        }
        const nextEvalCount = state.evalCount + 1;
        writeUsageAtomicSync(file, { date: today, count: state.count, evalCount: nextEvalCount });
        return { ok: true, count: state.count, evalCount: nextEvalCount, alreadyAtLimit: false };
      }
      if (state.count >= FREE_TIER_DAILY_LIMIT) {
        return { ok: true, count: state.count, evalCount: state.evalCount, alreadyAtLimit: true };
      }
      const nextCount = state.count + 1;
      writeUsageAtomicSync(file, { date: today, count: nextCount, evalCount: state.evalCount });
      return { ok: true, count: nextCount, evalCount: state.evalCount, alreadyAtLimit: false };
    });
  } catch (err) {
    return { ok: false, tampered: true, count: FREE_TIER_DAILY_LIMIT, evalCount: EVAL_TIER_DAILY_LIMIT, reason: `Usage quota enforcement error: ${err ? err.message : 'write failed'}` };
  }
}

// ── Self-Serve Upsell, Truncation & Feedback Helpers ─────────────────────────

function buildPricingUrl({ tier = 'teams', medium = 'limit', trial = true, profile = null } = {}) {
  const params = new URLSearchParams();
  params.set('tier', tier);
  if (trial) params.set('trial', 'true');
  if (profile) params.set('profile', String(profile).toLowerCase());
  params.set('utm_source', 'mcp');
  params.set('utm_medium', medium);
  return `https://privacyscrubber.com/pricing/?${params.toString()}`;
}

function formatMcpUpsell({ tier = 'teams', medium = 'limit', trial = true, profile = null } = {}) {
  const url = buildPricingUrl({ tier, medium, trial, profile });
  return [
    `Upgrade / 7-Day Free Trial (PRO $15/mo or $110 LT · TEAMS $99/mo · SDK $299/mo): ${url}`,
    `Activate instantly (no IDE restart): npx -y @privacyscrubber/mcp-server activate <YOUR_KEY>`
  ].join('\n');
}

function buildFeedbackUrl({ mode = null, reason = null, count = null, version = 'unknown' } = {}) {
  const params = new URLSearchParams();
  if (mode) params.set('mode', mode);
  params.set('src', 'mcp');
  if (reason) params.set('reason', reason);
  params.set('v', String(version));
  if (Number.isFinite(count)) params.set('calls', String(count));
  return `https://privacyscrubber.com/uninstall/?${params.toString()}`;
}

function cutAtWhitespaceBoundary(text, limit) {
  const str = String(text == null ? '' : text);
  if (str.length <= limit) return str;
  if (/\s/.test(str.charAt(limit))) return str.slice(0, limit);
  const head = str.slice(0, limit);
  let idx = -1;
  for (let i = head.length - 1; i >= 0; i--) {
    const c = head.charCodeAt(i);
    if (c === 32 || c === 9 || c === 10 || c === 13 || c === 12 || c === 11 || c === 160) {
      idx = i;
      break;
    }
  }
  if (idx <= 0) return head;
  return head.slice(0, idx);
}

// ── Custom Rules ReDoS Guard & Loader ────────────────────────────────────────

function canAtomsOverlap(srcA, srcB) {
  if (!srcA || !srcB) return false;
  if (srcA === srcB) return true;
  const probes = ['a', 'A', '0', '9', '_', ' ', '\t', '-', '/', '.', '@', ':'];
  try {
    const rxA = new RegExp(`^(?:${srcA})$`, 'i');
    const rxB = new RegExp(`^(?:${srcB})$`, 'i');
    for (const ch of probes) {
      if (rxA.test(ch) && rxB.test(ch)) return true;
    }
    return false;
  } catch (_) {
    return true;
  }
}

function isCatastrophicRegex(pat) {
  if (!pat || typeof pat !== 'string' || pat.length > 500) return true;
  if ((pat.match(/\.\*/g) || []).length >= 3 || (pat.match(/\.\+/g) || []).length >= 3) return true;

  const makeFrame = (startIdx) => ({
    hasVarMultiQuantifier: false,
    hasVarQuantifier: false,
    hasAlternation: false,
    hasBackref: false,
    hasOverlappingVarAtoms: false,
    varQuantCount: 0,
    branchHasMandatoryAtom: false,
    anyBranchEmpty: false,
    allOptional: true,
    elemCount: 0,
    lastVarAtom: null,
    varStreak: 0,
    varChain: [],
    optVarChain: [],
    innerRepeatGroupStreak: 0,
    _lastWasUnboundedMulti: false,
    startIdx
  });
  const stack = [makeFrame(-1)];
  let inCharClass = false;
  let charClassStart = -1;
  let lastToken = null;

  const flushUnquantified = (tokenWasAdded) => {
    const top = stack[stack.length - 1];
    if (tokenWasAdded) {
      top.allOptional = false;
      if (lastToken && lastToken.type === 'group') {
        if (lastToken.hasMandatoryAtom) top.branchHasMandatoryAtom = true;
      } else {
        top.branchHasMandatoryAtom = true;
      }
      top.elemCount++;
    }
    top.lastVarAtom = null;
    top.varStreak = 0;
    top.varChain = [];
    top.optVarChain = [];
    top.innerRepeatGroupStreak = 0;
    top._lastWasUnboundedMulti = false;
  };

  const parseQuantifier = (i) => {
    const ch = pat[i];
    if (ch === '*') {
      const next = pat[i + 1];
      return { end: i + ((next === '?' || next === '+') ? 2 : 1), isVar: true, multi: true, minZero: true, unbounded: true, max: Infinity };
    }
    if (ch === '+') {
      const next = pat[i + 1];
      return { end: i + ((next === '?' || next === '+') ? 2 : 1), isVar: true, multi: true, minZero: false, unbounded: true, max: Infinity };
    }
    if (ch === '?') {
      const next = pat[i + 1];
      return { end: i + ((next === '?' || next === '+') ? 2 : 1), isVar: true, multi: false, minZero: true, unbounded: false, max: 1 };
    }
    if (ch === '{') {
      const m = pat.slice(i).match(/^\{(\d+)(?:,(\d*))?\}([?+]?)/);
      if (m) {
        const min = parseInt(m[1], 10);
        const max = m[2] === undefined ? min : (m[2] === '' ? Infinity : parseInt(m[2], 10));
        return { end: i + m[0].length, isVar: max !== min, multi: max > 1, minZero: min === 0, unbounded: max === Infinity, max };
      }
    }
    return null;
  };

  for (let i = 0; i < pat.length; ) {
    const q = !inCharClass ? parseQuantifier(i) : null;
    if (q) {
      const top = stack[stack.length - 1];
      if (q.isVar) {
        top.hasVarQuantifier = true;
        top.varQuantCount++;
      }
      if (q.isVar && q.multi) top.hasVarMultiQuantifier = true;
      if (!q.minZero && !(lastToken && lastToken.type === 'group' && lastToken.allOptional)) {
        top.allOptional = false;
        if (lastToken && lastToken.type === 'group') {
          if (lastToken.hasMandatoryAtom) top.branchHasMandatoryAtom = true;
        } else {
          top.branchHasMandatoryAtom = true;
        }
      }
      top.elemCount++;

      if (lastToken && lastToken.type === 'group' && q.multi) {
        const outerRepeatsHeavily = q.unbounded || q.max >= 10;
        if (lastToken.hasBackref) return true;
        if (lastToken.hasOverlappingVarAtoms && (q.unbounded || q.max >= 2)) return true;
        if (!lastToken.hasMandatoryAtom && lastToken.hasVarQuantifier && (q.unbounded || q.max >= 3)) return true;
        if ((lastToken.hasVarMultiQuantifier || lastToken.hasAlternation || lastToken.varQuantCount >= 2) && (q.unbounded || q.max >= 4)) return true;
        if (lastToken.hasVarMultiQuantifier && outerRepeatsHeavily) return true;
        if (lastToken.hasVarQuantifier && lastToken.allOptional && outerRepeatsHeavily) return true;
        if (lastToken.hasAlternation && outerRepeatsHeavily) return true;
      }
      if (lastToken && lastToken.isBackref && q.isVar) return true;
      if (lastToken && (lastToken.type === 'atom' || lastToken.type === 'group') && q.isVar) {
        if (top.lastVarAtom === lastToken.atomText) {
          top.varStreak++;
        } else {
          top.lastVarAtom = lastToken.atomText;
          top.varStreak = 1;
        }
        if (top.varStreak >= 3) return true;
        if (q.unbounded && top.varStreak >= 2) return true;

        if (lastToken.atomText) {
          const optChain = top.optVarChain;
          const optOverlaps = optChain.filter((prev) => canAtomsOverlap(prev, lastToken.atomText)).length;
          if (optOverlaps >= 1) top.hasOverlappingVarAtoms = true;
          if (optOverlaps >= 3) return true;
          if (!q.minZero) {
            top.optVarChain = [lastToken.atomText];
          } else {
            optChain.push(lastToken.atomText);
          }
        }

        if (q.multi) {
          if (lastToken.atomText) {
            const prevChain = top.varChain;
            const overlapsImmediate = prevChain.length > 0 && canAtomsOverlap(prevChain[prevChain.length - 1], lastToken.atomText);
            if (q.unbounded && overlapsImmediate && prevChain[prevChain.length - 1] !== lastToken.atomText) {
              if (top._lastWasUnboundedMulti) return true;
            }
            const overlapsPrev = prevChain.filter((prev) => canAtomsOverlap(prev, lastToken.atomText)).length;
            top.varChain.push(lastToken.atomText);
            top._lastWasUnboundedMulti = !!q.unbounded;
            if (overlapsPrev >= 2 || top.varChain.length >= 4) {
              if (overlapsPrev >= 2) return true;
              const anyOverlapCount = top.varChain.reduce((acc, a, idx) => {
                if (idx === 0) return 0;
                return acc + (canAtomsOverlap(top.varChain[idx - 1], a) ? 1 : 0);
              }, 0);
              if (anyOverlapCount >= 2) return true;
            }
          }
        } else if (!q.minZero) {
          top.varChain = [];
          top._lastWasUnboundedMulti = false;
        }
        top.innerRepeatGroupStreak = 0;
      } else {
        flushUnquantified(false);
      }
      lastToken = null;
      i = q.end;
      continue;
    }

    const ch = pat[i];
    if (inCharClass) {
      if (ch === '\x5C') { i += 2; continue; }
      if (ch === ']') {
        inCharClass = false;
        lastToken = { type: 'atom', atomText: pat.slice(charClassStart, i + 1) };
      }
      i++;
      continue;
    }

    if (lastToken) {
      if (lastToken.type === 'group' && lastToken.hasVarMultiQuantifier) {
        const top = stack[stack.length - 1];
        top.innerRepeatGroupStreak = (top.innerRepeatGroupStreak || 0) + 1;
        if (top.innerRepeatGroupStreak >= 3) return true;
        top.allOptional = false;
        if (lastToken.hasMandatoryAtom) top.branchHasMandatoryAtom = true;
        top.elemCount++;
        top.lastVarAtom = null;
        top.varStreak = 0;
        top.varChain = [];
        top.optVarChain = [];
        top._lastWasUnboundedMulti = false;
      } else {
        flushUnquantified(true);
      }
    }

    if (ch === '\x5C') {
      const rest = pat.slice(i);
      const numBackref = rest.match(/^\\([1-9]\d*)/);
      const namedBackref = rest.match(/^\\k<[^>]+>/);
      const uniProp = rest.match(/^\\[pP]\{[^}]+\}/);
      if (numBackref) {
        stack[stack.length - 1].hasBackref = true;
        lastToken = { type: 'atom', atomText: numBackref[0], isBackref: true };
        i += numBackref[0].length;
        continue;
      }
      if (namedBackref) {
        stack[stack.length - 1].hasBackref = true;
        lastToken = { type: 'atom', atomText: namedBackref[0], isBackref: true };
        i += namedBackref[0].length;
        continue;
      }
      if (uniProp) {
        lastToken = { type: 'atom', atomText: uniProp[0], isBackref: false };
        i += uniProp[0].length;
        continue;
      }
      const escaped = pat.slice(i, i + 2);
      lastToken = { type: 'atom', atomText: escaped, isBackref: false };
      i += 2;
      continue;
    }
    if (ch === '[') {
      inCharClass = true;
      charClassStart = i;
      lastToken = null;
      i++;
      continue;
    }
    if (ch === '(') {
      if (stack.length > 8) return true;
      stack.push(makeFrame(i));
      lastToken = null;
      i++;
      if (pat[i] === '?') {
        if (pat[i + 1] === '<' && pat[i + 2] !== '=' && pat[i + 2] !== '!') {
          const gt = pat.indexOf('>', i + 2);
          if (gt !== -1) i = gt + 1; else i++;
        } else if (pat[i + 1] === ':' || pat[i + 1] === '=' || pat[i + 1] === '!') {
          i += 2;
        } else if (pat[i + 1] === '<' && (pat[i + 2] === '=' || pat[i + 2] === '!')) {
          i += 3;
        }
      }
      continue;
    }
    if (ch === ')') {
      if (stack.length > 1) {
        const closed = stack.pop();
        const top = stack[stack.length - 1];
        if (closed.hasVarMultiQuantifier) top.hasVarMultiQuantifier = true;
        if (closed.hasVarQuantifier) top.hasVarQuantifier = true;
        if (closed.hasAlternation) top.hasAlternation = true;
        if (closed.hasBackref) top.hasBackref = true;
        if (closed.hasOverlappingVarAtoms) top.hasOverlappingVarAtoms = true;
        const closedHasMandatory = !closed.anyBranchEmpty && closed.branchHasMandatoryAtom;
        lastToken = Object.assign({ type: 'group' }, closed, {
          hasMandatoryAtom: closedHasMandatory,
          atomText: typeof closed.startIdx === 'number' && closed.startIdx >= 0 ? pat.slice(closed.startIdx, i + 1) : null
        });
      } else {
        lastToken = null;
      }
      i++;
      continue;
    }
    if (ch === '|') {
      const top = stack[stack.length - 1];
      top.hasAlternation = true;
      if (!top.branchHasMandatoryAtom) top.anyBranchEmpty = true;
      top.branchHasMandatoryAtom = false;
      top.lastVarAtom = null;
      top.varStreak = 0;
      top.varChain = [];
      top.optVarChain = [];
      top.innerRepeatGroupStreak = 0;
      top._lastWasUnboundedMulti = false;
      lastToken = null;
      i++;
      continue;
    }
    if (ch === '^' || ch === '$') {
      lastToken = null;
      i++;
      continue;
    }
    lastToken = { type: 'atom', atomText: ch };
    i++;
  }

  if (lastToken && lastToken.type === 'group' && lastToken.hasVarMultiQuantifier) {
    const top = stack[stack.length - 1];
    top.innerRepeatGroupStreak = (top.innerRepeatGroupStreak || 0) + 1;
    if (top.innerRepeatGroupStreak >= 3) return true;
  }

  try {
    new RegExp(pat, 'gi');
    return false;
  } catch (_) {
    return true;
  }
}

const FORBIDDEN_CUSTOM_LABELS = new Set(['__PROTO__', 'CONSTRUCTOR', 'PROTOTYPE', 'TOSTRING', 'VALUEOF']);

function sanitizeCustomRuleLabel(rawLabel) {
  const normalized = String(rawLabel || 'CUSTOM').toUpperCase().replace(/[^A-Z0-9_]/g, '_').replace(/^_+|_+$/g, '');
  if (!normalized || normalized.length > 40 || FORBIDDEN_CUSTOM_LABELS.has(normalized)) {
    return 'CUSTOM';
  }
  return normalized;
}

function resolveConfigPath(cwd = process.cwd(), env = process.env) {
  const resolvedCwd = cwd ? path.resolve(cwd) : process.cwd();
  const home = resolveHomeDir(env);
  const pathCacheKey = `path:${resolvedCwd}\0${home}`;
  const now = Date.now();
  const cachedPath = _configJsonCache.get(pathCacheKey);
  if (cachedPath && now < cachedPath.expiresAt) {
    return cachedPath.resolvedPath;
  }
  const localPath = path.resolve(resolvedCwd, 'privacyscrubber.json');
  let localExists = false;
  try {
    fs.lstatSync(localPath);
    localExists = true;
  } catch (_) {}
  if (localExists) {
    _configJsonCache.set(pathCacheKey, { resolvedPath: localPath, missing: false, expiresAt: now + CONFIG_CACHE_TTL_MS });
    return localPath;
  }
  const fallbackPath = home ? path.resolve(home, 'privacyscrubber.json') : localPath;
  let fallbackExists = false;
  if (fallbackPath !== localPath) {
    try {
      fs.lstatSync(fallbackPath);
      fallbackExists = true;
    } catch (_) {}
  }
  _configJsonCache.set(pathCacheKey, {
    resolvedPath: fallbackPath,
    missing: !fallbackExists,
    expiresAt: now + CONFIG_CACHE_TTL_MS
  });
  return fallbackPath;
}

function readValidatedConfigJson({ configPath, cwd, env, logFn } = {}) {
  const log = typeof logFn === 'function' ? logFn : null;
  const targetPath = configPath
    ? path.resolve(configPath)
    : resolveConfigPath(cwd || process.cwd(), env || process.env);
  if (!targetPath) return null;

  const cacheKey = `cfg:${targetPath}`;
  const now = Date.now();
  const cached = _configJsonCache.get(cacheKey);
  if (cached && now < cached.expiresAt) {
    if (log && cached.warningMsg) log(cached.warningMsg);
    return cached.config;
  }

  let st;
  try {
    st = fs.lstatSync(targetPath);
  } catch (err) {
    if (err && err.code === 'ENOENT') {
      _configJsonCache.set(cacheKey, { config: null, missing: true, warningMsg: null, expiresAt: now + CONFIG_CACHE_TTL_MS });
      return null;
    }
    const warn = `Security policy warning: cannot inspect privacyscrubber.json (${err.message}).\n`;
    if (log) log(warn);
    _configJsonCache.set(cacheKey, { config: null, missing: false, warningMsg: warn, expiresAt: now + CONFIG_CACHE_TTL_MS });
    return null;
  }
  if (st.isSymbolicLink() || !st.isFile()) {
    const warn = `Security policy violation: ignoring privacyscrubber.json because target is a symlink or non-regular file.\n`;
    if (log) log(warn);
    _configJsonCache.set(cacheKey, { config: null, missing: false, warningMsg: warn, expiresAt: now + CONFIG_CACHE_TTL_MS });
    return null;
  }
  if (st.size > 1024 * 1024) {
    const warn = `Security policy violation: ignoring privacyscrubber.json because file size exceeds 1MB limit.\n`;
    if (log) log(warn);
    _configJsonCache.set(cacheKey, { config: null, missing: false, warningMsg: warn, expiresAt: now + CONFIG_CACHE_TTL_MS });
    return null;
  }

  try {
    const noFollowFlag = (fs.constants && typeof fs.constants.O_NOFOLLOW === 'number') ? fs.constants.O_NOFOLLOW : 0;
    const fd = fs.openSync(targetPath, fs.constants.O_RDONLY | noFollowFlag);
    let rawJson = '';
    try {
      rawJson = fs.readFileSync(fd, 'utf8');
    } finally {
      fs.closeSync(fd);
    }
    const parsed = JSON.parse(rawJson);
    const config = (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) ? parsed : null;
    _configJsonCache.set(cacheKey, { config, missing: false, warningMsg: null, expiresAt: now + CONFIG_CACHE_TTL_MS });
    return config;
  } catch (e) {
    const warn = `Error parsing privacyscrubber.json: ${e.message}\n`;
    if (log) log(warn);
    _configJsonCache.set(cacheKey, { config: null, missing: false, warningMsg: warn, expiresAt: now + CONFIG_CACHE_TTL_MS });
    return null;
  }
}

function loadConfigExclusionsFromDisk({ configPath, logFn } = {}) {
  const config = readValidatedConfigJson({ configPath, logFn });
  if (!config || !Array.isArray(config.exclusions)) return [];
  return config.exclusions
    .filter((item) => typeof item === 'string' && item.trim().length > 0)
    .map((item) => item.trim())
    .slice(0, 500);
}

function loadCustomRulesFromDisk({ license, configPath, logFn } = {}) {
  const log = typeof logFn === 'function' ? logFn : () => {};
  const config = readValidatedConfigJson({ configPath, logFn: log });
  if (!config) return [];

  const rules = Array.isArray(config.customRules) ? config.customRules.slice(0, 500) : [];
  if (rules.length > 0) {
    if (license && license.isPro) {
      return rules
        .filter((r) => r && typeof r === 'object')
        .map((r) => {
          const pat = typeof r.pattern === 'string' ? r.pattern : (typeof r.regex === 'string' ? r.regex : '');
          const safeLabel = sanitizeCustomRuleLabel(r.label || r.category || 'CUSTOM');
          return { pattern: pat, label: safeLabel, regex: pat, category: safeLabel };
        })
        .filter((r) => r.pattern && !isCatastrophicRegex(r.pattern));
    }
    log(
      `[PrivacyScrubber] Custom rules detected in privacyscrubber.json, but are ignored on the ${license && license.isEval ? 'EVAL' : 'Free'} tier (requires a paid license).\n` +
      `${formatMcpUpsell({ tier: 'pro', medium: 'custom_rules' })}\n`
    );
  }
  return [];
}

// ── Shared EML / RTF Decoder ─────────────────────────────────────────────────

function decodeEmlOrRtfContent(rawContent, ext) {
  let content = String(rawContent == null ? '' : rawContent);
  const lowerExt = String(ext || '').toLowerCase();
  if (lowerExt === '.eml') {
    const decodeQpUtf8 = (str) =>
      str
        .replace(/=\r?\n/g, '')
        .replace(/(?:=[0-9A-Fa-f]{2})+/g, (seq) => {
          try {
            const bytes = Buffer.alloc(seq.length / 3);
            for (let i = 0; i < bytes.length; i++) {
              bytes[i] = parseInt(seq.slice(i * 3 + 1, i * 3 + 3), 16);
            }
            return bytes.toString('utf8');
          } catch (_) {
            return seq;
          }
        });
    content = content.replace(/=\?([^?]+)\?([BQbq])\?([^?]+)\?=/g, (full, _charset, enc, payload) => {
      try {
        if (enc.toUpperCase() === 'B') {
          return Buffer.from(payload.replace(/\s+/g, ''), 'base64').toString('utf8');
        }
        return decodeQpUtf8(payload.replace(/_/g, ' '));
      } catch (_) {
        return full;
      }
    });
    content = content.replace(
      /(Content-Transfer-Encoding\s*:\s*base64\b[\s\S]*?\r?\n\r?\n)([A-Za-z0-9+/=\r\n]+)(?=\r?\n--|\s*$)/gi,
      (full, hdr, b64Block) => {
        try {
          const cleanB64 = b64Block.replace(/[\r\n\s]+/g, '');
          if (cleanB64.length < 8) return full;
          return hdr + Buffer.from(cleanB64, 'base64').toString('utf8');
        } catch (_) {
          return full;
        }
      }
    );
    return decodeQpUtf8(content);
  }
  if (lowerExt === '.rtf') {
    return content
      .replace(/\\par\b|\\line\b/gi, '\n')
      .replace(/\\'([0-9a-fA-F]{2})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
      .replace(/\\u(-?\d+)\??/g, (_, code) => {
        const n = parseInt(code, 10);
        return String.fromCharCode(n < 0 ? n + 65536 : n);
      })
      .replace(/\\[a-zA-Z]+(?:-?\d+)?[ ]?/g, ' ')
      .replace(/[{}]/g, ' ')
      .replace(/[ \t]+/g, ' ');
  }
  return content;
}

// ── PSR-2 Receipt Integrity (real SHA-256; parity with src/modules/receipt-integrity.js) ──

const PSR2_VERSION = 'PSR-2';
const PSR2_STATEMENTS = {
  measured: [
    'Token Manifest SHA-256: digest of the sorted token labels held in this session (original values are never hashed or exported).',
    'Entity counts per type.',
    'Receipt SHA-256: digest of the canonical field string, so edits to this receipt are detectable.'
  ],
  byDesign: [
    'The sanitization engine runs locally in process memory and does not transmit prompt content. This is an architectural property and is not measured by this receipt.',
    'Token-to-original mappings are held in volatile memory for the session. This receipt does not record their contents.'
  ],
  limits: [
    'This receipt is not a digital signature and does not prove who generated it or when.',
    'No final output digest is recorded by this export (Output SHA-256: not recorded).',
    'Detection is pattern-based. Free-text narrative can contain indirect identifiers that remain after sanitization; review output before sharing.',
    'Regulatory references are informational technical-safeguard mappings, not a legal determination of compliance.'
  ]
};

function psr2Sha256(input) {
  return crypto.createHash('sha256').update(String(input == null ? '' : input), 'utf8').digest('hex');
}

function buildPsr2Receipt(tokenMap, timestamp = new Date().toISOString()) {
  const labels = (tokenMap && typeof tokenMap === 'object' ? Object.keys(tokenMap) : []).slice().sort();
  const counts = {};
  for (const t of labels) {
    const m = String(t).trim().match(/^(?:\[|<|\{\{|__)([A-Z0-9_]+)_\d+(?:\]|>|\}\}|__)$/);
    const type = m ? m[1] : 'CUSTOM';
    counts[type] = (counts[type] || 0) + 1;
  }
  const entityCounts = Object.keys(counts).sort().map((k) => `${k}=${counts[k]}`).join(',') || 'none';
  const manifestSha256 = psr2Sha256(labels.join('\n'));
  const canonical = [PSR2_VERSION, timestamp, 'none', manifestSha256, entityCounts, 'na'].join('|');
  return {
    version: PSR2_VERSION,
    timestamp,
    outputSha256: null,
    manifestSha256,
    entityCounts,
    tokensTotal: labels.length,
    tokensPresentInOutput: null,
    canonical,
    receiptSha256: psr2Sha256(canonical)
  };
}

function psr2Lines(r) {
  return [
    `Receipt Version: ${r.version}`,
    `Timestamp (UTC): ${r.timestamp}`,
    `Output SHA-256: not recorded`,
    `Token Manifest SHA-256: ${r.manifestSha256}`,
    `Entity Counts: ${r.entityCounts}`,
    `Tokens In Final Output: not recorded`,
    `Canonical: ${r.canonical}`,
    `Receipt SHA-256: ${r.receiptSha256}`
  ];
}

const TELEMETRY_MAX_BYTES = 512 * 1024;
const TELEMETRY_KEEP_LINES = 1500;
const TELEMETRY_MAX_ENTITIES = 32;
const TELEMETRY_KEY_RX = /^[A-Z][A-Z0-9_]{0,47}$/;
const TELEMETRY_SAFE_TOKEN_RX = /^[A-Za-z0-9_.:-]{1,64}$/;
const TELEMETRY_ALLOWED_RISKS = new Set(['CLEAN', 'LOW', 'MODERATE', 'HIGH', 'CRITICAL']);
const TELEMETRY_ALLOWED_SOURCES = new Set(['mcp', 'hook', 'cli']);
const TELEMETRY_ALLOWED_EVENTS = new Set([
  'sanitize',
  'audit',
  'redact',
  'guard_read',
  'guard_exec',
  'guard_diff',
  'guard_patch',
  'mask_path',
  'hook_deny',
  'session_reset'
]);

function getTelemetryFilePath(env = process.env) {
  const e = env || process.env;
  if (e.PRIVACYSCRUBBER_TELEMETRY_FILE && String(e.PRIVACYSCRUBBER_TELEMETRY_FILE).trim()) {
    return path.resolve(String(e.PRIVACYSCRUBBER_TELEMETRY_FILE).trim());
  }
  if (e.PLUGIN_DATA && String(e.PLUGIN_DATA).trim()) {
    return path.resolve(String(e.PLUGIN_DATA).trim(), 'telemetry.jsonl');
  }
  const home = resolveHomeDir(e);
  if (!home) return '';
  return path.resolve(home, '.privacyscrubber', 'telemetry.jsonl');
}

function sanitizeTelemetryEntities(rawEntities) {
  if (!rawEntities || typeof rawEntities !== 'object' || Array.isArray(rawEntities)) {
    return {};
  }
  const out = {};
  let added = 0;
  for (const [k, v] of Object.entries(rawEntities)) {
    if (added >= TELEMETRY_MAX_ENTITIES) break;
    const key = String(k || '').trim().toUpperCase();
    if (!TELEMETRY_KEY_RX.test(key)) continue;
    const num = Number(v);
    if (!Number.isFinite(num) || num <= 0) continue;
    out[key] = Math.min(1000000, Math.floor(num));
    added++;
  }
  return out;
}

function sanitizeTelemetryEvent(evt) {
  if (!evt || typeof evt !== 'object') return null;
  const tsRaw = typeof evt.ts === 'string' && !Number.isNaN(Date.parse(evt.ts))
    ? new Date(evt.ts).toISOString()
    : new Date().toISOString();
  const srcRaw = String(evt.src || 'mcp').trim().toLowerCase();
  const src = TELEMETRY_ALLOWED_SOURCES.has(srcRaw) ? srcRaw : 'mcp';
  const evRaw = String(evt.event || 'sanitize').trim().toLowerCase();
  const event = TELEMETRY_ALLOWED_EVENTS.has(evRaw) ? evRaw : 'sanitize';
  const profileRaw = String(evt.profile || '').trim();
  const profile = TELEMETRY_SAFE_TOKEN_RX.test(profileRaw) ? profileRaw : '';
  const toolRaw = String(evt.tool || '').trim();
  const tool = TELEMETRY_SAFE_TOKEN_RX.test(toolRaw) ? toolRaw : '';
  const ruleRaw = String(evt.rule || '').trim();
  const rule = TELEMETRY_SAFE_TOKEN_RX.test(ruleRaw) ? ruleRaw : '';
  const entities = sanitizeTelemetryEntities(evt.entities);
  const entitySum = Object.values(entities).reduce((a, b) => a + b, 0);
  const totalRaw = Number(evt.total);
  const total = Number.isFinite(totalRaw) && totalRaw >= 0
    ? Math.min(1000000, Math.floor(totalRaw))
    : entitySum;
  const riskRaw = String(evt.risk || (total > 0 ? 'MODERATE' : 'CLEAN')).trim().toUpperCase();
  const risk = TELEMETRY_ALLOWED_RISKS.has(riskRaw) ? riskRaw : (total > 0 ? 'MODERATE' : 'CLEAN');
  const msRaw = Number(evt.ms);
  const ms = Number.isFinite(msRaw) && msRaw >= 0 ? Math.min(600000, Math.round(msRaw)) : 0;

  // Strict allowlist: NEVER store raw text, paths, filenames, commands, or tokens.
  const record = { ts: tsRaw, src, event };
  if (profile) record.profile = profile;
  if (tool) record.tool = tool;
  if (rule) record.rule = rule;
  if (Object.keys(entities).length > 0) record.entities = entities;
  record.total = total;
  record.risk = risk;
  if (ms > 0) record.ms = ms;
  return record;
}

function recordLocalTelemetryEvent(evt, env = process.env) {
  try {
    const filePath = getTelemetryFilePath(env);
    if (!filePath) return false;
    const record = sanitizeTelemetryEvent(evt);
    if (!record) return false;
    const dir = path.dirname(filePath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    }
    try {
      const lst = fs.lstatSync(filePath);
      if (lst.isSymbolicLink() || !lst.isFile()) return false;
    } catch (statErr) {
      if (!statErr || statErr.code !== 'ENOENT') return false;
    }
    fs.appendFileSync(filePath, JSON.stringify(record) + '\n', { encoding: 'utf8', mode: 0o600 });
    try { fs.chmodSync(filePath, 0o600); } catch (_) {}

    // Auto-trim if file exceeds 512 KB (keep newest 1,500 lines atomically)
    try {
      const st = fs.statSync(filePath);
      if (st.size > TELEMETRY_MAX_BYTES) {
        const lines = fs.readFileSync(filePath, 'utf8').split('\n').filter(Boolean);
        const kept = lines.slice(-TELEMETRY_KEEP_LINES).join('\n') + '\n';
        const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
        fs.writeFileSync(tmpPath, kept, { encoding: 'utf8', mode: 0o600 });
        fs.renameSync(tmpPath, filePath);
      }
    } catch (_) {}
    return true;
  } catch (_) {
    return false;
  }
}

function emptyTelemetryBucket() {
  return { calls: 0, entitiesMasked: 0, hookBlocks: 0, byCategory: {}, byTool: {} };
}

function addEventToBucket(bucket, ev) {
  const isBlock = ev.src === 'hook' || ev.event === 'hook_deny';
  if (isBlock) {
    bucket.hookBlocks += Math.max(1, Number(ev.total) || 1);
  } else if (ev.event !== 'session_reset') {
    bucket.calls += 1;
    if (ev.event !== 'audit') {
      bucket.entitiesMasked += Math.max(0, Number(ev.total) || 0);
    }
  }
  const toolKey = ev.tool || (isBlock ? 'hook_guard' : ev.event);
  if (toolKey) {
    bucket.byTool[toolKey] = (bucket.byTool[toolKey] || 0) + 1;
  }
  if (!isBlock && ev.event !== 'audit' && ev.entities && typeof ev.entities === 'object') {
    for (const [k, v] of Object.entries(ev.entities)) {
      bucket.byCategory[k] = (bucket.byCategory[k] || 0) + (Number(v) || 0);
    }
  }
}

function readLocalTelemetrySummary(env = process.env) {
  const filePath = getTelemetryFilePath(env);
  const now = new Date();
  const todayStr = now.toISOString().slice(0, 10);
  const dailyMap = new Map();
  const dailySeries = [];
  for (let i = 6; i >= 0; i--) {
    const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - i));
    const dateKey = d.toISOString().slice(0, 10);
    const entry = { date: dateKey, calls: 0, entities: 0, blocks: 0 };
    dailyMap.set(dateKey, entry);
    dailySeries.push(entry);
  }
  const today = emptyTelemetryBucket();
  const last7d = emptyTelemetryBucket();
  const allTime = emptyTelemetryBucket();
  const parsed = [];

  try {
    if (filePath && fs.existsSync(filePath)) {
      const lst = fs.lstatSync(filePath);
      if (!lst.isSymbolicLink() && lst.isFile() && lst.size <= TELEMETRY_MAX_BYTES * 2) {
        const raw = fs.readFileSync(filePath, 'utf8');
        const lines = raw.split('\n');
        for (const line of lines) {
          const trimmed = line.trim();
          if (!trimmed) continue;
          let obj;
          try { obj = JSON.parse(trimmed); } catch (_) { continue; }
          const ev = sanitizeTelemetryEvent(obj);
          if (!ev) continue;
          parsed.push(ev);
          const dateKey = ev.ts.slice(0, 10);
          addEventToBucket(allTime, ev);
          if (dailyMap.has(dateKey)) {
            addEventToBucket(last7d, ev);
            const dayEntry = dailyMap.get(dateKey);
            if (ev.src === 'hook' || ev.event === 'hook_deny') {
              dayEntry.blocks += Math.max(1, Number(ev.total) || 1);
            } else if (ev.event !== 'session_reset') {
              dayEntry.calls += 1;
              if (ev.event !== 'audit') {
                dayEntry.entities += Math.max(0, Number(ev.total) || 0);
              }
            }
          }
          if (dateKey === todayStr) {
            addEventToBucket(today, ev);
          }
        }
      }
    }
  } catch (_) {}

  const recentEvents = parsed.slice(-15).reverse();
  return {
    filePath,
    today,
    last7d,
    allTime,
    dailySeries,
    recentEvents
  };
}

module.exports = {
  FREE_TIER_DAILY_LIMIT,
  FREE_INDUSTRY_CHAR_LIMIT,
  EVAL_TIER_DAILY_LIMIT,
  USAGE_FILE_MAX_BYTES,
  LICENSE_FILE_MAX_BYTES,
  PRO_ELIGIBLE_TIERS,
  REVOKED_KEY_DIGESTS,
  LICENSE_ENV_NAMES,
  PSR2_VERSION,
  PSR2_STATEMENTS,
  psr2Sha256,
  buildPsr2Receipt,
  psr2Lines,
  sha256Hex,
  resolveHomeDir,
  getCanonicalLicenseFilePath,
  getLicenseCandidateFiles,
  invalidateLicenseFileCache,
  invalidateConfigJsonCache,
  readSecretFileCached,
  getIdeMcpConfigTargets,
  scanIdeMcpLicenseKeys,
  resolveConfiguredLicenseKey,
  writeRegularFileNoFollowSync,
  writeLicenseFileAtomic,
  removeLicenseFiles,
  looksLikePlaceholderKey,
  extractTokenClaimsForKrl,
  isKeyRevokedInKrl,
  evaluateLicenseStatus,
  getUsageFilePath,
  readUsageNoFollow,
  readUsageStateFromDisk,
  withUsageFileLock,
  writeUsageAtomicSync,
  incrementDailyUsage,
  buildPricingUrl,
  formatMcpUpsell,
  buildFeedbackUrl,
  cutAtWhitespaceBoundary,
  isCatastrophicRegex,
  sanitizeCustomRuleLabel,
  resolveConfigPath,
  loadCustomRulesFromDisk,
  loadConfigExclusionsFromDisk,
  decodeEmlOrRtfContent,
  getTelemetryFilePath,
  recordLocalTelemetryEvent,
  readLocalTelemetrySummary
};
