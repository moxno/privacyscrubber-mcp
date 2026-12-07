'use strict';

/**
 * Shared MCP runtime utilities for index.js, install.js, and pii-masking-run.js.
 * Pure Node.js standard library; zero external dependencies; 0 bytes network egress.
 */

const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { Transform } = require('stream');

const FREE_TIER_DAILY_LIMIT = 100;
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
  'ee932ece77a211c832223703a9b3ed87a55d5345b89151bdac5fd111286dc5eb'
]);

const LICENSE_ENV_NAMES = [
  'PRIVACYSCRUBBER_KEY',
  'PRIVACYSCRUBBER_LICENSE_KEY',
  'ZTDS_LICENSE',
  'ZTDS_LICENSE_KEY'
];

let usageTmpCounter = 0;
const _licenseFileCache = new Map();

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

function invalidateLicenseFileCache() {
  _licenseFileCache.clear();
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
  let st;
  try {
    st = fs.lstatSync(filePath);
  } catch (_) {
    _licenseFileCache.delete(filePath);
    return '';
  }
  if (st.isSymbolicLink() || !st.isFile() || st.size <= 0 || st.size > maxBytes) {
    _licenseFileCache.delete(filePath);
    return '';
  }
  const cached = _licenseFileCache.get(filePath);
  if (cached && cached.mtimeMs === st.mtimeMs && cached.size === st.size) {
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
  if (lm && lm.REVOKED_KEY_DIGESTS) {
    try {
      for (const d of lm.REVOKED_KEY_DIGESTS) digestSet.add(String(d).toLowerCase());
    } catch (_) {}
  }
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
      specializedProfiles: false,
      expired: false,
      revoked: false,
      placeholder: true,
      error: 'Placeholder license key.'
    };
  }

  if (isKeyRevokedInKrl(key, null, lm)) {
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
      specializedProfiles: false,
      expired: false,
      revoked: true,
      placeholder: false,
      error: 'License key has been revoked.'
    };
  }

  const result = (lm && typeof lm.validate === 'function')
    ? lm.validate(key)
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
      specializedProfiles: false,
      expired: isExpired,
      revoked: isRevoked,
      placeholder: false,
      error: reason
    };
  }

  if (isKeyRevokedInKrl(key, result, lm)) {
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
      specializedProfiles: false,
      expired: false,
      revoked: true,
      placeholder: false,
      error: 'License key has been revoked.'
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

function withUsageFileLock(filePath, fn) {
  const lockPath = `${filePath}.lock`;
  const noFollowFlag = (fs.constants && typeof fs.constants.O_NOFOLLOW === 'number') ? fs.constants.O_NOFOLLOW : 0;
  const deadline = Date.now() + 5500;
  let lockFd = -1;
  while (lockFd === -1) {
    try {
      lockFd = fs.openSync(lockPath, fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_WRONLY | noFollowFlag, 0o600);
      try { fs.writeSync(lockFd, String(process.pid)); } catch (_) {}
      break;
    } catch (err) {
      if (!err || err.code !== 'EEXIST') throw err;
      try {
        const lst = fs.lstatSync(lockPath);
        if (lst.isSymbolicLink()) {
          throw new Error('Usage lockfile cannot be a symlink.');
        }
        if ((Date.now() - lst.mtimeMs) > 5000) {
          fs.unlinkSync(lockPath);
          continue;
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
    try { fs.unlinkSync(lockPath); } catch (_) {}
  }
}

function writeUsageAtomicSync(filePath, payloadObj) {
  const dir = path.dirname(filePath);
  const noFollowFlag = (fs.constants && typeof fs.constants.O_NOFOLLOW === 'number') ? fs.constants.O_NOFOLLOW : 0;
  usageTmpCounter = (usageTmpCounter + 1) % 1000000;
  const tmpPath = path.join(dir, `.privacyscrubber-usage.tmp.${process.pid}.${usageTmpCounter}`);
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

  const stack = [{ hasQuantifier: false, hasAlternation: false, hasBackref: false, lastVarAtom: null, varStreak: 0, varChain: [] }];
  let inCharClass = false;
  let charClassStart = -1;
  let lastToken = null;

  const flushUnquantified = () => {
    const top = stack[stack.length - 1];
    top.lastVarAtom = null;
    top.varStreak = 0;
    top.varChain = [];
  };

  const parseQuantifier = (i) => {
    const ch = pat[i];
    if (ch === '*') {
      const next = pat[i + 1];
      return { end: i + ((next === '?' || next === '+') ? 2 : 1), isVar: true, multi: true, minZero: true, unbounded: true };
    }
    if (ch === '+') {
      const next = pat[i + 1];
      return { end: i + ((next === '?' || next === '+') ? 2 : 1), isVar: true, multi: true, minZero: false, unbounded: true };
    }
    if (ch === '?') {
      const next = pat[i + 1];
      return { end: i + ((next === '?' || next === '+') ? 2 : 1), isVar: true, multi: false, minZero: true, unbounded: false };
    }
    if (ch === '{') {
      const m = pat.slice(i).match(/^\{(\d+)(?:,(\d*))?\}([?+]?)/);
      if (m) {
        const min = parseInt(m[1], 10);
        const max = m[2] === undefined ? min : (m[2] === '' ? Infinity : parseInt(m[2], 10));
        return { end: i + m[0].length, isVar: max !== min, multi: max > 1, minZero: min === 0, unbounded: max === Infinity };
      }
    }
    return null;
  };

  for (let i = 0; i < pat.length; ) {
    const q = !inCharClass ? parseQuantifier(i) : null;
    if (q) {
      const top = stack[stack.length - 1];
      if (q.multi) top.hasQuantifier = true;
      if (lastToken && lastToken.type === 'group' && q.multi) {
        if (lastToken.hasQuantifier || lastToken.hasAlternation || lastToken.hasBackref) return true;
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
        if (q.multi) {
          if (lastToken.atomText) {
            const overlapsPrev = top.varChain.filter((prev) => canAtomsOverlap(prev, lastToken.atomText)).length;
            top.varChain.push(lastToken.atomText);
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
        }
      } else {
        flushUnquantified();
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

    if (lastToken) flushUnquantified();

    if (ch === '\x5C') {
      const rest = pat.slice(i);
      const numBackref = rest.match(/^\\([1-9]\d*)/);
      const namedBackref = rest.match(/^\\k<[^>]+>/);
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
      stack.push({ hasQuantifier: false, hasAlternation: false, hasBackref: false, lastVarAtom: null, varStreak: 0, varChain: [], startIdx: i });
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
        if (closed.hasQuantifier) top.hasQuantifier = true;
        if (closed.hasAlternation) top.hasAlternation = true;
        if (closed.hasBackref) top.hasBackref = true;
        lastToken = {
          type: 'group',
          ...closed,
          atomText: typeof closed.startIdx === 'number' ? pat.slice(closed.startIdx, i + 1) : null
        };
      } else {
        lastToken = null;
      }
      i++;
      continue;
    }
    if (ch === '|') {
      const top = stack[stack.length - 1];
      top.hasAlternation = true;
      flushUnquantified();
      lastToken = null;
      i++;
      continue;
    }
    lastToken = { type: 'atom', atomText: ch };
    i++;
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
  const localPath = path.resolve(cwd, 'privacyscrubber.json');
  try {
    if (fs.existsSync(localPath)) return localPath;
  } catch (_) {}
  const home = resolveHomeDir(env);
  return home ? path.resolve(home, 'privacyscrubber.json') : localPath;
}

function loadCustomRulesFromDisk({ license, configPath, logFn } = {}) {
  const log = typeof logFn === 'function' ? logFn : () => {};
  const targetPath = configPath || resolveConfigPath();
  if (!targetPath) return [];

  let st;
  try {
    st = fs.lstatSync(targetPath);
  } catch (err) {
    if (err && err.code === 'ENOENT') return [];
    log(`Security policy warning: cannot inspect privacyscrubber.json (${err.message}).\n`);
    return [];
  }
  if (st.isSymbolicLink() || !st.isFile()) {
    log(`Security policy violation: ignoring privacyscrubber.json because target is a symlink or non-regular file.\n`);
    return [];
  }
  if (st.size > 1024 * 1024) {
    log(`Security policy violation: ignoring privacyscrubber.json because file size exceeds 1MB limit.\n`);
    return [];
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
    const config = JSON.parse(rawJson);
    const rules = Array.isArray(config?.customRules) ? config.customRules.slice(0, 500) : [];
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
  } catch (e) {
    log(`Error parsing privacyscrubber.json: ${e.message}\n`);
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

// ── Shared Streaming Token Replacer & Sliding-Window Detokenizer ─────────────

const STREAM_LABEL_ALIASES_FALLBACK = {
  NAME: ['NAME', 'NAMES', 'USERNAME', 'USER_NAME', 'USER', 'USERS', 'CLIENTNAME', 'CLIENT_NAME', 'CANDIDATE_NAME', 'FULL_NAME', 'FIRSTNAME', 'FIRST_NAME', 'LASTNAME', 'LAST_NAME', 'SURNAME', 'PATIENT', 'PACIENTE', 'DOUTOR', 'MEDICO', 'PRENOM', 'NOMBRE', 'NOMBRES', 'USUARIO', 'CLIENTE', 'NOM', 'NOMS', 'UTILISATEUR', 'NAMEN', 'BENUTZER', 'KUNDE', 'NOME', 'NOMES', 'SOBRENOME', 'COGNOME', 'UTENTE', 'NAAM', 'GEBRUIKER', 'KLANT'],
  EMAIL: ['EMAIL', 'EMAILS', 'EMAILADDR', 'EMAIL_ADDR', 'EMAILADDRESS', 'EMAIL_ADDRESS', 'EMAIL_ADR', 'MAIL', 'MAILS', 'E-MAIL', 'E_MAIL', 'CORREO', 'COURRIEL', 'CORREO_ELECTRONICO', 'CORREIO', 'MEL'],
  PHONE: ['PHONE', 'PHONES', 'PHONENUM', 'PHONE_NUM', 'PHONENUMBER', 'PHONE_NUMBER', 'TEL', 'TELS', 'TELEPHONE', 'TELEPHONES', 'TELEFONE', 'CELULAR', 'MOBILE', 'CELL', 'MOVIL', 'PORTABLE', 'HANDY', 'TELEFONI', 'CELLULARE'],
  ID: ['ID', 'IDS', 'IDNUM', 'ID_NUM', 'IDNUMBER', 'ID_NUMBER', 'IDENTIFIER', 'IDENTIFIERS', 'ARN', 'ARNS', 'PASSPORT', 'SSN', 'EIN', 'TAXID', 'TAX_ID', 'CPF', 'CNPJ', 'RG', 'CRM', 'LICENSE', 'LICENSE_PLATE', 'DEMOGRAPHIC', 'DEMOGRAPHICS', 'NUMERO', 'IDENTIFICADOR', 'PASAPORTE', 'IDENTIFIANT', 'PASSEPORT', 'IDENTIFIKATOR', 'PASS', 'IDENTIFICATORE', 'PASSAPORTO', 'PASSAPORTE'],
  FINANCIAL: ['FINANCIAL', 'FINANCIALS', 'MONEY', 'AMOUNT', 'PRICE', 'COST', 'CARD', 'CREDITCARD', 'DEBITCARD', 'ACCOUNT', 'IBAN', 'BIC', 'VALOR', 'CONTA', 'CARTAO', 'DINERO', 'CANTIDAD', 'TARJETA', 'CUENTA', 'ARGENT', 'MONTANT', 'COMPTE', 'GELD', 'BETRAG', 'KONTO'],
  ADDRESS: ['ADDRESS', 'ADDRESSES', 'STREET', 'STREET_ADDRESS', 'CITY', 'STATE', 'ZIP', 'ZIPCODE', 'ZIP_CODE', 'CEP', 'COUNTRY', 'LOCATION', 'ENDERECO', 'RUA', 'CIDADE', 'DIRECCION', 'DIRECCIONES', 'CALLE', 'CIUDAD', 'PAIS', 'ADRESSE', 'ADRESSES', 'RUE', 'VILLE', 'STRASSE', 'STADT', 'LAND'],
  DATE: ['DATE', 'DATES', 'BIRTHDAY', 'DOB', 'DATA', 'DATAS', 'NASCIMENTO', 'DATA_NASCIMENTO', 'FECHA', 'FECHAS', 'CUMPLEANOS', 'ANNIVERSAIRE', 'DATUM', 'DATEN', 'GEBURTSTAG'],
  PHI: ['PHI', 'MRN', 'NHS', 'CNS', 'SUS', 'PRONTUARIO', 'HEALTH', 'MEDICAL', 'PATIENT', 'PACIENTE'],
  SECRET: ['SECRET', 'SECRETS', 'KEY', 'KEYS', 'TOKEN', 'TOKENS', 'PASSWORD', 'PASSWORDS', 'AUTH', 'APIKEY', 'API_KEY', 'SENHA', 'SEGREDO', 'CHAVE', 'CLAVE', 'CONTRASENA', 'CLE', 'MOT_DE_PASSE', 'SCHLUESSEL', 'PASSWORT'],
  CUSTOM: ['CUSTOM', 'CUSTOMS', 'RULE', 'RULES']
};

let _registeredPiiEngineGetter = null;
function setPiiEngineGetter(fn) {
  _registeredPiiEngineGetter = typeof fn === 'function' ? fn : null;
}

function escapeRegex(str) {
  return String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function getStreamLabelAliases(label) {
  const upper = String(label || '').toUpperCase();
  const seen = new Set();
  const addAlias = (a) => {
    if (typeof a === 'string') {
      const cleaned = a.trim();
      if (cleaned) seen.add(cleaned);
    }
  };
  addAlias(label);
  addAlias(upper);
  if (_registeredPiiEngineGetter) {
    try {
      const eng = _registeredPiiEngineGetter();
      if (eng && typeof eng.getLabelAliases === 'function') {
        const list = eng.getLabelAliases(label);
        if (Array.isArray(list)) list.forEach(addAlias);
      }
    } catch (_) {}
  }
  if (STREAM_LABEL_ALIASES_FALLBACK[upper]) {
    STREAM_LABEL_ALIASES_FALLBACK[upper].forEach(addAlias);
  }
  return Array.from(seen);
}

function buildStreamReplacer(tokenMap = {}, options = {}) {
  if (!tokenMap || typeof tokenMap !== 'object' || Object.keys(tokenMap).length === 0) {
    return (text) => text || '';
  }

  const onTokenRestored = typeof options?.onTokenRestored === 'function' ? options.onTokenRestored : null;
  const lookup = new Map();
  const patterns = [];
  const sortedKeys = Object.keys(tokenMap).sort((a, b) => b.length - a.length);

  for (const k of sortedKeys) {
    const val = tokenMap[k];
    const inner = k.replace(/^(?:\[|<|\{\{?|__|\u3010|\uFF3B|\u3014|\u300C|\u300E)|(?:\]|>|\}\}?|__|\u3011|\uFF3D|\u3015|\u300D|\u300F)$/g, '');
    const match = inner.match(/^([A-Za-z_0-9]+?)[-_ ]?(\d+)$/);

    if (match) {
      const baseLabel = match[1];
      const idx = match[2];
      const normIdx = parseInt(idx, 10);
      const aliases = getStreamLabelAliases(baseLabel);
      const regexLabelVariants = aliases
        .slice()
        .sort((a, b) => b.length - a.length)
        .map((a) => escapeRegex(a).replace(/[_-]/g, '\\\\?[_-]'));
      const labelAlt = regexLabelVariants.length > 1 ? '(?:' + regexLabelVariants.join('|') + ')' : regexLabelVariants[0];
      const corePat = '[*`_~\\s]*' + labelAlt + '[*`_~]*[-_\\\\\\s]*0*' + idx + '[*`_~.,;:!?\\s]*';
      const patternStr = '(?:(?:\\[|\\\\u005[Bb]|%5[Bb]|&(?:amp;)?#0*91;|&(?:amp;)?#[xX]0*5[Bb];|&(?:amp;)?(?:lbrack|lsqb);|\u3010|\uFF3B|\u3014|\u300C|\u300E)' + corePat + '(?:\\]|\\\\u005[Dd]|%5[Dd]|&(?:amp;)?#0*93;|&(?:amp;)?#[xX]0*5[Dd];|&(?:amp;)?(?:rbrack|rsqb);|\u3011|\uFF3D|\u3015|\u300D|\u300F)|<' + corePat + '>|\\{\\{' + corePat + '\\}\\}|\\{' + corePat + '\\}|__' + corePat + '__|\\b' + labelAlt + '[-_\\s]+0*' + idx + '\\b)';
      patterns.push(patternStr);

      const normKey = (baseLabel + '_' + normIdx).toUpperCase();
      lookup.set(normKey, val);
      lookup.set(k, val);
      lookup.set(k.toUpperCase(), val);
    } else {
      const safe = escapeRegex(k);
      patterns.push(safe);
      lookup.set(k, val);
      lookup.set(k.toUpperCase(), val);
    }
  }

  for (const k of sortedKeys) {
    const val = tokenMap[k];
    const inner = k.replace(/^(?:\[|<|\{\{?|__|\u3010|\uFF3B|\u3014|\u300C|\u300E)|(?:\]|>|\}\}?|__|\u3011|\uFF3D|\u3015|\u300D|\u300F)$/g, '');
    const match = inner.match(/^([A-Za-z_0-9]+?)[-_ ]?(\d+)$/);
    if (!match) continue;
    const baseLabel = match[1];
    const normIdx = parseInt(match[2], 10);
    const aliases = getStreamLabelAliases(baseLabel);
    for (const alias of aliases) {
      const aliasUpper = alias.toUpperCase();
      const aliasNormKey = aliasUpper + '_' + normIdx;
      if (!lookup.has(aliasNormKey)) lookup.set(aliasNormKey, val);
      const normalizedSep = aliasUpper.replace(/[\s-]+/g, '_') + '_' + normIdx;
      if (!lookup.has(normalizedSep)) lookup.set(normalizedSep, val);
    }
  }

  const unifiedRegex = new RegExp('(?:' + patterns.join('|') + ')(\'s|\u2019s|s)?', 'gi');

  return function replaceTokens(text) {
    if (!text) return '';
    unifiedRegex.lastIndex = 0;
    return text.replace(unifiedRegex, (match, suffix) => {
      const coreMatch = suffix ? match.slice(0, match.length - suffix.length) : match;
      const hasOuterDelimiter = /^(?:\[|\\u005[Bb]|%5[Bb]|&(?:amp;)?#0*91;|&(?:amp;)?#[xX]0*5[Bb];|&(?:amp;)?(?:lbrack|lsqb);|\u3010|\uFF3B|\u3014|\u300C|\u300E|<|\{\{?|__)/i.test(coreMatch);
      if (!hasOuterDelimiter && /[a-z\u0430-\u044f\u0451]/.test(coreMatch)) {
        return match;
      }
      let restored = null;
      if (lookup.has(coreMatch)) {
        restored = lookup.get(coreMatch);
      } else if (lookup.has(coreMatch.toUpperCase())) {
        restored = lookup.get(coreMatch.toUpperCase());
      } else {
        const inner = coreMatch
          .replace(/^(?:\[|\\u005[Bb]|%5[Bb]|&(?:amp;)?#0*91;|&(?:amp;)?#[xX]0*5[Bb];|&(?:amp;)?(?:lbrack|lsqb);|\u3010|\uFF3B|\u3014|\u300C|\u300E|<|\{\{?|__)|(?:\]|\\u005[Dd]|%5[Dd]|&(?:amp;)?#0*93;|&(?:amp;)?#[xX]0*5[Dd];|&(?:amp;)?(?:rbrack|rsqb);|\u3011|\uFF3D|\u3015|\u300D|\u300F|>|\}\}?|__)$/gi, '')
          .replace(/[*`~]+/g, '')
          .replace(/^[_\s]+|[.,;:!?_\s]+$/g, '')
          .trim();
        const m = inner.match(/^([A-Za-z_0-9\u00C0-\u024F\u0400-\u04FF\u0590-\u05FF -]+?)[-_\\\s]*(\d+)$/);
        if (m) {
          const cleanLabel = m[1].replace(/\\([_-])/g, '$1').replace(/[\s-]+/g, '_').trim();
          const normKey = (cleanLabel + '_' + parseInt(m[2], 10)).toUpperCase();
          if (lookup.has(normKey)) {
            restored = lookup.get(normKey);
          } else {
            const rawUpper = (m[1].replace(/\\([_-])/g, '$1').trim() + '_' + parseInt(m[2], 10)).toUpperCase();
            if (lookup.has(rawUpper)) restored = lookup.get(rawUpper);
          }
        }
      }

      if (restored !== null) {
        if (onTokenRestored) {
          try { onTokenRestored({ token: match, originalValue: restored }); } catch (_) {}
        }
        const suffixOut = suffix ? (suffix === '\u2019s' ? "'s" : suffix) : '';
        return restored + suffixOut;
      }

      if (lookup.has(match)) {
        restored = lookup.get(match);
        if (onTokenRestored) {
          try { onTokenRestored({ token: match, originalValue: restored }); } catch (_) {}
        }
        return restored;
      }

      return match;
    });
  };
}

function computeTokenMapSignature(map) {
  if (!map || typeof map !== 'object') return '0:';
  const keys = Object.keys(map);
  let sig = keys.length + ':';
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i];
    sig += k + '\0' + String(map[k] ?? '') + '\x01';
  }
  return sig;
}

function collectBareTokenPrefixes(tokenMap) {
  const fullPrefixes = new Set();
  const keys = Object.keys(tokenMap || {});
  for (const k of keys) {
    const inner = k.replace(/^(?:\[|<|\{\{?|__|\u3010|\uFF3B|\u3014|\u300C|\u300E)|(?:\]|>|\}\}?|__|\u3011|\uFF3D|\u3015|\u300D|\u300F)$/g, '');
    const m = inner.match(/^([A-Za-z_0-9]+?)[-_ ]?(\d+)$/);
    if (!m) continue;
    const baseLabel = m[1];
    const idxStr = String(parseInt(m[2], 10));
    const aliases = getStreamLabelAliases(baseLabel);
    for (const alias of aliases) {
      const upper = alias.toUpperCase();
      if (!/^[A-Z][A-Z0-9_-]*$/.test(upper)) continue;
      fullPrefixes.add(`${upper}_${idxStr}`);
      fullPrefixes.add(`${upper}-${idxStr}`);
      fullPrefixes.add(`${upper}_${m[2]}`);
      fullPrefixes.add(`${upper}-${m[2]}`);
    }
  }
  return Array.from(fullPrefixes);
}

class StreamingDetokenizer {
  constructor(tokenMap = {}, options = {}) {
    this.tokenMap = tokenMap && typeof tokenMap === 'object' ? tokenMap : {};
    this.options = options || {};
    this.replacer = buildStreamReplacer(this.tokenMap, this.options);
    this.pendingBuffer = '';
    this.hasTokens = Object.keys(this.tokenMap).length > 0;
    this._lastTokenCount = Object.keys(this.tokenMap).length;
    this._lastMapSig = computeTokenMapSignature(this.tokenMap);
    this._bareTargets = collectBareTokenPrefixes(this.tokenMap);
    this.decoder = new TextDecoder('utf-8', { fatal: false });
  }

  get buffer() {
    return this.pendingBuffer;
  }

  set buffer(val) {
    this.pendingBuffer = typeof val === 'string' ? val : '';
  }

  updateTokenMap(newMap) {
    if (newMap && typeof newMap === 'object') {
      this.tokenMap = newMap;
      this.replacer = buildStreamReplacer(this.tokenMap, this.options);
      this.hasTokens = Object.keys(this.tokenMap).length > 0;
      this._lastTokenCount = Object.keys(this.tokenMap).length;
      this._lastMapSig = computeTokenMapSignature(this.tokenMap);
      this._bareTargets = collectBareTokenPrefixes(this.tokenMap);
    }
  }

  reset() {
    this.pendingBuffer = '';
  }

  _matchBareTokenHoldback(tail) {
    if (!this._bareTargets || this._bareTargets.length === 0) return -1;
    const bm = tail.match(/(?:^|[^A-Za-z0-9_])([A-Z][A-Z0-9_-]{1,40})$/);
    if (!bm) return -1;
    const candUpper = bm[1].toUpperCase();
    for (const target of this._bareTargets) {
      if (target.startsWith(candUpper) && candUpper.length < target.length) {
        return bm.index + (bm[0].length - bm[1].length);
      }
    }
    return -1;
  }

  feed(chunk) {
    if (chunk === undefined || chunk === null) return '';
    let text = '';
    if (typeof chunk === 'string') {
      text = chunk;
    } else if (chunk instanceof Uint8Array || (typeof Buffer !== 'undefined' && Buffer.isBuffer(chunk))) {
      text = this.decoder.decode(chunk, { stream: true });
    } else {
      text = String(chunk);
    }
    if (!text) return '';

    const currentSig = computeTokenMapSignature(this.tokenMap);
    if (currentSig !== this._lastMapSig) {
      this.replacer = buildStreamReplacer(this.tokenMap, this.options);
      const currentTokenCount = Object.keys(this.tokenMap).length;
      this.hasTokens = currentTokenCount > 0;
      this._lastTokenCount = currentTokenCount;
      this._lastMapSig = currentSig;
      this._bareTargets = collectBareTokenPrefixes(this.tokenMap);
    }

    if (!this.hasTokens) return text;
    this.pendingBuffer += text;

    const tailLen = 160;
    const tailRegex = /(?:\{\{[A-Za-z0-9_\-\u0410-\u044F\u0401\u0451 *`~.\\]{0,128}\}|(?:\[|【|［|〔|「|『|<|\{\{?|__|%5[Bb]|\\u005[Bb]|&(?:amp;)?(?:#0*91;|#[xX]0*5[Bb];|lbrack;|lsqb;))[A-Za-z0-9_\-\u0410-\u044F\u0401\u0451 *`~.\\]{0,128}(?:%5?|&(?:a(?:m(?:p(?:;)?)?)?)?(?:#(?:0*9?3?|[xX]0*5?[Dd]?)?|r(?:b(?:r(?:a(?:c(?:k)?)?)?)?|s(?:q(?:b)?)?)?)?)?|%[0-9A-Fa-f]?|\\(?:u(?:0(?:0(?:5)?)?)?)?|&(?:a(?:m(?:p(?:;)?)?)?)?(?:#(?:0*9?1?|[xX]0*5?)?|l(?:b(?:r(?:a(?:c(?:k)?)?)?)?|s(?:q(?:b)?)?)?)?|_)$/;
    let emitted = '';
    while (this.pendingBuffer) {
      const tail = this.pendingBuffer.length > tailLen ? this.pendingBuffer.slice(-tailLen) : this.pendingBuffer;
      const offset = this.pendingBuffer.length > tailLen ? this.pendingBuffer.length - tailLen : 0;
      const m = tail.match(tailRegex);
      if (!m) {
        const bareIdx = this._matchBareTokenHoldback(tail);
        if (bareIdx !== -1) {
          const splitIdx = offset + bareIdx;
          const safeToEmit = this.pendingBuffer.slice(0, splitIdx);
          this.pendingBuffer = this.pendingBuffer.slice(splitIdx);
          return emitted + (safeToEmit ? this.replacer(safeToEmit) : '');
        }
        emitted += this.replacer(this.pendingBuffer);
        this.pendingBuffer = '';
        return emitted;
      }
      const candidate = m[0];
      let closeLen = -1;
      let isDoubleUnderscoreClose = false;
      if (candidate.startsWith('__')) {
        const uClose = candidate.indexOf('__', 2);
        if (uClose !== -1) {
          closeLen = uClose + 2;
          isDoubleUnderscoreClose = true;
        }
      } else if (candidate.startsWith('{{')) {
        const cClose = candidate.indexOf('}}', 2);
        if (cClose !== -1) closeLen = cClose + 2;
      } else if (candidate.startsWith('{')) {
        const cClose = candidate.indexOf('}', 1);
        if (cClose !== -1) closeLen = cClose + 1;
      } else if (candidate.startsWith('\\u005b') || candidate.startsWith('\\u005B')) {
        const uniMatch = candidate.match(/\\u005[Dd]/);
        if (uniMatch) closeLen = uniMatch.index + 6;
      } else if (candidate.startsWith('%5b') || candidate.startsWith('%5B')) {
        const pctMatch = candidate.match(/%5[Dd]/);
        if (pctMatch) closeLen = pctMatch.index + 3;
      } else if (candidate.startsWith('&')) {
        const entCloseMatch = candidate.slice(1).match(/&(?:amp;)?(?:#0*93;|#[xX]0*5[Dd];|rbrack;|rsqb;)/);
        if (entCloseMatch) closeLen = 1 + entCloseMatch.index + entCloseMatch[0].length;
      } else {
        const stdClose = candidate.slice(1).match(/[\]>\u3011\uFF3D\u3015\u300D\u300F]/);
        if (stdClose) closeLen = 1 + stdClose.index + 1;
      }

      if (closeLen !== -1) {
        const closedToken = candidate.slice(0, closeLen);
        if (this.replacer(closedToken) !== closedToken) {
          const splitAfterToken = offset + m.index + closeLen;
          emitted += this.replacer(this.pendingBuffer.slice(0, splitAfterToken));
          this.pendingBuffer = this.pendingBuffer.slice(splitAfterToken);
          continue;
        }
        if (isDoubleUnderscoreClose && closeLen > 4 && !/\s/.test(candidate[closeLen - 3]) && (closeLen === candidate.length || /[\s.,;:!?)]/.test(candidate[closeLen]))) {
          const splitAfterBold = offset + m.index + closeLen;
          emitted += this.replacer(this.pendingBuffer.slice(0, splitAfterBold));
          this.pendingBuffer = this.pendingBuffer.slice(splitAfterBold);
          continue;
        }
        let openPrefixLen = 1;
        if (candidate.startsWith('__') || candidate.startsWith('{{')) {
          openPrefixLen = 2;
        } else if (candidate.startsWith('\\u005b') || candidate.startsWith('\\u005B')) {
          openPrefixLen = 6;
        } else if (candidate.startsWith('%5b') || candidate.startsWith('%5B')) {
          openPrefixLen = 3;
        } else if (candidate.startsWith('&')) {
          const om = candidate.match(/^&(?:amp;)?(?:#0*91;|#[xX]0*5[Bb];|lbrack;|lsqb;)/);
          if (om) openPrefixLen = om[0].length;
        }
        const advancePastPrefix = offset + m.index + openPrefixLen;
        emitted += this.replacer(this.pendingBuffer.slice(0, advancePastPrefix));
        this.pendingBuffer = this.pendingBuffer.slice(advancePastPrefix);
        continue;
      }
      const splitIdx = offset + m.index;
      const safeToEmit = this.pendingBuffer.slice(0, splitIdx);
      this.pendingBuffer = this.pendingBuffer.slice(splitIdx);
      return emitted + (safeToEmit ? this.replacer(safeToEmit) : '');
    }
    return emitted;
  }

  process(chunk) {
    return this.feed(chunk);
  }

  flush() {
    let text = '';
    try {
      text = this.decoder.decode(new Uint8Array(), { stream: false });
    } catch (_) {}
    if (text) this.pendingBuffer += text;
    if (!this.pendingBuffer) return '';
    const remaining = this.pendingBuffer;
    this.pendingBuffer = '';
    return this.replacer(remaining);
  }

  toNodeTransform() {
    const self = this;
    const transformStream = new Transform({
      transform(chunk, _encoding, callback) {
        try {
          const out = self.feed(chunk);
          if (out) this.push(out);
          callback();
        } catch (err) {
          callback(err);
        }
      },
      flush(callback) {
        try {
          const out = self.flush();
          if (out) this.push(out);
          callback();
        } catch (err) {
          callback(err);
        }
      },
      destroy(err, callback) {
        self.reset();
        callback(err);
      }
    });
    transformStream.detokenizer = self;
    return transformStream;
  }

  async* wrapStream(asyncIterable) {
    for await (const chunk of asyncIterable) {
      const out = this.feed(chunk);
      if (out) yield out;
    }
    const tail = this.flush();
    if (tail) yield tail;
  }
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

module.exports = {
  FREE_TIER_DAILY_LIMIT,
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
  readSecretFileCached,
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
  decodeEmlOrRtfContent,
  setPiiEngineGetter,
  buildStreamReplacer,
  StreamingDetokenizer
};
