#!/usr/bin/env node
// LicenseManager will be required below

/**
 * PrivacyScrubber MCP Server
 * Zero-Trust Data Sanitization (ZTDS) for AI IDEs (Cursor, Windsurf) and Claude Desktop.
 * 
 * Runs 100% locally. In-memory volatile token mapping. Zero server logs.
 */

import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  ListPromptsRequestSchema,
  GetPromptRequestSchema,
  ListResourcesRequestSchema,
  ListResourceTemplatesRequestSchema,
  ReadResourceRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
import { createRequire } from 'module';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

import crypto from 'crypto';
import os from 'os';

if (typeof globalThis !== 'undefined' && !globalThis.__psNodeCrypto) {
  globalThis.__psNodeCrypto = crypto;
}
import { execSync } from 'child_process';
import { Transform } from 'stream';
import zlib from 'zlib';

const require = createRequire(import.meta.url);
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Version is sourced from mcp-server/package.json.
// build.js syncs mcp-server/package.json from root package.json on every build.
// Never hardcode the version — bump package.json at root instead.
const MCP_VERSION = require('./package.json').version;

// CLI Command Intercept (init / install / setup / uninstall / doctor / star / trial / memo / help)
const rawCliArgs = process.argv.slice(2);
const cliArgs = rawCliArgs;

export const TOOLSET_NAMES = {
  core: new Set([
    'sanitize_text',
    'reveal_text',
    'sanitize_file',
    'mark_false_positive',
    'guard_session_reset'
  ]),
  agent: new Set([
    'sanitize_text',
    'reveal_text',
    'sanitize_file',
    'audit_context',
    'check_status',
    'guard_read_file',
    'guard_exec',
    'guard_git_diff',
    'guard_apply_patch',
    'guard_session_info',
    'guard_session_reset',
    'mark_false_positive'
  ]),
  ztds: new Set([
    'ztds_sanitize',
    'ztds_restore',
    'ztds_audit',
    'ztds_info',
    'ztds_reset_session'
  ]),
  full: null
};

export function resolveActiveToolset(args = rawCliArgs, env = process.env) {
  let candidate = '';
  for (let i = 0; i < args.length; i++) {
    const arg = String(args[i] || '');
    if (arg.startsWith('--toolset=')) {
      candidate = arg.slice('--toolset='.length).trim().toLowerCase();
    } else if (arg === '--toolset' && i + 1 < args.length) {
      candidate = String(args[i + 1] || '').trim().toLowerCase();
      i++;
    }
  }
  if (!candidate && env && env.PRIVACYSCRUBBER_TOOLSET) {
    candidate = String(env.PRIVACYSCRUBBER_TOOLSET).trim().toLowerCase();
  }
  if (!candidate && env && env.PLUGIN_ROOT) {
    return 'full';
  }
  if (!candidate) return 'agent';
  if (Object.prototype.hasOwnProperty.call(TOOLSET_NAMES, candidate)) {
    return candidate;
  }
  process.stderr.write(`[PrivacyScrubber MCP] Warning: Unknown toolset '${candidate}'. Valid values: core, agent, ztds, full. Defaulting to 'agent'.\n`);
  return 'agent';
}

const activeToolset = resolveActiveToolset(rawCliArgs, process.env);
const allowExposeUnmaskRpc = rawCliArgs.includes('--unsafe-expose-unmask-rpc') || process.env.PRIVACYSCRUBBER_EXPOSE_UNMASK_RPC === '1';
const allowExecUnmask = rawCliArgs.includes('--allow-exec-unmask') || process.env.PRIVACYSCRUBBER_ALLOW_EXEC_UNMASK === '1';

if (rawCliArgs.includes('--help') || rawCliArgs.includes('-h') || rawCliArgs.includes('help')) {
  console.log(`PrivacyScrubber MCP Server v${MCP_VERSION} — Local AI Firewall (Hide PII & Secrets Before LLMs See Them)`);
  console.log('\nUsage:');
  console.log('  npx @privacyscrubber/mcp-server                  Start local MCP server over stdio (default toolset: agent)');
  console.log('  npx @privacyscrubber/mcp-server --toolset=<mode> Choose exposed tools: core (5), agent (12, default), ztds (5), full (27)');
  console.log('  npx @privacyscrubber/mcp-server --unsafe-expose-unmask-rpc  Allow direct tool-argument unmasking (agent: 13, full: 28)');
  console.log('  npx @privacyscrubber/mcp-server doctor           Verify local setup (Node, engine, MCP RPC, hooks, license, IDE configs)');
  console.log('  npx @privacyscrubber/mcp-server --wrap <cmd>     Wrap any 3rd-party MCP server with automatic local PII/secret masking');
  console.log('  npx @privacyscrubber/mcp-server init             Auto-configure Claude, Cursor, Windsurf, Cline, Zed, Codex');
  console.log('  npx @privacyscrubber/mcp-server uninstall        Remove from AI IDE configurations');
  console.log('  npx @privacyscrubber/mcp-server trial            Start a free 7-day B2B TEAMS/SDK trial');
  console.log('  npx @privacyscrubber/mcp-server memo             Generate a 1-page CISO/VP approval & ROI memo');
  console.log('  npx @privacyscrubber/mcp-server star             Star PrivacyScrubber & ZTDS on GitHub');
  console.log('\nEnvironment:');
  console.log('  PRIVACYSCRUBBER_TOOLSET=core|agent|ztds|full     Override default toolset (default: agent)');
  process.exit(0);
}
if (rawCliArgs.includes('--star') || rawCliArgs.includes('star')) {
  console.log('Star PrivacyScrubber MCP & ZTDS on GitHub:');
  console.log('  - https://github.com/moxno/privacyscrubber-mcp');
  console.log('  - https://github.com/moxno/ztds.ai');
  console.log('  - CLI: gh repo star moxno/privacyscrubber-mcp && gh repo star moxno/ztds.ai');
  process.exit(0);
}
if (rawCliArgs.includes('--trial') || rawCliArgs.includes('trial')) {
  console.log('\n======================================================================');
  console.log('  PrivacyScrubber 7-Day Free B2B Trial (TEAMS & Developer SDK)');
  console.log('======================================================================');
  console.log('Unlock all 30 Specialized Industry Profiles, 30+ DevOps Secret');
  console.log('Detectors, PDF/DOCX/XLSX protection, and unlimited daily requests.');
  console.log('');
  console.log('  1. Start Instant 7-Day B2B Trial (No credit card required):');
  console.log('     https://privacyscrubber.com/pricing/?tier=teams&trial=true&utm_source=mcp_cli&utm_medium=trial_cmd');
  console.log('');
  console.log('  2. Upgrade Anytime:');
  console.log('     - TEAMS ($99/mo flat, unlimited seats):  https://privacyscrubber.com/pricing/?tier=teams&utm_source=mcp_cli');
  console.log('     - Developer SDK ($299/mo, backend/RAG):  https://privacyscrubber.com/pricing/?tier=sdk&utm_source=mcp_cli');
  console.log('     - Solo PRO ($15/mo or $110 Lifetime):    https://privacyscrubber.com/pricing/?tier=pro&utm_source=mcp_cli');
  console.log('');
  console.log('  3. Need budget or CISO approval?');
  console.log('     Run: npx @privacyscrubber/mcp-server memo');
  console.log('======================================================================\n');
  process.exit(0);
}
if (rawCliArgs.includes('--memo') || rawCliArgs.includes('memo')) {
  const tierArg = rawCliArgs.includes('--sdk') ? 'sdk' : 'teams';
  console.log(generateProcurementMemo({ targetTier: tierArg, format: 'text' }));
  process.exit(0);
}
if (rawCliArgs.includes('--hook') || rawCliArgs.includes('--wrap')) {
  await import('./pii-masking-run.js');
  await new Promise(() => {});
}
if (cliArgs[0] === 'doctor' || cliArgs[0] === '--doctor') {
  const { runDoctor } = await import('./install.js');
  const report = await runDoctor(cliArgs.slice(1));
  process.exit(report && report.ok ? 0 : 1);
}
if (rawCliArgs.some(arg => ['init', 'install', '--install', 'setup', '--setup', 'uninstall', '--uninstall', '--remove'].includes(arg))) {
  const { runInstaller } = await import('./install.js');
  const isRemove = rawCliArgs.some(arg => ['uninstall', '--uninstall', '--remove'].includes(arg));
  const forwardedArgs = rawCliArgs.filter(a => !['init', 'install', '--install', 'setup', '--setup', 'uninstall'].includes(a));
  if (isRemove && !forwardedArgs.includes('--remove') && !forwardedArgs.includes('--uninstall')) {
    forwardedArgs.push('--remove');
  }
  await runInstaller(forwardedArgs);
  process.exit(0);
}

// Lazy engine initialization — defers ~720KB regex & core engine load until first tool/engine use
const scrubberCorePath = path.resolve(__dirname, './scrubber-core.cjs');
let PrivacyScrubberCore = null;
let LicenseManager = null;
let piiEngine = null;
let _engineInitialized = false;

function ensureLicenseManager() {
  if (LicenseManager && typeof LicenseManager.validate === 'function') {
    return LicenseManager;
  }
  try {
    LicenseManager = require('./ps-license-manager.cjs');
  } catch (e) {
    try {
      LicenseManager = require('./ps-license-manager.js');
    } catch (err) {}
  }
  if (!LicenseManager || typeof LicenseManager.validate !== 'function') {
    LicenseManager = global.LicenseManager;
  }
  return LicenseManager;
}

function ensureEngineInitialized() {
  if (!_engineInitialized) {
    PrivacyScrubberCore = require(scrubberCorePath);
    ensureLicenseManager();
    PrivacyScrubberCore.init();
    try {
      piiEngine = require('./ps-pii-engine.cjs');
    } catch (e) {
      try {
        piiEngine = require('./ps-pii-engine.js');
      } catch (err) {}
    }
    _engineInitialized = true;
  }
  return { PrivacyScrubberCore, LicenseManager, piiEngine };
}

export const CANONICAL_INDUSTRY_PROFILES = [
  'General', 'Dev', 'Medical', 'Pharma', 'Biotech', 'Telecom', 'Legal', 'Compliance', 'CCPA',
  'Finance', 'Bizops', 'Sales', 'WealthMgmt', 'Insurance', 'Accounting', 'Underwriting',
  'Automotive', 'Energy', 'Hospitality', 'HR', 'Security', 'Marketing', 'Support',
  'RealEstate', 'Agents', 'Academic', 'Creative', 'Tech', 'Personal', 'Engineering'
];

export function resolveRequestedProfile(args, defaultProfile = 'General') {
  if (!args || typeof args !== 'object') args = {};
  const sec = typeof args.sector === 'string' ? args.sector.trim() : '';
  const prof = typeof args.profile === 'string' ? args.profile.trim() : '';

  let candidate = '';
  if (sec && (!prof || prof.toLowerCase() === 'general')) {
    candidate = sec;
  } else if (prof) {
    candidate = prof;
  } else if (sec) {
    candidate = sec;
  }

  if (!candidate) {
    const envProfiles = (process.env.ZTDS_PROFILES || '')
      .split(',')
      .map(s => s.trim())
      .filter(Boolean);
    candidate = envProfiles.length > 0 ? envProfiles[0] : defaultProfile;
  }

  const lower = candidate.toLowerCase();
  if (lower === 'auto') {
    ensureEngineInitialized();
    if (typeof args.text === 'string' && piiEngine && typeof piiEngine.detectVerticalProfileCandidates === 'function') {
      try {
        const candidates = piiEngine.detectVerticalProfileCandidates(args.text);
        if (Array.isArray(candidates) && candidates.length > 0 && candidates[0].id) {
          candidate = candidates[0].id;
        } else {
          candidate = defaultProfile;
        }
      } catch (_) {
        candidate = defaultProfile;
      }
    } else {
      candidate = defaultProfile;
    }
  }

  const ztdsAliasMap = {
    universal: 'General',
    baseline: 'General',
    dev_secrets: 'dev',
    privilege: 'legal'
  };
  if (ztdsAliasMap[candidate.toLowerCase()]) {
    candidate = ztdsAliasMap[candidate.toLowerCase()];
  }

  // Canonical normalization via PROFILE_ALIAS_MAP if available
  if (candidate && candidate.toLowerCase() !== 'general') {
    ensureEngineInitialized();
    if (piiEngine && piiEngine.PROFILE_ALIAS_MAP) {
      const mapped = piiEngine.PROFILE_ALIAS_MAP[candidate.toLowerCase()];
      if (mapped) {
        if (candidate.toLowerCase() === mapped.toLowerCase()) {
          return candidate;
        }
        return mapped.charAt(0).toUpperCase() + mapped.slice(1);
      }
    }
  }

  return candidate;
}

const PROFILE_PARAM_DESCRIPTION = "Privacy profile to use. 'General' (Free up to 15,000 chars), or 30 industry privacy profiles (5,000-char Free trial per check; unlimited on PRO/TEAMS/SDK): 'Dev', 'Medical', 'Pharma', 'Biotech', 'Telecom', 'Legal', 'Compliance', 'CCPA', 'Finance', 'Bizops', 'Sales', 'WealthMgmt', 'Insurance', 'Accounting', 'Underwriting', 'Automotive', 'Energy', 'Hospitality', 'HR', 'Security', 'Marketing', 'Support', 'RealEstate', 'Agents', 'Academic', 'Creative', 'Tech', 'Personal', 'Engineering'. Defaults to 'General'.";

const SECTOR_PARAM_DESCRIPTION = "Optional alias for 'profile'. The industry sector or compliance vertical to apply (e.g. 'medical', 'finance', 'legal', 'dev', 'hr', 'accounting', 'security', 'compliance', 'underwriting', 'telecom').";

const DEV_HEURISTIC_REGEX = /(?:AKIA[0-9A-Z]{16}|ghp_[a-zA-Z0-9]{36}|github_pat_[a-zA-Z0-9_]{22,}|sk-(?:ant-|proj-)?[a-zA-Z0-9_-]{20,}|AIza[0-9A-Za-z_-]{35}|-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----|Bearer\s+eyJ[a-zA-Z0-9_-]+\.[a-zA-Z0-9_-]+|(?:postgres|postgresql|mysql|mongodb|redis):\/\/[^\s"'>]+|export\s+(?:AWS_|DATABASE_|API_KEY|SECRET)|(?:^|[\s;])(?:DATABASE_URL|API_KEY|SECRET_KEY|AUTH_TOKEN)\s*=\s*\S+|const\s+\w+\s*=\s*require\(|import\s+.*\s+from\s+['"])/i;

// Volatile in-memory token map per session (multi-task agent isolation)
const agentSessions = new Map();
const MAX_CONCURRENT_SESSIONS = 200;
const MAX_SESSION_TOKENS = parseInt(process.env.PRIVACYSCRUBBER_MAX_SESSION_TOKENS || '5000', 10);

function zeroizeSessionEntry(sess) {
  if (!sess || typeof sess !== 'object') return;
  if (sess.map && typeof sess.map === 'object') {
    for (const k of Object.keys(sess.map)) {
      delete sess.map[k];
    }
  }
  if (sess.ignoreList && typeof sess.ignoreList.clear === 'function') {
    sess.ignoreList.clear();
  }
  if (sess.streamDetokenizer) {
    sess.streamDetokenizer.reset();
    if (sess.map) sess.streamDetokenizer.updateTokenMap(sess.map);
  }
}

let defaultSessionRef = null;

function getSession(sessionId = 'default') {
  const sid = (sessionId || 'default').toString().trim() || 'default';
  let session = agentSessions.get(sid);
  const now = Date.now();
  const timeoutMs = parseInt(process.env.ZTDS_SESSION_TIMEOUT_MS || '0', 10);
  if (session && timeoutMs > 0 && (now - (session.lastActive || now)) > timeoutMs) {
    zeroizeSessionEntry(session);
    session.createdAt = now;
    session.lastActive = now;
  }
  if (!session) {
    if (agentSessions.size >= MAX_CONCURRENT_SESSIONS) {
      let oldestKey = null;
      for (const k of agentSessions.keys()) {
        if (k !== 'default') {
          oldestKey = k;
          break;
        }
      }
      if (!oldestKey) oldestKey = agentSessions.keys().next().value;
      const oldestSession = agentSessions.get(oldestKey);
      zeroizeSessionEntry(oldestSession);
      if (oldestKey !== 'default') {
        agentSessions.delete(oldestKey);
      }
    }
    if (sid === 'default' && defaultSessionRef) {
      defaultSessionRef.createdAt = now;
      defaultSessionRef.lastActive = now;
      session = defaultSessionRef;
    } else {
      session = { map: {}, ignoreList: new Set(), streamDetokenizer: null, createdAt: now, lastActive: now };
      if (sid === 'default') defaultSessionRef = session;
    }
    agentSessions.set(sid, session);
  }
  session.lastActive = now;
  return session;
}

function getSessionMap(sessionId = 'default') {
  return getSession(sessionId).map;
}

function getSessionIgnoreList(sessionId = 'default') {
  return getSession(sessionId).ignoreList;
}

// Global default token map maintains 100% backward compatibility
const activeTokenMap = getSessionMap('default');
const sessionIgnoreList = getSessionIgnoreList('default');

function escapeRegex(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Builds a fast streaming token replacement function for MCP.
 * Preserves all whitespace, indentation, newlines, and code blocks.
 * Handles descending key ordering, case-insensitivity, alternative delimiters (<...>, {{...}}, __...__),
 * and possessive suffixes ('s).
 */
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
  ensureEngineInitialized();
  if (piiEngine && typeof piiEngine.getLabelAliases === 'function') {
    try {
      const list = piiEngine.getLabelAliases(label);
      if (Array.isArray(list)) list.forEach(addAlias);
    } catch (_) {}
  }
  if (STREAM_LABEL_ALIASES_FALLBACK[upper]) {
    STREAM_LABEL_ALIASES_FALLBACK[upper].forEach(addAlias);
  }
  return Array.from(seen);
}

export function buildStreamReplacer(tokenMap = {}, options = {}) {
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
      if (!lookup.has(aliasNormKey)) {
        lookup.set(aliasNormKey, val);
      }
      const normalizedSep = aliasUpper.replace(/[\s-]+/g, '_') + '_' + normIdx;
      if (!lookup.has(normalizedSep)) {
        lookup.set(normalizedSep, val);
      }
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
            if (lookup.has(rawUpper)) {
              restored = lookup.get(rawUpper);
            }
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

/**
 * Streaming Token Detokenizer with sliding window buffer for LLM chunk boundary splits.
 * Buffers partial token candidates at chunk boundaries across stdio and Server-Sent Events,
 * preventing character loss and token corruption.
 */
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

export class StreamingDetokenizer {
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

    if (text) {
      this.pendingBuffer += text;
    }

    if (!this.pendingBuffer) return '';
    const remaining = this.pendingBuffer;
    this.pendingBuffer = '';
    return this.replacer(remaining);
  }

  toNodeTransform() {
    const self = this;
    const transformStream = new Transform({
      transform(chunk, encoding, callback) {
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
    let lastOpenAIChunk = null;
    let lastResponsesDeltaChunk = null;
    let lastAnthropicDeltaChunk = null;
    let lastAnthropicJsonChunk = null;
    const toolCallDetoks = new Map();
    const responsesJsonDetoks = new Map();
    let anthropicJsonDetok = null;
    let cachedJsonMap = null;
    let cachedJsonSig = null;

    const getJsonEscapedMap = () => {
      const sig = computeTokenMapSignature(this.tokenMap);
      if (!cachedJsonMap || cachedJsonSig !== sig) {
        const out = {};
        for (const [k, v] of Object.entries(this.tokenMap || {})) {
          out[k] = JSON.stringify(String(v ?? '')).slice(1, -1);
        }
        cachedJsonMap = out;
        cachedJsonSig = sig;
      }
      return cachedJsonMap;
    };

    const getMapDetok = (store, key) => {
      let d = store.get(key);
      const jMap = getJsonEscapedMap();
      if (!d) {
        d = { detok: new StreamingDetokenizer(jMap, this.options), lastChunk: null, lastEntry: null };
        store.set(key, d);
      } else {
        d.detok.updateTokenMap(jMap);
      }
      return d;
    };

    for await (const chunk of asyncIterable) {
      if (chunk === null || chunk === undefined) continue;
      if (chunk && typeof chunk === 'object' && Array.isArray(chunk.choices)) {
        const choice0 = chunk.choices[0];
        if (!choice0 || typeof choice0 !== 'object') {
          yield chunk;
          continue;
        }
        let nextChoice = choice0;
        let choiceModified = false;
        let suppressChunk = false;
        const d = choice0.delta;

        if (d && typeof d === 'object') {
          let nextDelta = d;
          let deltaModified = false;

          if (typeof d.content === 'string') {
            lastOpenAIChunk = chunk;
            const restored = this.feed(d.content);
            if (restored) {
              nextDelta = { ...nextDelta, content: restored };
              deltaModified = true;
            } else if (!Array.isArray(d.tool_calls) && !choice0.finish_reason && !d.role) {
              suppressChunk = true;
            }
          }

          if (!suppressChunk && Array.isArray(d.tool_calls)) {
            const nextToolCalls = [];
            for (let i = 0; i < d.tool_calls.length; i++) {
              const tc = d.tool_calls[i];
              if (!tc || typeof tc !== 'object') {
                nextToolCalls.push(tc);
                continue;
              }
              if (tc.function && typeof tc.function.arguments === 'string') {
                const idxKey = tc.index !== undefined ? tc.index : i;
                const entry = getMapDetok(toolCallDetoks, idxKey);
                entry.lastChunk = chunk;
                entry.lastEntry = tc;
                const restoredArgs = entry.detok.feed(tc.function.arguments);
                if (restoredArgs || tc.id || tc.type || tc.function.name || d.tool_calls.length > 1) {
                  nextToolCalls.push({
                    ...tc,
                    function: { ...tc.function, arguments: restoredArgs }
                  });
                }
              } else {
                nextToolCalls.push(tc);
              }
            }
            if (nextToolCalls.length > 0) {
              nextDelta = { ...nextDelta, tool_calls: nextToolCalls };
              deltaModified = true;
            } else if (typeof d.content !== 'string' && !choice0.finish_reason) {
              suppressChunk = true;
            }
          }

          if (deltaModified) {
            nextChoice = { ...nextChoice, delta: nextDelta };
            choiceModified = true;
          }
        }

        if (choice0.finish_reason) {
          const remContent = this.flush();
          if (remContent) {
            const baseChunk = lastOpenAIChunk || chunk;
            const clonedChoices = baseChunk.choices.map((c, idx) =>
              idx === 0 ? { ...c, finish_reason: null, delta: { content: remContent } } : c
            );
            yield { ...baseChunk, choices: clonedChoices };
          }
          for (const [idxKey, entry] of toolCallDetoks.entries()) {
            const remArgs = entry.detok.flush();
            if (remArgs) {
              const baseChunk = entry.lastChunk || chunk;
              const tcTemplate = entry.lastEntry || {};
              yield {
                ...baseChunk,
                choices: [{
                  index: 0,
                  finish_reason: null,
                  delta: {
                    tool_calls: [{
                      index: typeof idxKey === 'number' ? idxKey : 0,
                      function: { arguments: remArgs },
                      ...(tcTemplate.id ? { id: tcTemplate.id } : {})
                    }]
                  }
                }]
              };
            }
          }
        }

        if (!suppressChunk) {
          if (choiceModified) {
            const clonedChoices = chunk.choices.map((c, idx) => idx === 0 ? nextChoice : c);
            yield { ...chunk, choices: clonedChoices };
          } else {
            yield chunk;
          }
        }
        continue;
      }

      if (chunk && typeof chunk === 'object' && typeof chunk.type === 'string' && chunk.type.startsWith('response.')) {
        if (chunk.type === 'response.output_text.delta' && typeof chunk.delta === 'string') {
          lastResponsesDeltaChunk = chunk;
          const restored = this.feed(chunk.delta);
          if (restored) {
            yield { ...chunk, delta: restored };
          }
          continue;
        }
        if (chunk.type === 'response.output_text.done' && typeof chunk.text === 'string') {
          const remaining = this.flush();
          if (remaining && lastResponsesDeltaChunk) {
            yield { ...lastResponsesDeltaChunk, delta: remaining };
          }
          yield { ...chunk, text: this.replacer(chunk.text) };
          continue;
        }
        if (chunk.type === 'response.function_call_arguments.delta' && typeof chunk.delta === 'string') {
          const key = chunk.item_id || chunk.output_index || 0;
          const entry = getMapDetok(responsesJsonDetoks, key);
          entry.lastChunk = chunk;
          const restored = entry.detok.feed(chunk.delta);
          if (restored) {
            yield { ...chunk, delta: restored };
          }
          continue;
        }
        if (chunk.type === 'response.function_call_arguments.done') {
          const key = chunk.item_id || chunk.output_index || 0;
          const entry = responsesJsonDetoks.get(key);
          if (entry) {
            const remaining = entry.detok.flush();
            if (remaining && entry.lastChunk) {
              yield { ...entry.lastChunk, delta: remaining };
            }
          }
          if (typeof chunk.arguments === 'string') {
            const jsonReplacer = buildStreamReplacer(getJsonEscapedMap(), this.options);
            yield { ...chunk, arguments: jsonReplacer(chunk.arguments) };
            continue;
          }
        }
        yield chunk;
        continue;
      }

      if (chunk && typeof chunk === 'object' && typeof chunk.type === 'string' && (
        chunk.type === 'content_block_delta' ||
        chunk.type === 'content_block_start' ||
        chunk.type === 'content_block_stop' ||
        chunk.type === 'message_start' ||
        chunk.type === 'message_delta' ||
        chunk.type === 'message_stop'
      )) {
        if (chunk.type === 'content_block_delta' && chunk.delta && chunk.delta.type === 'text_delta' && typeof chunk.delta.text === 'string') {
          lastAnthropicDeltaChunk = chunk;
          const restored = this.feed(chunk.delta.text);
          if (restored) {
            yield { ...chunk, delta: { ...chunk.delta, text: restored } };
          }
          continue;
        }
        if (chunk.type === 'content_block_delta' && chunk.delta && chunk.delta.type === 'input_json_delta' && typeof chunk.delta.partial_json === 'string') {
          lastAnthropicJsonChunk = chunk;
          if (!anthropicJsonDetok) {
            anthropicJsonDetok = new StreamingDetokenizer(getJsonEscapedMap(), this.options);
          } else {
            anthropicJsonDetok.updateTokenMap(getJsonEscapedMap());
          }
          const restored = anthropicJsonDetok.feed(chunk.delta.partial_json);
          if (restored) {
            yield { ...chunk, delta: { ...chunk.delta, partial_json: restored } };
          }
          continue;
        }
        if (chunk.type === 'content_block_stop' || chunk.type === 'message_stop') {
          if (this.pendingBuffer) {
            const remaining = this.flush();
            if (remaining && lastAnthropicDeltaChunk) {
              yield { ...lastAnthropicDeltaChunk, delta: { ...lastAnthropicDeltaChunk.delta, text: remaining } };
            }
          }
          if (anthropicJsonDetok && anthropicJsonDetok.pendingBuffer) {
            const remJson = anthropicJsonDetok.flush();
            if (remJson && lastAnthropicJsonChunk) {
              yield { ...lastAnthropicJsonChunk, delta: { ...lastAnthropicJsonChunk.delta, partial_json: remJson } };
            }
          }
        }
        yield chunk;
        continue;
      }

      let text = '';
      if (typeof chunk === 'string') {
        text = chunk;
      } else if (typeof chunk?.text === 'string') {
        text = chunk.text;
      } else if (typeof chunk?.content === 'string') {
        text = chunk.content;
      } else if (chunk instanceof Uint8Array || (typeof Buffer !== 'undefined' && Buffer.isBuffer(chunk))) {
        text = chunk;
      } else {
        text = String(chunk);
      }

      const emitted = this.feed(text);
      if (emitted) yield emitted;
    }

    const finalChunk = this.flush();
    if (finalChunk) {
      if (lastOpenAIChunk) {
        const clonedChoices = lastOpenAIChunk.choices.map((c, idx) =>
          idx === 0 ? { ...c, delta: { ...c.delta, content: finalChunk } } : c
        );
        yield { ...lastOpenAIChunk, choices: clonedChoices };
      } else if (lastResponsesDeltaChunk) {
        yield { ...lastResponsesDeltaChunk, delta: finalChunk };
      } else if (lastAnthropicDeltaChunk) {
        yield { ...lastAnthropicDeltaChunk, delta: { ...lastAnthropicDeltaChunk.delta, text: finalChunk } };
      } else {
        yield finalChunk;
      }
    }
    for (const [idxKey, entry] of toolCallDetoks.entries()) {
      const remArgs = entry.detok.flush();
      if (remArgs) {
        const baseChunk = entry.lastChunk || {};
        const tcTemplate = entry.lastEntry || {};
        yield {
          ...baseChunk,
          choices: [{
            index: 0,
            finish_reason: null,
            delta: {
              tool_calls: [{
                index: typeof idxKey === 'number' ? idxKey : 0,
                function: { arguments: remArgs },
                ...(tcTemplate.id ? { id: tcTemplate.id } : {})
              }]
            }
          }]
        };
      }
    }
    for (const [, entry] of responsesJsonDetoks.entries()) {
      const rem = entry.detok.flush();
      if (rem && entry.lastChunk) {
        yield { ...entry.lastChunk, delta: rem };
      }
    }
    if (anthropicJsonDetok && anthropicJsonDetok.pendingBuffer) {
      const remJson = anthropicJsonDetok.flush();
      if (remJson && lastAnthropicJsonChunk) {
        yield { ...lastAnthropicJsonChunk, delta: { ...lastAnthropicJsonChunk.delta, partial_json: remJson } };
      }
    }
  }
}

export function getStreamDetokenizer(sessionId = 'default') {
  const session = getSession(sessionId);
  if (!session.streamDetokenizer) {
    session.streamDetokenizer = new StreamingDetokenizer(session.map);
  } else {
    session.streamDetokenizer.updateTokenMap(session.map);
  }
  return session.streamDetokenizer;
}

function reverseTokens(text, map) {
  if (!text || typeof text !== 'string' || !map || Object.keys(map).length === 0) return text;
  ensureEngineInitialized();
  if (PrivacyScrubberCore && typeof PrivacyScrubberCore.unscrubText === 'function') {
    const res = PrivacyScrubberCore.unscrubText(text, map);
    return (res && typeof res.restoredText === 'string') ? res.restoredText : (typeof res === 'string' ? res : text);
  }
  let result = text;
  for (const [token, original] of Object.entries(map)) {
    if (result.includes(token)) {
      result = result.replaceAll(token, original);
    }
  }
  return result;
}

function reverseTokensShellSafe(command, map) {
  if (!command || typeof command !== 'string' || !map || Object.keys(map).length === 0) return command;
  const sortedTokens = Object.keys(map).filter(Boolean).sort((a, b) => b.length - a.length);
  if (sortedTokens.length === 0) return command;

  let out = '';
  let quoteState = 'none'; // 'none' | 'single' | 'double'

  for (let i = 0; i < command.length; ) {
    let matchedToken = null;
    for (let t = 0; t < sortedTokens.length; t++) {
      if (command.startsWith(sortedTokens[t], i)) {
        matchedToken = sortedTokens[t];
        break;
      }
    }

    if (matchedToken !== null) {
      const val = String(map[matchedToken] ?? '');
      if (/[\0\r\n]/.test(val)) {
        throw new Error('Security policy violation — restored token contains control or newline characters unsafe for shell execution.');
      }
      if (quoteState === 'single') {
        out += val.replace(/'/g, "'\\''");
      } else if (quoteState === 'double') {
        out += val.replace(/[\\"$`]/g, '\\$&');
      } else {
        out += "'" + val.replace(/'/g, "'\\''") + "'";
      }
      i += matchedToken.length;
      continue;
    }

    const ch = command[i];
    if (quoteState === 'none') {
      if (ch === '\x5C' && i + 1 < command.length) {
        out += ch + command[i + 1];
        i += 2;
        continue;
      }
      if (ch === "'") quoteState = 'single';
      else if (ch === '"') quoteState = 'double';
      out += ch;
      i++;
    } else if (quoteState === 'single') {
      if (ch === "'") quoteState = 'none';
      out += ch;
      i++;
    } else {
      if (ch === '\x5C' && i + 1 < command.length) {
        out += ch + command[i + 1];
        i += 2;
        continue;
      }
      if (ch === '"') quoteState = 'none';
      out += ch;
      i++;
    }
  }
  return out;
}

// ANSI terminal color helpers
const colors = {
  yellowBold: '\x1b[1;33m',
  yellow: '\x1b[33m',
  cyanBold: '\x1b[1;36m',
  cyan: '\x1b[36m',
  greenBold: '\x1b[1;32m',
  redBold: '\x1b[1;31m',
  dim: '\x1b[2m',
  reset: '\x1b[0m'
};

// Helper to log to stderr (preserves stdout strictly for JSON-RPC MCP protocol messages)
function mcpLog(msg) {
  process.stderr.write(msg);
}

// Secrets detection patterns — defined once here, shared by detectSecrets() and performSanitization()
const DEVOPS_SECRETS_DETECTOR = [
    { name: 'Private Cryptographic Key (PEM Block)', regex: /-----BEGIN (?:RSA |EC |PGP |DSA |OPENSSH |ENCRYPTED )?PRIVATE KEY(?: BLOCK)?-----[\s\S]{10,8192}?-----END (?:RSA |EC |PGP |DSA |OPENSSH |ENCRYPTED )?PRIVATE KEY(?: BLOCK)?-----/g, label: 'SECRET' },
    { name: 'Private Cryptographic Key (Header)', regex: /-----BEGIN (?:RSA |EC |PGP |DSA |OPENSSH |ENCRYPTED )?PRIVATE KEY(?: BLOCK)?-----/g, label: 'SECRET' },
    { name: 'AWS Secret Access Key', regex: /(?:(?<=\b(?:aws_secret_access_key|aws_secret_key|secret_access_key)[ \t]{0,4}[:=][ \t]{0,4}['"]?)|(?<=\b(?:AKIA|ASIA|AGPA|AIDA|AROA|AIPA)[A-Z0-9]{12,28}[ \t]{0,4}[/|,][ \t]{0,4}))[A-Za-z0-9/+=]{40}(?=['"\s,;]|$)/gi, label: 'AWS_KEY' },
    { name: 'AWS Credentials', regex: /\b(?:AKIA|ASIA|AGPA|AIDA|AROA|AIPA)[A-Z0-9]{12,28}\b/g, label: 'AWS_KEY' },
    { name: 'Google Cloud / Gemini API Key', regex: /\bAIza[0-9A-Za-z_-]{35}\b/g, label: 'API_TOKEN' },
    { name: 'Anthropic API Key', regex: /\bsk-ant-(?:api\d{2}|admin\d{0,2}|sid\d{2}|oat\d{2}|ort\d{2})-[a-zA-Z0-9_-]{16,160}\b/g, label: 'API_TOKEN' },
    { name: 'HuggingFace / Perplexity API Key', regex: /\b(?:hf_[a-zA-Z0-9]{20,64}|pplx-[a-zA-Z0-9]{24,64})\b/g, label: 'API_TOKEN' },
    { name: 'SendGrid API Key', regex: /\bSG\.[a-zA-Z0-9_-]{16,32}\.[a-zA-Z0-9_-]{32,64}\b/g, label: 'API_TOKEN' },
    { name: 'Postman API Key', regex: /\bPMAK-[a-fA-F0-9]{24}-[a-fA-F0-9]{34}\b/g, label: 'API_TOKEN' },
    { name: 'GitHub Fine-Grained PAT', regex: /\bgithub_pat_[a-zA-Z0-9]{20,30}_[a-zA-Z0-9]{40,80}\b/g, label: 'API_TOKEN' },
    { name: 'Slack Enterprise / Refresh Token', regex: /\bxoxe\.xox[baprs]-\d-[a-zA-Z0-9-]{10,}\b|\bxox[eapbrs]-[a-zA-Z0-9-]{10,}\b/g, label: 'API_TOKEN' },
    { name: 'Telegram Bot API Token', regex: /\b\d{8,10}:AA[A-Za-z0-9_-]{33}\b/g, label: 'API_TOKEN' },
    { name: 'Age Encryption Secret Key', regex: /\bAGE-SECRET-KEY-1[A-Z0-9]{58}\b/g, label: 'SECRET' },
    { name: 'Modern Cloud & AI Platform Key', regex: /\b(?:sbp_[a-fA-F0-9]{40}|dop_v1_[a-fA-F0-9]{64}|doo_v1_[a-fA-F0-9]{64}|dp\.(?:st|pt|ct|sa)\.[a-zA-Z0-9_-]{20,}|lin_api_[a-zA-Z0-9]{32,64}|ntn_[a-zA-Z0-9]{32,64}|secret_[a-zA-Z0-9]{32,64}|gsk_[a-zA-Z0-9]{32,64}|r8_[a-zA-Z0-9]{24,64}|tvly-[a-zA-Z0-9_-]{20,64}|fc-[a-fA-F0-9]{32}|dapi[a-fA-F0-9]{32}(?:-\d)?|re_[a-zA-Z0-9_]{20,64}|napi_[a-zA-Z0-9]{32,64}|[a-zA-Z0-9]{14}\.atlasv1\.[a-zA-Z0-9]{50,80}|pypi-[A-Za-z0-9_-]{16,128}|whsec_[A-Za-z0-9+/=_-]{24,128}|shpat_[a-fA-F0-9]{32}|shpss_[a-fA-F0-9]{32}|shpca_[a-fA-F0-9]{32}|shppa_[a-fA-F0-9]{32}|hvs\.[A-Za-z0-9_-]{24,128}|hvb\.[A-Za-z0-9_-]{24,128}|glsa_[A-Za-z0-9]{32}_[A-Fa-f0-9]{8}|glc_[A-Za-z0-9+/=_-]{20,128}|pscale_tkn_[A-Za-z0-9_.-]{20,64}|pscale_pw_[A-Za-z0-9_.-]{20,64}|pat[A-Za-z0-9]{14}\.[a-fA-F0-9]{64}|pat-(?:na1|eu1)-[a-fA-F0-9]{8}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{12}|sq0atp-[A-Za-z0-9_-]{22,64}|sq0csp-[A-Za-z0-9_-]{32,64}|NRAK-[A-Z0-9]{27}|v1\.0-[a-fA-F0-9]{24}-[a-fA-F0-9]{16,160}|ATATT3xFfGF0[A-Za-z0-9+/=_-]{24,128}|tskey-(?:auth|api|client)-[A-Za-z0-9_-]{20,96}|sntry[su]_[A-Za-z0-9+/=_-]{32,160}|(?:pk|sk)\.eyJ1[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{16,}|key-[a-f0-9]{32}|[a-fA-F0-9]{32}-us\d{1,2})\b/g, label: 'API_TOKEN' },
    { name: 'Twilio Account SID / API Key', regex: /\b(?:AC|SK)[a-fA-F0-9]{32}\b/g, label: 'API_TOKEN' },
    { name: 'Bcrypt / Argon2 Password Hash', regex: /(?<![A-Za-z0-9])(?:\$2[aby]\$\d{2}\$[./A-Za-z0-9=]{20,60}|\$argon2(?:id|i|d)\$[^\s"']{15,120})/g, label: 'SECRET' },
    { name: 'JSON Web Token (JWT)', regex: /\beyJ[a-zA-Z0-9_-]+\.[a-zA-Z0-9_-]+\.[a-zA-Z0-9_-]+\b/g, label: 'JWT_TOKEN' },
    { name: 'API Token/Key (GitHub/Slack/NPM)', regex: /\b(?:ghp|gho|ghu|ghs|ghr|glpat|npm|xox[baprs])[-_][A-Za-z0-9_-]{10,}\b/g, label: 'API_TOKEN' },
    { name: 'Stripe API Key', regex: /\b(?:[rs]k)_(?:test|live)_[a-zA-Z0-9]{10,}\b/g, label: 'STRIPE_KEY' },
    { name: 'OpenAI Project API Key', regex: /\b(?:sk|pk)-(?:proj-|svcacct-|admin-|none-)?[a-zA-Z0-9_-]{16,}\b/gi, label: 'OPENAI_KEY' },
    { name: 'Slack / Discord Incoming Webhook URL', regex: /\bhttps:\/\/(?:hooks\.slack\.com\/services\/T[A-Z0-9_]+\/B[A-Z0-9_]+\/[A-Za-z0-9_-]+|(?:ptb\.|canary\.)?discord(?:app)?\.com\/api\/webhooks\/\d{17,20}\/[A-Za-z0-9_-]{60,70})\b/gi, label: 'SECRET' },
    { name: 'Azure Connection String / SAS Token', regex: /(?:DefaultEndpointsProtocol=https?;AccountName=[^;\s"']+;AccountKey=[A-Za-z0-9+/=]{20,}(?:;EndpointSuffix=[^;\s"']+)?|Endpoint=sb:\/\/[^;\s"']+;SharedAccessKeyName=[^;\s"']+;SharedAccessKey=[A-Za-z0-9+/=]{16,}|\bSharedAccessSignature=sr=[^\s"']+&sig=[A-Za-z0-9%/+=]{16,}|\bAccountKey=[A-Za-z0-9+/=]{40,88}==)/gi, label: 'SECRET' },
    { name: 'Database Connection URI', regex: /\b(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis|amqp|mssql):\/\/[^\s"']+/gi, label: 'DB_URI' },
    { name: 'Embedded Credentials URI', regex: /\b(?:h(?:tt|xx)ps?|s?f(?:t|x)p|wss?):\/\/[a-zA-Z0-9_.%+-]+:[^\s/:"']+@[a-zA-Z0-9_.-]+(?:(?:\[\.\]|\(\.\))[a-zA-Z0-9_.-]+)*(?::\d+)?(?:\/[^\s"']*)?/gi, label: 'SECRET' },
    { name: 'URL Query Parameter Secret', regex: /(?<=[?&](?:api_key|apikey|access_token|client_secret|auth_token|token|secret|password|private_key)=)[^\s"'\x26#)>]{8,}/gi, label: 'SECRET' },
    { name: 'CLI Credential Flag / Curl User Auth', regex: /(?:\bcurl\b[^\r\n]*?\s(?:-u|--user)\s+["']?[A-Za-z0-9_.+-]+:[^\s"']+|\b(?:--password|--api-key|--apikey|--access-token|--auth-token|--client-secret|--secret-key|--private-key)(?:=|\s+)["']?[^\s"']{6,}["']?)/gi, label: 'SECRET' },
    { name: 'HTTP API Key Header', regex: /\b(?:X-API-Key|X-Amz-Security-Token|X-Functions-Key|X-Shopify-Access-Token|X-Auth-Token|Api-Key)\s*:\s*["']?[A-Za-z0-9_.\-~+/=]{12,}["']?/gi, label: 'SECRET' },
    { name: 'Docker Registry Auth / K8s Secret Base64', regex: /(?<=["']?(?:auth|identitytoken|registrytoken|\.dockerconfigjson)["']?\s*:\s*["'])[A-Za-z0-9+/=]{16,}(?=["'])/gi, label: 'SECRET' },
    { name: 'Bearer / Basic Auth Header Token', regex: /(?:(?<=\b(?:Bearer|Token)[^\S\r\n]+)[a-zA-Z0-9_\-\.~+/=]{16,}(?![a-zA-Z0-9_\-\.~+/=])|(?<=\bAuthorization[^\S\r\n]*:[^\S\r\n]*Basic[^\S\r\n]+)[A-Za-z0-9+/=]{8,}(?![A-Za-z0-9+/=]))/gi, label: 'SECRET' },
    { name: 'Database/API Secret', regex: /(?<![?&])\b(?!(?:TOKEN_TYPE|AUTH_MODE|KEY_ROTATION|PASSWORD_POLICY|SECRET_ENGINE)\b)(?:(?:DB|POSTGRES|REDIS|MYSQL|DATABASE)[-_]?(?:PASSWORD|PASS|SECRET|KEY|PWD|CREDENTIALS?|TOKEN|AUTH)|AWS[-_]?(?:SECRET_ACCESS_KEY|SECRET_KEY|SESSION_TOKEN|SECURITY_TOKEN)|API[-_]?(?:KEY|SECRET|TOKEN|PASS|PASSWORD|AUTH|CREDENTIALS?)|[A-Za-z0-9_]{0,32}(?:SECRET|PASSWORD|PASSWD|TOKEN)[A-Za-z0-9_]{0,32}|ENCRYPTION[-_]KEY|PRIMARY[-_]ACCESS[-_]KEY)["']?[^\S\r\n]*[:=][^\S\r\n]*["']?(?:Bearer[^\S\r\n]+)?(?!["'\s&;\r\n,}\]]|\[[A-Z][A-Z0-9_]{1,28}_\d+\]|true\b|false\b|null\b|undefined\b|none\b|bearer(?:$|\r|\n|["',;}]))([^\s"'&;\r\n,}\]]+?)(?=\.?(?:["'\s&;\r\n,}\]]|$))/gi, label: 'SECRET' }
];

let preExpiryNoticeEmitted = false;
let expiredNoticeEmitted = false;

const PRO_ELIGIBLE_TIERS = new Set([
  'PRO',
  'TEAMS',
  'SDK',
  'SDK_INTERNAL',
  'SDK_OEM',
  'ENTERPRISE',
  'ENTERPRISE_AIRGAP',
  'OEM'
]);

function canonicalProfileSlug(profileName) {
  const lower = String(profileName || 'general').trim().toLowerCase();
  if (!lower || lower === 'universal' || lower === 'baseline' || lower === 'general') return 'general';
  if (lower === 'dev_secrets') return 'dev';
  if (lower === 'privilege') return 'legal';
  ensureEngineInitialized();
  if (piiEngine && piiEngine.PROFILE_ALIAS_MAP && piiEngine.PROFILE_ALIAS_MAP[lower]) {
    return String(piiEngine.PROFILE_ALIAS_MAP[lower]).trim().toLowerCase();
  }
  return lower;
}

function toCanonicalDisplayProfile(slug) {
  const norm = canonicalProfileSlug(slug);
  const found = CANONICAL_INDUSTRY_PROFILES.find((p) => p.toLowerCase() === norm);
  return found || (norm.charAt(0).toUpperCase() + norm.slice(1));
}

function checkLicenseStatus() {
  const key = (
    process.env.PRIVACYSCRUBBER_KEY ||
    process.env.PRIVACYSCRUBBER_LICENSE_KEY ||
    process.env.ZTDS_LICENSE ||
    process.env.ZTDS_LICENSE_KEY ||
    ""
  ).trim();
  if (!key) {
    return {
      isPro: false,
      isEval: false,
      key: '',
      type: null,
      allowedProfiles: null,
      allowedProfilesSet: null,
      specializedProfiles: false,
      error: "No license key provided."
    };
  }

  const lm = ensureLicenseManager();
  const result = lm.validate(key);

  if (!result.valid) {
    const reason = result.reason || "Invalid license format or signature.";
    const isExpired = /expired/i.test(reason);
    if (isExpired && !expiredNoticeEmitted) {
      expiredNoticeEmitted = true;
      mcpLog(`${colors.redBold}[PrivacyScrubber] Your 7-Day B2B Pilot / License Key has EXPIRED (${reason}). Reverted to Free Tier.${colors.reset}\n${colors.cyan}Activate Commercial TEAMS ($99/mo flat) or SDK ($299/mo): https://privacyscrubber.com/pricing/?tier=teams&utm_source=mcp&utm_medium=pilot_expired&utm_campaign=pilot_conversion${colors.reset}\n${colors.cyan}Generate CISO Budget Memo: npx @privacyscrubber/mcp-server memo${colors.reset}\n`);
    } else if (process.env.DEBUG_PRIVACYSCRUBBER) {
      mcpLog(`[License] Key validation notice: ${reason}`);
    }
    return {
      isPro: false,
      isEval: false,
      key: '',
      type: null,
      allowedProfiles: null,
      allowedProfilesSet: null,
      specializedProfiles: false,
      expired: isExpired,
      error: reason
    };
  }

  const rawTier = String(result.tier || '').toUpperCase().trim();
  const isEval = rawTier === 'EVAL' || rawTier === 'EVALUATION';
  const isProTier = !isEval && PRO_ELIGIBLE_TIERS.has(rawTier);

  if (!isEval && !isProTier) {
    return {
      isPro: false,
      isEval: false,
      key: '',
      type: rawTier || null,
      allowedProfiles: null,
      allowedProfilesSet: null,
      specializedProfiles: false,
      error: "License tier is not active for commercial entitlements."
    };
  }

  let expiringSoon = false;
  let hoursLeft = null;
  if (typeof result.expires === 'number') {
    const msLeft = result.expires - Date.now();
    hoursLeft = Math.max(0, Math.round(msLeft / 3600000));
    if (hoursLeft <= 48) {
      expiringSoon = true;
      if (!preExpiryNoticeEmitted) {
        preExpiryNoticeEmitted = true;
        if (isEval) {
          mcpLog(`${colors.yellowBold}[ZTDS EVAL] Your evaluation license expires in ~${hoursLeft} hours!${colors.reset}\n${colors.cyan}Upgrade to Commercial TEAMS ($99/mo flat) or SDK ($299/mo) for 30 vertical profiles: https://privacyscrubber.com/pricing/?tier=sdk&utm_source=ztds_eval&utm_medium=pilot_expiring_48h${colors.reset}\n`);
        } else {
          mcpLog(`${colors.yellowBold}[PrivacyScrubber] Your 7-Day B2B Pilot Key expires in ~${hoursLeft} hours!${colors.reset}\n${colors.cyan}Prevent pipeline interruption - activate TEAMS ($99/mo flat) or SDK ($299/mo): https://privacyscrubber.com/pricing/?tier=teams&utm_source=mcp&utm_medium=pilot_expiring_48h${colors.reset}\n${colors.cyan}Need CISO budget approval? Run: npx @privacyscrubber/mcp-server memo${colors.reset}\n`);
        }
      }
    }
  }

  let normalizedAllowedProfiles = null;
  let allowedProfilesSet = null;
  const rawAllowed = Array.isArray(result.allowedProfiles) ? result.allowedProfiles : null;
  const hasWildcard = rawAllowed && rawAllowed.some((p) => String(p).trim() === '*');
  if (rawAllowed && rawAllowed.length > 0 && !hasWildcard) {
    normalizedAllowedProfiles = Array.from(
      new Set(rawAllowed.map((p) => canonicalProfileSlug(p)).filter(Boolean))
    );
    if (normalizedAllowedProfiles.length > 0) {
      allowedProfilesSet = new Set(normalizedAllowedProfiles);
    }
  } else if (isEval || result.specializedProfiles === false) {
    normalizedAllowedProfiles = ['general'];
    allowedProfilesSet = new Set(['general']);
  }

  return {
    isPro: isProTier,
    isEval,
    key: isProTier ? key : '',
    type: rawTier,
    rawTier: result.rawTier || rawTier,
    format: result.format || 'PS',
    licenseId: result.licenseId || null,
    customerName: result.customerName || null,
    maxNodes: result.maxNodes || null,
    allowedProfiles: normalizedAllowedProfiles,
    allowedProfilesSet,
    specializedProfiles: isProTier && result.specializedProfiles !== false && (!allowedProfilesSet || allowedProfilesSet.size > 1 || !allowedProfilesSet.has('general')),
    error: null,
    expires: result.expires || null,
    expiringSoon,
    hoursLeft
  };
}

function resolveProfileWithEntitlement(args, license, defaultProfile = 'General') {
  const sec = args && typeof args.sector === 'string' ? args.sector.trim() : '';
  const prof = args && typeof args.profile === 'string' ? args.profile.trim() : '';
  const hasExplicitArg = Boolean(
    (sec && sec.toLowerCase() !== 'auto') ||
    (prof && prof.toLowerCase() !== 'auto')
  );
  const requestedProfile = resolveRequestedProfile(args, defaultProfile);
  const normRequested = canonicalProfileSlug(requestedProfile);

  if (license && license.allowedProfilesSet) {
    if (!license.allowedProfilesSet.has(normRequested)) {
      if (hasExplicitArg) {
        const permittedList = Array.from(license.allowedProfilesSet).join(', ');
        return {
          allowed: false,
          code: 'PROFILE_NOT_LICENSED',
          profile: requestedProfile,
          normalizedProfile: normRequested,
          error: `Error: PROFILE_NOT_LICENSED - Profile '${requestedProfile}' is not permitted under your active license (${license.type || 'SCOPED'}; allowed: ${permittedList}). Upgrade at https://privacyscrubber.com/pricing/?tier=teams&utm_source=mcp&utm_medium=profile_scope`
        };
      }
      const normDefault = canonicalProfileSlug(defaultProfile);
      let fallbackSlug = null;
      if (license.allowedProfilesSet.has(normDefault)) {
        fallbackSlug = normDefault;
      } else if (license.allowedProfilesSet.has('general')) {
        fallbackSlug = 'general';
      } else {
        fallbackSlug = Array.from(license.allowedProfilesSet)[0] || 'general';
      }
      const fallbackDisplay = toCanonicalDisplayProfile(fallbackSlug);
      return {
        allowed: true,
        profile: fallbackDisplay,
        normalizedProfile: fallbackSlug,
        downgradedFromDefault: true
      };
    }
  }

  return {
    allowed: true,
    profile: requestedProfile,
    normalizedProfile: normRequested
  };
}

// ── Zero-Trust Air-Gapped Operation ──────────────────────────────────────────
// 100% local stdio execution in memory. Zero external network calls, zero telemetry.

// -- Free & Eval Tier Usage Tracking (Hardened Persistent Quota) ----------------
const FREE_TIER_DAILY_LIMIT = 100;
const EVAL_TIER_DAILY_LIMIT = 250;
const STAR_PROMPT_THRESHOLD = 5;
const USAGE_FILE_MAX_BYTES = 4096;
const USAGE_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
let usageTmpCounter = 0;

function getUsageFilePath() {
  const envHome = (process.env.HOME && process.env.HOME.trim()) ||
    (process.env.USERPROFILE && process.env.USERPROFILE.trim()) ||
    '';
  const homeDir = envHome || (typeof os.homedir === 'function' ? (os.homedir() || '').trim() : '');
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
    return { ok: false, tampered: true, count: FREE_TIER_DAILY_LIMIT, evalCount: EVAL_TIER_DAILY_LIMIT, reason: 'Usage state schema invalid.' };
  }
  if (typeof data.date !== 'string' || !USAGE_DATE_RE.test(data.date)) {
    return { ok: false, tampered: true, count: FREE_TIER_DAILY_LIMIT, evalCount: EVAL_TIER_DAILY_LIMIT, reason: 'Usage state date field invalid.' };
  }
  if (data.date !== today) {
    if (data.date > today) {
      return { ok: false, tampered: true, count: FREE_TIER_DAILY_LIMIT, evalCount: EVAL_TIER_DAILY_LIMIT, reason: 'Usage state file has future date.' };
    }
    return { ok: true, exists: true, date: today, count: 0, evalCount: 0 };
  }
  const hasCount = Object.prototype.hasOwnProperty.call(data, 'count');
  const hasEvalCount = Object.prototype.hasOwnProperty.call(data, 'evalCount');
  if (!hasCount && !hasEvalCount) {
    return { ok: false, tampered: true, count: FREE_TIER_DAILY_LIMIT, evalCount: EVAL_TIER_DAILY_LIMIT, reason: 'Usage state missing counter fields.' };
  }
  const countVal = hasCount ? data.count : 0;
  const evalVal = hasEvalCount ? data.evalCount : 0;
  if (!Number.isInteger(countVal) || countVal < 0 || !Number.isSafeInteger(countVal)) {
    return { ok: false, tampered: true, count: FREE_TIER_DAILY_LIMIT, evalCount: EVAL_TIER_DAILY_LIMIT, reason: 'Usage count field invalid.' };
  }
  if (!Number.isInteger(evalVal) || evalVal < 0 || !Number.isSafeInteger(evalVal)) {
    return { ok: false, tampered: true, count: FREE_TIER_DAILY_LIMIT, evalCount: EVAL_TIER_DAILY_LIMIT, reason: 'Usage evalCount field invalid.' };
  }
  return { ok: true, exists: true, date: today, count: countVal, evalCount: evalVal };
}

function getDailyUsage() {
  const today = new Date().toISOString().split('T')[0];
  const file = getUsageFilePath();
  const state = readUsageStateFromDisk(file, today, { checkWritable: false });
  return state.ok ? state.count : 0;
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
      try {
        fs.writeSync(lockFd, String(process.pid));
      } catch (_) {}
      break;
    } catch (err) {
      if (!err || err.code !== 'EEXIST') {
        throw err;
      }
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

function incrementDailyUsage(kind = 'free') {
  const today = new Date().toISOString().split('T')[0];
  const file = getUsageFilePath();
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
        return { ok: true, count: state.count, evalCount: nextEvalCount };
      }
      if (state.count >= FREE_TIER_DAILY_LIMIT) {
        return { ok: true, count: state.count, evalCount: state.evalCount, alreadyAtLimit: true };
      }
      const nextCount = state.count + 1;
      writeUsageAtomicSync(file, { date: today, count: nextCount, evalCount: state.evalCount });
      return { ok: true, count: nextCount, evalCount: state.evalCount };
    });
  } catch (err) {
    return { ok: false, tampered: true, count: FREE_TIER_DAILY_LIMIT, evalCount: EVAL_TIER_DAILY_LIMIT, reason: `Usage quota enforcement error: ${err ? err.message : 'write failed'}` };
  }
}

function checkFreeTierLimit(isPro, isEval = false) {
  if (isPro) {
    return { blocked: false, count: 0 };
  }

  const update = incrementDailyUsage(isEval ? 'eval' : 'free');
  if (!update.ok) {
    mcpLog(`${colors.redBold}[PrivacyScrubber] Usage quota check blocked (${update.reason || 'persistence error'}). Request BLOCKED.${colors.reset}\n`);
    return { blocked: true, count: update.count, tampered: true, reason: update.reason };
  }

  if (isEval) {
    if (update.alreadyAtLimit || update.evalCount > EVAL_TIER_DAILY_LIMIT) {
      mcpLog(`${colors.redBold}[PrivacyScrubber] Evaluation license daily limit exhausted (${EVAL_TIER_DAILY_LIMIT} requests). Request BLOCKED.${colors.reset}\n`);
      return { blocked: true, count: update.evalCount, evalLimitExhausted: true };
    }
    return { blocked: false, count: update.evalCount };
  }

  const count = update.count;
  // Feedback / Growth loop triggers
  if (count === 2) {
    mcpLog(`${colors.cyan}[PrivacyScrubber] Need programmatic in-code redaction in your Node/TS backend or RAG pipeline? Try @privacyscrubber/sdk: npm install @privacyscrubber/sdk${colors.reset}\n`);
  }
  if (count === 3) {
    mcpLog(`${colors.cyan}[PrivacyScrubber] Feedback & missing patterns: https://privacyscrubber.com/uninstall/?mode=feedback&src=mcp${colors.reset}\n`);
  }
  if (count === STAR_PROMPT_THRESHOLD) {
    mcpLog(`${colors.yellowBold}[PrivacyScrubber] Running locally in device memory (0 bytes egress). Repository: https://github.com/moxno/privacyscrubber-mcp${colors.reset}\n`);
  }

  if (update.alreadyAtLimit || count > FREE_TIER_DAILY_LIMIT) {
    mcpLog(`${colors.redBold}[PrivacyScrubber] Free tier daily limit exhausted (${FREE_TIER_DAILY_LIMIT} requests). Request BLOCKED.${colors.reset}\n${colors.cyan}7-Day Free B2B Trial (TEAMS/SDK): https://privacyscrubber.com/pricing/?tier=teams&trial=true&utm_source=mcp&utm_medium=daily_limit&utm_campaign=b2b_trial${colors.reset}\n${colors.cyan}TEAMS ($99/mo flat) / PRO ($15/mo or $110 Lifetime): https://privacyscrubber.com/pricing/?tier=pro&utm_source=mcp&utm_medium=daily_limit&utm_campaign=pro_upgrade${colors.reset}\n`);
    return { blocked: true, count };
  }

  return { blocked: false, count };
}

function buildDailyLimitBlockedResponse(limitStatus = null) {
  if (limitStatus && limitStatus.tampered) {
    return {
      isError: true,
      content: [{
        type: "text",
        text: `Error: Daily quota persistence check failed closed (${limitStatus.reason || 'invalid usage file'}). Ensure ~/.privacyscrubber-usage.json is a valid writable regular file.`
      }]
    };
  }
  if (limitStatus && limitStatus.evalLimitExhausted) {
    return {
      isError: true,
      content: [{
        type: "text",
        text: `Error: Evaluation license daily limit exhausted (${EVAL_TIER_DAILY_LIMIT} requests). Activate a commercial license at https://privacyscrubber.com/pricing/?tier=teams&utm_source=mcp&utm_medium=eval_limit`
      }]
    };
  }
  const lic = checkLicenseStatus();
  if (lic.expired) {
    return {
      isError: true,
      content: [{
        type: "text",
        text: [
          `Daily Free limit reached (${FREE_TIER_DAILY_LIMIT} requests) and your 7-Day B2B Trial Key expired (${lic.error}).`,
          ``,
          `[1] Unlock unlimited access with TEAMS ($99/mo flat, unlimited seats) or Developer SDK ($299/mo flat):`,
          `    https://privacyscrubber.com/pricing/?tier=teams&utm_source=mcp&utm_medium=pilot_expired&utm_campaign=pilot_conversion`,
          `[2] Solo PRO ($15/mo or $110 Lifetime):`,
          `    https://privacyscrubber.com/pricing/?tier=pro&utm_source=mcp&utm_medium=pilot_expired&utm_campaign=pro_upgrade`
        ].join('\n')
      }]
    };
  }
  return {
    isError: true,
    content: [{
      type: "text",
      text: [
        `Daily Free limit reached (${FREE_TIER_DAILY_LIMIT} requests today). Set PRIVACYSCRUBBER_KEY for unlimited requests.`,
        ``,
        `[1] Start Instant 7-Day Free B2B Trial (no credit card required):`,
        `    https://privacyscrubber.com/pricing/?tier=teams&trial=true&utm_source=mcp&utm_medium=daily_limit&utm_campaign=b2b_trial`,
        `[2] TEAMS ($99/mo flat, unlimited seats) & Developer SDK ($299/mo, backend/RAG):`,
        `    https://privacyscrubber.com/pricing/?tier=teams&utm_source=mcp&utm_medium=daily_limit&utm_campaign=teams_upgrade`,
        `[3] Solo PRO ($15/mo or $110 Lifetime):`,
        `    https://privacyscrubber.com/pricing/?tier=pro&utm_source=mcp&utm_medium=daily_limit&utm_campaign=pro_upgrade`
      ].join('\n')
    }]
  };
}

function buildCisoAuditTelemetry(currentTokenMap = {}, extraStats = {}) {
    // Cross-plane classification SSOT (keep identical in src/modules/audit-telemetry.js, mcp-server/index.js,
    // mcp-server/pii-masking-run.js, npm-sdk/index.js, npm-sdk/browser.js; parity: tests/test-swarm-v1-engine-parity.js)
    const TELEMETRY_TYPE_SETS = {
        highRisk: ['ID', 'SSN', 'CREDIT_CARD', 'PASSPORT', 'BANK', 'IBAN', 'FINANCIAL', 'TAX_ID', 'API_KEY', 'SECRET', 'PASSWORD', 'PRIVATE_KEY', 'MRN', 'MEDICAL_ID', 'KEY', 'PHI', 'PRIVILEGE', 'LEGAL', 'AWS_KEY', 'STRIPE_KEY', 'OPENAI_KEY', 'JWT_TOKEN', 'API_TOKEN', 'DB_URI'],
        gdpr: ['NAME', 'EMAIL', 'PHONE', 'ADDRESS', 'LOCATION', 'IP', 'USER'],
        soc2: ['ID', 'SSN', 'PASSPORT', 'NATIONAL_ID', 'TFN', 'ABN'],
        pci: ['CREDIT_CARD', 'BANK', 'IBAN', 'FINANCIAL', 'CARD', 'STRIPE_KEY', 'TAX_ID', 'EIN', 'W2', '1099', 'SALARY', 'WAGE', 'BSB', 'ATO', 'GST', 'PAYG', 'SEPA', 'SWIFT'],
        hipaa: ['PHI', 'MRN', 'MEDICAL_ID', 'HEALTH', 'MEDICAL', 'PATIENT', 'DIAGNOSIS', 'NPI', 'DEA'],
        fre502: ['PRIVILEGE', 'CASE_NUMBER', 'DOCKET', 'PRIVILEGED', 'LEGAL', 'ATTORNEY', 'COURT', 'CONTRACT', 'NDA'],
        nist: ['API_KEY', 'SECRET', 'PASSWORD', 'PRIVATE_KEY', 'TOKEN', 'KEY', 'AWS_KEY', 'STRIPE_KEY', 'OPENAI_KEY', 'JWT_TOKEN', 'API_TOKEN', 'DB_URI', 'CREDENTIAL']
    };
    const entities = {};
    let totalCount = 0;

    if (currentTokenMap && typeof currentTokenMap === 'object') {
        const keys = Array.isArray(currentTokenMap) ? currentTokenMap : Object.keys(currentTokenMap);
        for (const t of keys) {
            const tokenStr = typeof t === 'string' ? t : (t && (t.token || t.mask)) ? String(t.token || t.mask) : '';
            if (!tokenStr) continue;
            const match = tokenStr.match(/\[([A-Za-z0-9_]+)_\d+\]/);
            const rawBase = match ? match[1] : tokenStr.replace(/\[|\]|<|>|\{|\}|__/g, '').replace(/_[0-9]+$/, '');
            const baseType = (rawBase.replace(/[^A-Za-z0-9_]/g, '') || 'CUSTOM').toUpperCase();
            entities[baseType] = (entities[baseType] || 0) + 1;
            totalCount++;
        }
    }

    const types = Object.keys(entities);
    let riskLevel = 'LOW EXPOSURE';

    if (totalCount > 0) {
        const hasHighRiskEntities = types.some(t => TELEMETRY_TYPE_SETS.highRisk.includes(t));
        if (hasHighRiskEntities || types.length >= 3 || totalCount >= 10) {
            riskLevel = 'CRITICAL (HIGH EXPOSURE)';
        } else if (types.length >= 2 || totalCount >= 3) {
            riskLevel = 'MODERATE EXPOSURE';
        } else {
            riskLevel = 'LOW EXPOSURE';
        }
    } else {
        riskLevel = 'CLEAN (ZERO PII)';
    }

    const frameworksSet = new Set(['ZTDS Standard']);
    if (types.some(t => TELEMETRY_TYPE_SETS.gdpr.includes(t))) {
        frameworksSet.add('GDPR (Art. 4)');
        frameworksSet.add('CCPA/CPRA');
    }
    if (types.some(t => TELEMETRY_TYPE_SETS.soc2.includes(t))) {
        frameworksSet.add('SOC 2 controls');
        frameworksSet.add('ISO 27001 A.8.11 controls');
    }
    if (types.some(t => TELEMETRY_TYPE_SETS.pci.includes(t))) {
        frameworksSet.add('PCI DSS v4.0');
        frameworksSet.add('IRC § 7216 & GLBA');
    }
    if (types.some(t => TELEMETRY_TYPE_SETS.hipaa.includes(t))) {
        frameworksSet.add('HIPAA §164.514');
    }
    if (types.some(t => TELEMETRY_TYPE_SETS.fre502.includes(t))) {
        frameworksSet.add('FRE 502 (Privilege)');
    }
    if (types.some(t => TELEMETRY_TYPE_SETS.nist.includes(t))) {
        frameworksSet.add('NIST SP 800-53');
    }
    if (totalCount > 0) {
        frameworksSet.add('EU AI Act (Art. 50)');
    }

    const frameworksList = Array.from(frameworksSet);
    const getFrameworkSlug = (name) => {
        const lower = name.toLowerCase();
        if (lower.includes('gdpr')) return 'gdpr';
        if (lower.includes('ccpa')) return 'ccpa';
        if (lower.includes('soc')) return 'soc2';
        if (lower.includes('iso')) return 'iso27001';
        if (lower.includes('pci')) return 'pci';
        if (lower.includes('hipaa')) return 'hipaa';
        if (lower.includes('nist')) return 'nist';
        if (lower.includes('irc') || lower.includes('7216')) return 'irc7216';
        if (lower.includes('fre') || lower.includes('502')) return 'fre502';
        if (lower.includes('ai act')) return 'euaiact';
        return lower.replace(/[^a-z0-9]/g, '');
    };
    const triggeredFrameworks = frameworksList.map(name => ({
        name,
        id: getFrameworkSlug(name)
    }));

    const ipHoldings = {
        standard: 'IETF draft-sibiryakov-ztds-protocol-02',
        standardUrl: 'https://datatracker.ietf.org/doc/draft-sibiryakov-ztds-protocol/',
        patent: "U.S. & Int'l Patents Pending (Paris Convention Priority)",
        trademark: 'ZTDS™ Reg. #182655957 (ILPO Cl 9 & 42)'
    };

    const agenticProtocol = {
        protocolsSupported: ['MCP-1.0 (stdio/SSE)', 'A2A-1.0 (Agent2Agent)', 'ZTDS-RFC-v1.0'],
        agentCardUrl: 'https://privacyscrubber.com/.well-known/agent-card.json',
        ztdsStandardCardUrl: 'https://ztds.ai/.well-known/agent-card.json',
        regulatorySafeHarbor: [
            'GDPR-Art-4(5)-Pseudonymization',
            'GDPR-Art-25-Privacy-by-Design',
            'GDPR-Art-32-TOMs',
            'EU-AI-Act-Art-50',
            'EU-AI-Act-Art-17-EN-18286-QMS',
            'CNIL-ICO-Agentic-Memory-Compartmentalization',
            'IL-PPL-Amendment-13-Sec-17'
        ],
        zeroCleartextEgress: true
    };

    const statutoryCitations = [
        {
            statute: 'EU AI Act (Art. 50 & Art. 17 / EN 18286:2026 QMS)',
            scope: 'AI Transparency, Data Minimization & Harmonized QMS Governance',
            rule: 'Sanitization runs locally by design; reduces the content sent to external AI models and supports Article 17 Quality Management System (EN 18286:2026) data governance controls. Informational mapping, not a compliance determination.'
        },
        {
            statute: 'GDPR (Art. 4, 25, 28, 32)',
            scope: 'Pseudonymization & Processor Liability',
            rule: 'Client-side pseudonymization is a technical measure supporting Art. 25 and 32. It does not by itself remove controller or processor obligations.'
        },
        {
            statute: 'HIPAA 45 CFR § 164.514(b)',
            scope: 'Safe Harbor De-Identification',
            rule: 'Pattern-based masking of direct identifiers supports Safe Harbor de-identification workflows. Review output for residual identifiers before sharing.'
        },
        {
            statute: 'IRC § 7216 & IRS Pub. 1075',
            scope: 'Tax Return Information Confidentiality',
            rule: 'Masking identifiers before AI use can reduce exposure of tax return information. Informational mapping, not legal advice.'
        },
        {
            statute: 'FRE 502',
            scope: 'Attorney-Client Privilege Preservation',
            rule: 'In-memory redaction can reduce disclosure of privileged details in AI workflows. Privilege determinations remain a legal judgment.'
        }
    ];

    const rawLicenseTier = String(extraStats?.licenseTier || '').trim().toUpperCase();
    const isOrganizationalScope = ['TEAMS', 'SDK', 'OEM', 'ENTERPRISE', 'ENTERPRISE_AIRGAP'].includes(rawLicenseTier);
    const auditScope = isOrganizationalScope ? {
        tier: rawLicenseTier,
        isOrganizational: true,
        badge: 'ORGANIZATIONAL MULTI-SEAT COMPLIANCE SCOPE',
        coverage: 'Covers department, clinic, or firm personnel under unified ZTDS policy governance.',
        upgradeRecommended: false,
        upgradeUrl: null
    } : {
        tier: rawLicenseTier || 'SINGLE_OPERATOR',
        isOrganizational: false,
        badge: 'SINGLE-OPERATOR PERSONAL SCOPE',
        coverage: 'Valid for individual workstation only. Multi-employee clinics, CPA firms, and departments require TEAMS ($99/mo flat, unlimited seats) for organizational audit coverage.',
        upgradeRecommended: true,
        upgradeUrl: 'https://privacyscrubber.com/pricing/?tier=teams&utm_source=audit_receipt&utm_medium=scope_upsell'
    };

    return {
        totalCount,
        totalDetected: totalCount,
        entities,
        types,
        riskLevel,
        frameworksList,
        triggeredFrameworks,
        auditScope,
        statutoryCitations,
        ipHoldings,
        agenticProtocol,
        multimodalEgress: '0.00 Bytes (Solid Blackout & Burn-in Verified)'
    };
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
  const entityCounts = Object.keys(counts).sort().map(k => `${k}=${counts[k]}`).join(',') || 'none';
  const manifestSha256 = psr2Sha256(labels.join('\n'));
  const canonical = [PSR2_VERSION, timestamp, 'none', manifestSha256, entityCounts, 'na'].join('|');
  return { version: PSR2_VERSION, timestamp, outputSha256: null, manifestSha256, entityCounts, tokensTotal: labels.length, tokensPresentInOutput: null, canonical, receiptSha256: psr2Sha256(canonical) };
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
function formatPsr2Report({ format, receipt, telemetry, company_name, department, utmSource, utmMedium }) {
  const entitySummary = Object.entries(telemetry.entities).map(([t, count]) => `[${t}]: ${count}`).join(', ') || 'None (Clean)';
  const teamsUrl = `https://privacyscrubber.com/teams?tier=teams&utm_source=${utmSource}&utm_medium=${utmMedium}&utm_campaign=teams_upgrade`;
  const sdkUrl = `https://privacyscrubber.com/sdk/?tier=sdk&utm_source=${utmSource}&utm_medium=${utmMedium}&utm_campaign=sdk_pipeline`;
  if (format === 'json') {
    return JSON.stringify({
      protocol: 'Zero-Trust Data Sanitization (ZTDS)',
      receipt_version: receipt.version,
      company: company_name,
      department,
      timestamp: receipt.timestamp,
      output_sha256: null,
      token_manifest_sha256: receipt.manifestSha256,
      entity_counts: receipt.entityCounts,
      canonical: receipt.canonical,
      receipt_sha256: receipt.receiptSha256,
      risk_level: telemetry.riskLevel,
      frameworks_referenced: telemetry.frameworksList,
      total_masked_tokens: telemetry.totalCount,
      entities_breakdown: telemetry.entities,
      scope: { measured: PSR2_STATEMENTS.measured, by_design_not_measured: PSR2_STATEMENTS.byDesign, limits: PSR2_STATEMENTS.limits },
      verification_url: 'https://privacyscrubber.com/features/audit-receipt/#verify',
      licensing_and_governance: { teams_governance_url: teamsUrl, sdk_pipeline_url: sdkUrl }
    }, null, 2);
  }
  if (format === 'summary') {
    return `[PrivacyScrubber SHA-256 Receipt] ${receipt.version} | Receipt SHA-256: ${receipt.receiptSha256.substring(0, 16)}... | Organization: ${company_name} | Masked Tokens: ${telemetry.totalCount} | Risk: ${telemetry.riskLevel} | Frameworks (informational): ${telemetry.frameworksList.join(', ')}`;
  }
  return `# Zero-Trust Data Sanitization Receipt
**Organization:** ${company_name} (${department})  
**Timestamp:** ${receipt.timestamp}  
**Receipt Format:** ${receipt.version} (SHA-256 digests; not a digital signature)

---

### Sanitization Metrics & Risk Assessment
* **Overall Risk Rating:** **${telemetry.riskLevel}**
* **Total Sensitive Entities Masked:** \`${telemetry.totalCount}\`
* **Entity Breakdown:** ${entitySummary}

### Informational Framework References
${telemetry.frameworksList.map(f => `- ${f}`).join('\n')}

These are technical-safeguard mappings, not a legal determination of compliance.

### Receipt Integrity (${receipt.version})
\`\`\`text
${psr2Lines(receipt).join('\n')}
\`\`\`

### Scope of This Receipt
**Measured:** ${PSR2_STATEMENTS.measured.join(' ')}

**Stated by design, not measured:** ${PSR2_STATEMENTS.byDesign.join(' ')}

**Limits:** ${PSR2_STATEMENTS.limits.join(' ')}

### Enterprise & Team Governance
* **Team Governance & Encrypted Handoff:** Centrally deploy redaction rules and encrypted session handoff with **PrivacyScrubber TEAMS** ($99/mo flat): [privacyscrubber.com/teams](${teamsUrl})
* **Backend Microservices & RAG Pipelines:** Integrate in-memory sanitization (<1ms) into your Node.js/Python infrastructure with **Developer SDK** ($299/mo): [privacyscrubber.com/sdk](${sdkUrl})

*Generated locally by PrivacyScrubber Engine v${MCP_VERSION}*  
*Verify locally (paste this receipt): https://privacyscrubber.com/features/audit-receipt/#verify*`;
}

function collectPresentTokens(scrubbedText, newTokens = {}, sessionMap = {}) {
  const present = { ...(newTokens || {}) };
  if (typeof scrubbedText === 'string' && scrubbedText && sessionMap && typeof sessionMap === 'object') {
    for (const [tok, orig] of Object.entries(sessionMap)) {
      if (tok && scrubbedText.includes(tok)) {
        present[tok] = orig;
      }
    }
  }
  return present;
}

function formatAuditReceipt(telemetry, compact = false, wasTruncated = false, charLimit = 15000, verboseReceipt = false) {
  const isVerbose = verboseReceipt === true;
  const isCompact = !isVerbose && (compact === true || process.env.PRIVACYSCRUBBER_COMPACT_RECEIPT === '1' || process.env.PRIVACYSCRUBBER_COMPACT_RECEIPT === 'true');
  const entitiesList = Object.entries(telemetry.entities || {})
    .map(([type, count]) => `${count} ${type}`)
    .join(', ');

  if (isCompact) {
    if (telemetry.totalCount === 0) {
      return wasTruncated
        ? `\n\n> [ZTDS: CLEAN (ZERO PII DETECTED) | TRUNCATED (${charLimit.toLocaleString()} chars) | Upgrade: https://privacyscrubber.com/pricing/?tier=pro&utm_source=mcp&utm_medium=truncation_compact&utm_campaign=pro_upgrade]\n`
        : "\n\n> [ZTDS: CLEAN (ZERO PII DETECTED)]\n";
    }
    const truncNotice = wasTruncated ? ` | TRUNCATED (${charLimit.toLocaleString()} chars) | Upgrade: https://privacyscrubber.com/pricing/?tier=pro&utm_source=mcp&utm_medium=truncation_compact&utm_campaign=pro_upgrade` : '';
    return `\n\n> [ZTDS: ${telemetry.totalCount} masked (${entitiesList}) | Risk: ${telemetry.riskLevel} | Compliance: ${telemetry.frameworksList.join(', ')}${truncNotice}]\n`;
  }

  if (isVerbose) {
    const truncationLine = wasTruncated
      ? `> * **Notice:** Input truncated to ${charLimit.toLocaleString()} chars on the Free tier. Unlock unlimited text with PRO ($15/mo or $110 Lifetime), TEAMS ($99/mo flat) or Developer SDK ($299/mo): [privacyscrubber.com/pricing](https://privacyscrubber.com/pricing/?tier=teams&utm_source=mcp&utm_medium=truncation&utm_campaign=teams_upgrade)\n`
      : '';
    if (telemetry.totalCount === 0) {
      return `\n\n> **PrivacyScrubber Audit Receipt**: CLEAN (ZERO PII DETECTED)\n${truncationLine}`;
    }
    return `\n\n> **PrivacyScrubber Audit Receipt**\n> * **Risk Level:** ${telemetry.riskLevel}\n> * **Framework References (informational):** ${telemetry.frameworksList.join(', ')}\n> * **Tokens Masked:** ${telemetry.totalCount} (${entitiesList})\n> * **Sent Externally:** 0 bytes (100% on your device)\n${truncationLine}`;
  }

  const breakdownPart = entitiesList ? ` (${entitiesList})` : '';
  const truncPart = wasTruncated
    ? ` | Input truncated to ${charLimit.toLocaleString()} chars (Free tier) — unlock unlimited: https://privacyscrubber.com/pricing/?tier=teams&utm_source=mcp&utm_medium=truncation&utm_campaign=teams_upgrade`
    : '';
  return `\n\n> [PrivacyScrubber Audit Receipt | ZTDS: ${telemetry.riskLevel} | ${telemetry.totalCount} masked${breakdownPart} | 0 bytes egress${truncPart}]`;
}

function formatCefEvent(eventData = {}) {
  const {
    vendor = 'PrivacyScrubber',
    product = 'ZTDS',
    version = MCP_VERSION,
    eventClassId = 'PII_REDACTION',
    eventName = 'Zero-Trust PII Sanitization Executed',
    riskLevel = 'LOW EXPOSURE',
    tokensMasked = 0,
    entities = {},
    frameworks = ['ZTDS Standard'],
    sessionHash = '',
    source = 'local_ram',
    action = 'redact_and_mask',
    organization = '',
    department = ''
  } = eventData;

  let severity = 1;
  if (riskLevel.includes('CRITICAL')) severity = 9;
  else if (riskLevel.includes('MODERATE')) severity = 6;
  else if (riskLevel.includes('LOW')) severity = 3;
  else severity = 0;

  const entitiesStr = Object.entries(entities).map(([k, v]) => `${k}:${v}`).join(',') || 'none';
  const frameworksStr = Array.isArray(frameworks) ? frameworks.join(',') : String(frameworks);
  const safeMsg = `Sanitized ${tokensMasked} entity tokens in temporary local memory. 0 bytes network egress.`;

  const extension = [
    `src=${source}`,
    `act=${action}`,
    `cs1Label=RiskLevel cs1=${riskLevel.replace(/\s+/g, '_')}`,
    `cn1Label=TokensMasked cn1=${tokensMasked}`,
    `cs2Label=Frameworks cs2=${frameworksStr.replace(/\s+/g, '_')}`,
    `cs3Label=Entities cs3=${entitiesStr}`,
    sessionHash ? `cs4Label=SessionHash cs4=${sessionHash.substring(0, 16)}` : '',
    organization ? `suser=${organization.replace(/\s+/g, '_')}` : '',
    department ? `cs5Label=Department cs5=${department.replace(/\s+/g, '_')}` : '',
    `msg=${safeMsg}`
  ].filter(Boolean).join(' ');

  return `CEF:0|${vendor}|${product}|${version}|${eventClassId}|${eventName}|${severity}|${extension}`;
}

function formatSyslogEvent(eventData = {}) {
  const {
    timestamp = new Date().toISOString(),
    hostname = (typeof os !== 'undefined' && typeof os.hostname === 'function' ? os.hostname() : 'localhost'),
    pid = (typeof process !== 'undefined' && process.pid ? process.pid : 1),
    riskLevel = 'LOW EXPOSURE',
    tokensMasked = 0,
    frameworks = ['ZTDS Standard'],
    sessionHash = '',
    organization = ''
  } = eventData;

  let pri = 134; // local0.info
  if (riskLevel.includes('CRITICAL')) pri = 132; // local0.warning
  else if (riskLevel.includes('MODERATE')) pri = 133; // local0.notice

  const frameworksStr = Array.isArray(frameworks) ? frameworks.join(';') : String(frameworks);
  const hashPrefix = sessionHash.substring(0, 16) || 'none';
  const orgStr = organization ? ` org="${organization.replace(/"/g, '')}"` : '';

  const sd = `[ztds@49152 risk="${riskLevel}" tokens="${tokensMasked}" frameworks="${frameworksStr}" session="${hashPrefix}"${orgStr}]`;
  const msg = `Zero-Trust Data Sanitization executed in local device memory. ${tokensMasked} token(s) masked. 0 bytes network egress.`;

  return `<${pri}>1 ${timestamp} ${hostname} privacyscrubber ${pid} ZTDS - ${sd} ${msg}`;
}

function formatJsonlEvent(eventData = {}) {
  const {
    timestamp = new Date().toISOString(),
    version = MCP_VERSION,
    protocol = 'ZTDS',
    event = 'sanitization',
    riskLevel = 'LOW EXPOSURE',
    tokensMasked = 0,
    entities = {},
    frameworks = ['ZTDS Standard'],
    sessionHash = '',
    organization = '',
    department = '',
    executionMs = 0,
    metadata = {}
  } = eventData;

  const record = {
    timestamp,
    version,
    protocol,
    event,
    risk_level: riskLevel,
    tokens_masked: tokensMasked,
    entities,
    frameworks,
    session_hash: sessionHash,
    zero_egress: true,
    processing_mode: "local in-memory (by design, not measured)",
    ...(organization && { organization }),
    ...(department && { department }),
    ...(executionMs && { execution_ms: executionMs }),
    ...(metadata && Object.keys(metadata).length > 0 && { metadata })
  };

  return JSON.stringify(record);
}

/**
 * Generates an executive Procurement & ROI Memorandum for CISOs, DPOs, and Engineering leadership.
 * Compares Cloud DLP TCO ($1.5k–$4k/mo) vs PrivacyScrubber TEAMS ($99/mo) / Developer SDK ($299/mo).
 *
 * @param {Object} [options]
 * @param {'teams'|'sdk'|'both'} [options.targetTier='teams'] - Target license tier.
 * @param {string} [options.appName] - Target system or project name.
 * @param {string} [options.developer] - Requester name or team.
 * @param {number} [options.teamSize=10] - Size of engineering team.
 * @param {string} [options.estimatedVolume='50M - 500M characters/month'] - Projected token volume.
 * @param {'markdown'|'text'} [options.format='markdown'] - Output format.
 * @returns {string}
 */
export function generateProcurementMemo(options = {}) {
  const {
    targetTier = 'teams',
    appName = 'Internal AI IDE Toolchain & Workflows',
    developer = 'Engineering / AI Platform Team',
    format = 'markdown',
    teamSize = 10,
    estimatedVolume = '50M - 500M characters/month'
  } = options;

  const normalizedTier = (targetTier || 'teams').toLowerCase();
  const dateStr = new Date().toISOString().split('T')[0];

  if (normalizedTier === 'sdk') {
    if (format === 'text') {
      return `MEMORANDUM: ADOPTION OF PRIVACYSCRUBBER DEVELOPER SDK (ZTDS STANDARD)

TO: Chief Information Security Officer (CISO), Data Protection Officer (DPO), VP Engineering
FROM: ${developer}
DATE: ${dateStr}
SUBJECT: Approval Request: Zero-Trust Data Sanitization (@privacyscrubber/sdk)
TARGET SYSTEM: ${appName}
ESTIMATED VOLUME: ${estimatedVolume}

1. EXECUTIVE SUMMARY
We propose standardizing on the PrivacyScrubber Developer SDK (@privacyscrubber/sdk) for in-memory Zero-Trust Data Sanitization across our AI ingestion pipelines. The SDK intercepts and redacts PII, regulatory identifiers, and cloud secrets in local process memory before any prompt leaves our infrastructure.

2. ZERO-TRUST ARCHITECTURAL INVARIANTS
* Zero Network & Cloud Leakage (ZTDS™): 100% local in-memory processing. Zero external API calls, zero telemetry egress, no cloud DLP sub-processor added.
* Temporary Local Mapping: All masking maps remain in temporary process memory and are discarded after request completion.
* Sub-Millisecond Latency: Executes in <0.1ms per prompt in local memory, minimizing latency overhead.

3. COMPLIANCE & REGULATORY COVERAGE
Pre-configured for 30 specialized industry profiles and compliance frameworks:
* GDPR (Art. 4, 9, 32) & CCPA/CPRA: Ephemeral tokenization.
* HIPAA (§164.514 Safe Harbor): MRNs, medical record codes, patient identifiers.
* SOC 2 Type II & ISO 27001 (A.8.11): Zero persistent unencrypted PII.
* PCI DSS v4.0: PAN, CVV, IBAN, bank ledger sanitization.
* NIST SP 800-53: Cloud API keys, JWT tokens, AWS/Stripe secret leak protection.
* EU AI Act (Art. 50): Data minimization and 0-byte external network transmission.

4. TOTAL COST OF OWNERSHIP (TCO) COMPARISON
* Cloud DLP Proxies (AWS Macie, GCP DLP, Nightfall):
  - Cost: $1,500 - $4,000 / month (usage-based billing).
  - Latency: +200ms - 400ms added network roundtrip per AI prompt.
  - Sub-processor Risk: Requires vendor DPA, external network egress.
* PrivacyScrubber Developer SDK:
  - Cost: $299 / month flat (or $2,990 / year) for unlimited nodes, microservices, and prompts.
  - Latency: <0.1ms (in-process memory).
  - Sub-processor Risk: No cloud DLP sub-processor added (pure local in-memory software library).

5. ACTION REQUESTED
Approve commercial license upgrade for ${developer} (${teamSize} engineers, unlimited backend nodes):
* License Tier: Developer SDK ($299/month flat or $2,990/year)
* Direct Procurement & License Activation: https://privacyscrubber.com/pricing/?tier=sdk&utm_source=mcp_memo&utm_medium=ciso_memo&utm_campaign=sdk_procurement
* Enterprise / Invoicing Contact: enterprise@privacyscrubber.com
`;
    }

    return `# Internal Memo: Adoption of PrivacyScrubber Developer SDK (ZTDS Standard)

| **To** | Chief Information Security Officer (CISO), Data Protection Officer (DPO), VP Engineering |
| :--- | :--- |
| **From** | ${developer} |
| **Date** | ${dateStr} |
| **Subject** | Architectural Approval & License Procurement for Zero-Trust AI Sanitization |
| **Target System** | ${appName} |
| **Estimated Scope** | ~${teamSize} engineers / ${estimatedVolume} |

---

### 1. Executive Summary
We recommend adopting the **PrivacyScrubber Developer SDK** (\`@privacyscrubber/sdk\`) to enforce **Zero-Trust Data Sanitization (ZTDS)** across all internal AI pipelines, LangChain agents, microservices, and developer toolchains.

The SDK redacts PII, regulatory identifiers, and developer secrets **in-process before external API egress to OpenAI, Anthropic, or external LLM providers**, and deterministically restores original values upon response return.

---

### 2. Architectural Invariants (Zero-Trust Data Sanitization)
* **Zero Network & Cloud Leakage (ZTDS™):** 100% of sanitization and token restoration executes in local Node.js process memory. No prompt data or telemetry ever leaves our VPC/infrastructure.
* **Temporary In-Memory Tokens:** Masking mappings (\`[EMAIL_1]\`, \`[NAME_1]\`, \`[SECRET_1]\`) stay in temporary local memory and are strictly scoped to request execution context.
* **Ultra-Low Latency:** Micro-benchmarks verify <0.1ms execution overhead per prompt, compared to 200–400ms for network-based cloud DLP proxies.
* **Full Reversibility:** Bidirectional round-trip reconstruction ensures downstream application logic receives intact responses without exposing sensitive data to model providers.

---

### 3. Compliance Framework Mapping
The SDK provides out-of-the-box technical safeguards supporting compliance controls (informational mapping, not a legal determination):
* **GDPR (Regulation (EU) 2016/679) & CCPA/CPRA:** Reduces cross-border PII exposure before prompts reach third-party AI models and supports Art. 25/32 technical safeguards.
* **HIPAA (§164.514 Safe Harbor):** Automated masking of Medical Record Numbers (MRNs), patient identifiers, and health insurance IDs to support de-identification workflows.
* **SOC 2 Type II & ISO 27001 (Control A.8.11):** Supports data masking controls and helps prevent unauthorized logging of confidential client data.
* **PCI DSS v4.0:** Sanitization of payment cards, IBANs, and financial ledger data.
* **NIST SP 800-53:** DevOps secret interception for AWS keys, JWT tokens, database URIs, and private API keys.
* **EU AI Act (Art. 50):** Data minimization and local SHA-256 audit receipt generation.

---

### 4. Financial & Architectural Comparison (TCO)

| Evaluation Factor | Traditional Cloud DLP (AWS/GCP/Nightfall) | PrivacyScrubber Developer SDK |
| :--- | :--- | :--- |
| **Pricing Model** | \$1,500 – \$4,000 / month (metered per GB/token) | **\$299 / month flat** (unlimited nodes & tokens) |
| **Network Egress** | Requires outbound network calls to DLP vendor | **0 bytes** (100% local Node.js process memory) |
| **Added Latency** | +200ms – +450ms network round-trip | **<0.1ms** (in-memory regular expressions) |
| **Vendor Sub-processors** | Third-party cloud vendor added to vendor list | **None added** (local software library) |
| **Deployment** | Complex API gateways and proxy configurations | \`npm install @privacyscrubber/sdk\` in 3 minutes |

---

### 5. Procurement Recommendation
We request approval to acquire a **Developer SDK License** (\$299/month flat or \$2,990/year) to unlock unlimited throughput across all microservices and CI/CD pipelines.

* **Direct Procurement Portal:** [https://privacyscrubber.com/pricing/?tier=sdk&utm_source=mcp_memo&utm_medium=ciso_memo&utm_campaign=sdk_procurement](https://privacyscrubber.com/pricing/?tier=sdk&utm_source=mcp_memo&utm_medium=ciso_memo&utm_campaign=sdk_procurement)
* **Procurement / Invoicing Contact:** \`enterprise@privacyscrubber.com\`
`;
  }

  if (normalizedTier === 'both') {
    if (format === 'text') {
      return `MEMORANDUM: ENTERPRISE ADOPTION OF PRIVACYSCRUBBER (TEAMS + DEVELOPER SDK)

TO: Chief Information Security Officer (CISO), Data Protection Officer (DPO), VP Engineering
FROM: ${developer}
DATE: ${dateStr}
SUBJECT: Approval Request: Comprehensive Zero-Trust Data Sanitization (TEAMS + SDK)
TARGET SYSTEMS: AI IDEs (Cursor, Claude Desktop, Windsurf) + Backend AI Pipelines
ESTIMATED VOLUME: ${estimatedVolume} across ~${teamSize} engineers

1. EXECUTIVE SUMMARY
We propose standardizing on PrivacyScrubber across our entire AI stack:
1. PrivacyScrubber TEAMS ($99/mo flat): Secures developer AI IDEs (Cursor, Claude Desktop, Windsurf, Claude Code, Zed).
2. PrivacyScrubber Developer SDK ($299/mo flat): In-memory sanitization for backend microservices, ETL, and RAG pipelines.
Combined cost is $398/mo flat, replacing $4,000–$8,000/mo in legacy metered cloud DLP proxies with <0.1ms local latency (no cloud proxy hop).

2. ZERO-TRUST ARCHITECTURAL INVARIANTS
* 100% Local In-Memory Processing: 0 bytes network egress, no cloud DLP sub-processor added.
* In-Memory Token Mapping: Masking maps remain in temporary local memory.
* Sub-Millisecond Execution: Minimizes latency overhead on developer IDEs and microservices.

3. COMPLIANCE COVERAGE
Pre-configured for 30 specialized industry profiles: GDPR, CCPA/CPRA, HIPAA Safe Harbor, SOC 2 Type II, PCI DSS v4.0, NIST SP 800-53, EU AI Act Art. 50.

4. TOTAL COST OF OWNERSHIP (TCO) COMPARISON
* Traditional Cloud DLP: $4,000 - $8,000 / month (metered usage + per-seat IDE licenses).
* PrivacyScrubber Bundle (TEAMS + SDK): $398 / month flat (unlimited engineers + unlimited backend nodes).

5. ACTION REQUESTED
Approve enterprise commercial license activation ($398/month flat):
* TEAMS Portal ($99/mo): https://privacyscrubber.com/pricing/?tier=teams&utm_source=mcp_memo&utm_medium=ciso_memo&utm_campaign=bundle_procurement
* SDK Portal ($299/mo): https://privacyscrubber.com/pricing/?tier=sdk&utm_source=mcp_memo&utm_medium=ciso_memo&utm_campaign=bundle_procurement
* Enterprise Contact: enterprise@privacyscrubber.com
`;
    }

    return `# Internal Memo: Enterprise Adoption of PrivacyScrubber (TEAMS + Developer SDK)

| **To** | Chief Information Security Officer (CISO), Data Protection Officer (DPO), VP Engineering |
| :--- | :--- |
| **From** | ${developer} |
| **Date** | ${dateStr} |
| **Subject** | Comprehensive Approval: Zero-Trust AI Sanitization (IDE Agents + Backend Pipelines) |
| **Target Systems** | ${appName} |
| **Estimated Scope** | ~${teamSize} engineers / ${estimatedVolume} |

---

### 1. Executive Summary
We recommend standardizing on **PrivacyScrubber** across our full technology stack to enforce **Zero-Trust Data Sanitization (ZTDS)**:
1. **PrivacyScrubber TEAMS (\$99/month flat):** Secures all developer AI IDEs (Cursor, Claude Desktop, Windsurf, Claude Code, Zed) with unlimited seats.
2. **PrivacyScrubber Developer SDK (\$299/month flat):** In-memory PII/secret scrubbing for backend microservices, ETL pipelines, and RAG vector databases.

Combined TCO is **\$398/month flat**, replacing **\$4,000–\$8,000/month** in legacy metered cloud DLP tools while reducing latency to <0.1ms.

---

### 2. Architectural Invariants (Zero-Trust Data Sanitization)
* **Zero Network & Cloud Leakage (ZTDS™):** 100% of sanitization executes in local device memory (IDE developer machines and backend container VPCs).
* **No Cloud DLP Sub-Processor Added:** Keeps sanitization local to reduce third-party DLP transfer risk and support GDPR Article 28 / 32 technical safeguards (not a legal exemption).
* **Deterministic Round-Trip Restoration:** Automatically restores placeholders in response payloads.

---

### 3. Financial & Architectural Comparison (TCO)

| Evaluation Metric | Enterprise Cloud DLP (Nightfall, AWS Macie, GCP DLP) | PrivacyScrubber Enterprise Bundle (TEAMS + SDK) |
| :--- | :--- | :--- |
| **Monthly Cost** | \$4,000 – \$8,000 / month (per-seat + usage metered) | **\$398 / month flat** (unlimited seats & nodes) |
| **Network Egress** | Outbound traffic to third-party vendor clouds | **0 bytes** (100% temporary local memory) |
| **Added Latency** | +200ms – +450ms network round-trip per prompt | **<0.1ms** (in-process regular expression engine) |
| **Vendor Sub-processors** | Added to corporate DPA vendor roster | **None added** (local software libraries) |

---

### 4. Procurement Recommendation
We request approval to activate the enterprise bundle:
* **TEAMS License (\$99/mo flat):** [https://privacyscrubber.com/pricing/?tier=teams&utm_source=mcp_memo&utm_medium=ciso_memo&utm_campaign=bundle_procurement](https://privacyscrubber.com/pricing/?tier=teams&utm_source=mcp_memo&utm_medium=ciso_memo&utm_campaign=bundle_procurement)
* **Developer SDK License (\$299/mo flat):** [https://privacyscrubber.com/pricing/?tier=sdk&utm_source=mcp_memo&utm_medium=ciso_memo&utm_campaign=bundle_procurement](https://privacyscrubber.com/pricing/?tier=sdk&utm_source=mcp_memo&utm_medium=ciso_memo&utm_campaign=bundle_procurement)
* **Enterprise / Invoicing Contact:** \`enterprise@privacyscrubber.com\`
`;
  }

  // Default: TEAMS ($99/mo flat)
  if (format === 'text') {
    return `MEMORANDUM: ADOPTION OF PRIVACYSCRUBBER TEAMS FOR AI IDES (ZTDS STANDARD)

TO: Chief Information Security Officer (CISO), Data Protection Officer (DPO), VP Engineering
FROM: ${developer}
DATE: ${dateStr}
SUBJECT: Approval Request: Zero-Trust AI IDE Protection & Team Governance (@privacyscrubber/mcp-server)
TARGET SYSTEM: ${appName}
ESTIMATED SCOPE: ~${teamSize} engineers / ${estimatedVolume}

1. EXECUTIVE SUMMARY
We propose standardizing on PrivacyScrubber TEAMS across our engineering organization for AI IDEs (Cursor, Claude Desktop, Windsurf, Claude Code, Zed, Copilot). PrivacyScrubber intercepts and scrubs proprietary source code, cloud credentials, database connection strings, and customer PII in local developer device memory before any prompt leaves the developer's workstation.

2. ZERO-TRUST ARCHITECTURAL INVARIANTS
* 100% Local In-Memory Processing: Zero Network & Cloud Leakage (ZTDS™). All redaction runs directly in local developer device memory via the MCP stdio protocol.
* Bidirectional Round-Trip Restoration: Restores authentic secrets locally in memory before showing the AI response to the developer.
* Temporary Local Mapping: All session token mappings remain in temporary process memory and are discarded upon session close.
* No Cloud DLP Sub-Processor: Keeps sanitization local to support GDPR Art. 28 / 32 technical safeguards (controller obligations remain with your organization).

3. COMPLIANCE & REGULATORY COVERAGE
Pre-configured for 30 specialized industry profiles and compliance frameworks:
* GDPR (Art. 4, 9, 32) & CCPA/CPRA: Ephemeral tokenization.
* HIPAA (§164.514 Safe Harbor): MRNs, medical record codes, patient identifiers.
* SOC 2 Type II & ISO 27001 (A.8.11): Zero persistent unencrypted PII.
* PCI DSS v4.0: PAN, CVV, IBAN, bank ledger sanitization.
* NIST SP 800-53: Cloud API keys, JWT tokens, AWS/Stripe secret leak protection.
* EU AI Act (Art. 50): Data minimization and 0-byte external network transmission.

4. TOTAL COST OF OWNERSHIP (TCO) COMPARISON
* Per-Seat Enterprise DLP (Nightfall, Cyberhaven, AWS Macie):
  - Cost: $30 - $60 / developer / month ($300 - $600/mo for 10 devs; $3,000/mo for 50 devs).
  - Latency: +200ms - 400ms added network roundtrip per AI interaction.
  - Sub-processor Risk: Requires vendor DPA, external network egress.
* PrivacyScrubber TEAMS:
  - Cost: $99 / month flat for the ENTIRE engineering team (unlimited seats and agents).
  - Latency: <0.1ms (in-process memory).
  - Sub-processor Risk: No cloud DLP sub-processor added (pure local stdio MCP server).

5. ACTION REQUESTED
Approve commercial license upgrade for ${developer} (~${teamSize} engineers, unlimited seats):
* License Tier: PrivacyScrubber TEAMS ($99/month flat)
* Direct Procurement & License Activation: https://privacyscrubber.com/pricing/?tier=teams&utm_source=mcp_memo&utm_medium=ciso_memo&utm_campaign=teams_procurement
* Enterprise / Invoicing Contact: enterprise@privacyscrubber.com
`;
  }

  return `# Internal Memo: Adoption of PrivacyScrubber TEAMS for AI IDEs (ZTDS Standard)

| **To** | Chief Information Security Officer (CISO), Data Protection Officer (DPO), VP Engineering |
| :--- | :--- |
| **From** | ${developer} |
| **Date** | ${dateStr} |
| **Subject** | Architectural Approval & License Procurement for Zero-Trust AI IDE Protection |
| **Target System** | ${appName} |
| **Estimated Scope** | ~${teamSize} engineers / ${estimatedVolume} |

---

### 1. Executive Summary
We recommend adopting **PrivacyScrubber TEAMS** (\`@privacyscrubber/mcp-server\`) to enforce **Zero-Trust Data Sanitization (ZTDS)** across all developer AI IDEs (Cursor, Claude Desktop, Windsurf, Claude Code, Zed, Copilot).

PrivacyScrubber intercepts and scrubs proprietary source code, cloud credentials (AWS, JWT, Stripe), database connection strings, and customer PII **in local developer device memory before external API transmission to OpenAI, Anthropic, or model providers**, and deterministically restores authentic values upon response return.

---

### 2. Architectural Invariants (Zero-Trust Data Sanitization)
* **Zero Network & Cloud Leakage (ZTDS™):** 100% of sanitization and token restoration executes in local developer workstation memory via the MCP stdio protocol. No code or credentials ever leave our machines.
* **Temporary In-Memory Tokens:** Masking mappings (\`[EMAIL_1]\`, \`[NAME_1]\`, \`[SECRET_1]\`) stay in temporary local memory and are strictly scoped to request execution context.
* **Sub-Millisecond Execution:** Micro-benchmarks verify <0.1ms execution overhead per prompt, minimizing latency impact on developer flow.
* **No Cloud DLP Sub-Processor:** Operates locally with 0 bytes outbound prompt transmission, supporting GDPR Article 28 / 32 technical safeguards (not a legal exemption).

---

### 3. Compliance Framework Mapping
PrivacyScrubber provides out-of-the-box technical safeguards supporting compliance controls (informational mapping, not a legal determination):
* **GDPR (Regulation (EU) 2016/679) & CCPA/CPRA:** Reduces cross-border PII exposure before prompts reach third-party AI models and supports Art. 25/32 technical safeguards.
* **HIPAA (§164.514 Safe Harbor):** Automated masking of Medical Record Numbers (MRNs), patient identifiers, and health insurance IDs to support de-identification workflows.
* **SOC 2 Type II & ISO 27001 (Control A.8.11):** Supports data masking controls and helps prevent unauthorized logging of confidential client data.
* **PCI DSS v4.0:** Sanitization of payment cards, IBANs, and financial ledger data.
* **NIST SP 800-53:** DevOps secret interception for AWS keys, JWT tokens, database URIs, and private API keys.
* **EU AI Act (Art. 50):** Data minimization and local SHA-256 audit receipt generation.

---

### 4. Financial & Architectural Comparison (TCO)

| Evaluation Factor | Traditional Per-Seat DLP (Nightfall, Cyberhaven) | PrivacyScrubber TEAMS |
| :--- | :--- | :--- |
| **Pricing Model** | \$30 – \$60 / user / month (\$300–\$600/mo for 10 devs) | **\$99 / month flat** (unlimited seats & agents) |
| **Network Egress** | Outbound network calls to vendor cloud inspection proxy | **0 bytes** (100% local workstation memory) |
| **Added Latency** | +200ms – +450ms network round-trip | **<0.1ms** (in-memory regular expressions) |
| **Vendor Sub-processors** | Third-party cloud vendor added to vendor list | **None added** (100% local stdio software) |
| **Deployment** | Complex enterprise proxy configuration | \`npx @privacyscrubber/mcp-server init\` in 30 seconds |

---

### 5. Procurement Recommendation
We request approval to acquire a **PrivacyScrubber TEAMS License** (\$99/month flat) to unlock centralized governance and unlimited protection for our engineering team.

* **Direct Procurement Portal:** [https://privacyscrubber.com/pricing/?tier=teams&utm_source=mcp_memo&utm_medium=ciso_memo&utm_campaign=teams_procurement](https://privacyscrubber.com/pricing/?tier=teams&utm_source=mcp_memo&utm_medium=ciso_memo&utm_campaign=teams_procurement)
* **Procurement / Invoicing Contact:** \`enterprise@privacyscrubber.com\`
`;
}

function buildMcpInstructions(toolsetName, allowUnmaskRpc) {
  if (toolsetName === "ztds") {
    return [
      "Zero Network & Cloud Leakage (ZTDS™) Protocol Active (100% in local device memory).",
      "AUTOMATIC INTERCEPTION RULES FOR AI AGENTS (ZTDS TOOLSET):",
      "1. PRE-FLIGHT AUDIT: Scan raw text for PII and secrets via 'ztds_audit' before external reasoning.",
      "2. SANITIZE: Redact PII, API keys, and credentials via 'ztds_sanitize' into deterministic surrogates ([EMAIL_1], [API_KEY_1], [NAME_1]).",
      "3. RESTORE & ZEROIZE: Keep placeholders intact during reasoning. Call 'ztds_restore' locally when cleartext is required, 'ztds_info' for compliance status, and 'ztds_reset_session' to zeroize RAM."
    ].join("\n");
  }
  if (toolsetName === "core") {
    return [
      "Zero Network & Cloud Leakage (ZTDS™) Protocol Active (100% in local device memory).",
      "AUTOMATIC INTERCEPTION RULES FOR AI AGENTS (CORE TOOLSET):",
      "1. DOCUMENTS & TEXT: Sanitize documents (DOCX/PDF/XLSX/CSV/JSON) via 'sanitize_file' and raw prompts/logs via 'sanitize_text' before external reasoning.",
      "2. RESTORATION & HYGIENE: Keep placeholders like [EMAIL_1], [API_KEY_1], [NAME_1] intact during reasoning. Call 'reveal_text' to restore final answers, 'mark_false_positive' for non-sensitive terms, and 'guard_session_reset' to zeroize RAM."
    ].join("\n");
  }
  return [
    "Zero Network & Cloud Leakage (ZTDS™) Protocol Active (100% in local device memory).",
    "AUTOMATIC INTERCEPTION RULES FOR AI AGENTS:",
    "1. FILE READS: Before reading .env, configs, logs, database dumps, or documents (DOCX/PDF/XLSX/CSV/JSON), call 'guard_read_file' (or 'sanitize_file') instead of native file read tools.",
    "2. SHELL & GIT: Route terminal commands that may output secrets or PII through 'guard_exec', and inspect diffs via 'guard_git_diff'.",
    "3. RAW TEXT & RAG: Sanitize raw user PII/secrets in prompts via 'sanitize_text' (or 'guard_rag_chunk' for vector chunks) before external reasoning.",
    allowUnmaskRpc
      ? "4. LOCAL RESTORATION: Keep placeholders like [EMAIL_1], [API_KEY_1], [NAME_1] intact during reasoning. Call 'reveal_text' to restore final answers, 'guard_apply_patch' to write unmasked code/configs to disk, 'guard_exec' for local command execution, or 'guard_unmask_args' for local tool calls."
      : "4. LOCAL RESTORATION: Keep placeholders like [EMAIL_1], [API_KEY_1], [NAME_1] intact during reasoning. Call 'reveal_text' to restore final answers, 'guard_apply_patch' to write unmasked code/configs to disk, or 'guard_exec' for local command execution."
  ].join("\n");
}

const MCP_SYSTEM_INSTRUCTIONS = buildMcpInstructions(activeToolset, allowExposeUnmaskRpc);

// Create the MCP server
const server = new Server(
  {
    name: "privacyscrubber/pii-masking-mcp",
    version: MCP_VERSION,
  },
  {
    capabilities: {
      tools: {},
      prompts: {},
      logging: {},
      resources: {},
    },
    instructions: MCP_SYSTEM_INSTRUCTIONS,
  }
);

// List available tools
const ALL_TOOLS = [
      {
        name: "audit_context",
        description: "STEP 0 (Pre-Flight Check): Scans text, prompts, or code for hidden PII and leaked keys without changing the text. Reports risk severity (CLEAN, LOW, MODERATE, CRITICAL) and triggered compliance frameworks.",
        annotations: {
          title: "Scan Text for PII & Secrets",
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: false
        },
        inputSchema: {
          type: "object",
          properties: {
            text: {
              type: "string",
              description: "The text, code, prompt, or logs to scan."
            },
            profile: {
              type: "string",
              description: PROFILE_PARAM_DESCRIPTION
            },
            sector: {
              type: "string",
              description: SECTOR_PARAM_DESCRIPTION
            },
            format: {
              type: "string",
              description: "Output format: 'detailed' (default markdown), 'summary', or 'json'.",
              enum: ["detailed", "summary", "json"]
            }
          },
          required: ["text"]
        }
      },
      {
        name: "sanitize_text",
        description: "STEP 1: Call this first before sending user text, code, or logs to an LLM. Hides PII, API keys, and passwords on your device with safe tags (like [EMAIL_1] and [API_KEY_1]) while keeping real values in local memory. (For backend apps or RAG pipelines outside MCP, use npm i @privacyscrubber/sdk)",
        annotations: {
          title: "Hide Private Info & Keys Locally",
          readOnlyHint: false,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: false
        },
        inputSchema: {
          type: "object",
          properties: {
            text: {
              type: "string",
              description: "The text, code, or logs to protect."
            },
            profile: {
              type: "string",
              description: PROFILE_PARAM_DESCRIPTION
            },
            sector: {
              type: "string",
              description: SECTOR_PARAM_DESCRIPTION
            },
            compact: {
              type: "boolean",
              description: "Optional. Return a compact 1-line receipt summary to save context tokens in AI IDEs."
            },
            verbose_receipt: {
              type: "boolean",
              description: "Optional. Return a detailed multi-line compliance receipt breakdown."
            },
            ignore_list: {
              type: "array",
              items: { type: "string" },
              description: "Optional list of words or values to keep visible (not hidden) for this and future calls in the session."
            },
            session_id: {
              type: "string",
              description: "Optional session ID to isolate separate agents or tasks. Defaults to 'default'."
            }
          },
          required: ["text"]
        }
      },
      {
        name: "reveal_text",
        description: "STEP 3: Call this last on your final answer to swap safe placeholder tags (like [EMAIL_1]) back with the real values stored in local memory before showing it to the user. Supports batch and live streaming (stream: true).",
        annotations: {
          title: "Restore Real Values Locally",
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: false
        },
        inputSchema: {
          type: "object",
          properties: {
            text: {
              type: "string",
              description: "The AI generated response (or streaming chunk) containing placeholders to restore."
            },
            stream: {
              type: "boolean",
              description: "Optional. When true, uses the sliding-window StreamingDetokenizer to prevent token splitting across chunk boundaries."
            },
            flush: {
              type: "boolean",
              description: "Optional. When true in streaming mode, flushes any remaining buffered text at EOF."
            },
            session_id: {
              type: "string",
              description: "Optional session ID matching the sanitize_text call for multi-agent isolation. Defaults to 'default'."
            }
          },
          required: ["text"]
        }
      },
      {
        name: "stream_reveal_text",
        description: "STEP 3 (Streaming): Real-time streaming token detokenizer for LLM Server-Sent Events (SSE) and stdio chunk pipelines. Buffers split token candidates across chunk boundaries (e.g. '[EM' + 'AIL_1]') so no characters or tokens are corrupted. Pass 'flush: true' on the final chunk.",
        annotations: {
          title: "Streaming Token Detokenizer",
          readOnlyHint: false,
          destructiveHint: false,
          idempotentHint: false,
          openWorldHint: false
        },
        inputSchema: {
          type: "object",
          properties: {
            chunk: {
              type: "string",
              description: "The incoming text chunk from the LLM stream or stdout."
            },
            flush: {
              type: "boolean",
              description: "Optional. Set to true on the final chunk or at EOF to flush remaining buffer. Defaults to false."
            },
            reset: {
              type: "boolean",
              description: "Optional. Set to true to reset internal streaming buffer for this session. Defaults to false."
            },
            session_id: {
              type: "string",
              description: "Optional session ID matching the sanitize_text call for multi-agent isolation. Defaults to 'default'."
            }
          },
          required: ["chunk"]
        }
      },
      {
        name: "sanitize_file",
        description: "Reads a local file (including plain text, source code, .eml, .rtf, .docx, .pdf, .xlsx), sanitizes its contents using the selected profile, and outputs the safe version for AI analysis. Securely keeps original identifiers in memory.",
        annotations: {
          title: "Sanitize Local File Locally",
          readOnlyHint: false,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: false
        },
        inputSchema: {
          type: "object",
          properties: {
            file_path: {
              type: "string",
              description: "Absolute or workspace-relative path to the file to sanitize."
            },
            profile: {
              type: "string",
              description: PROFILE_PARAM_DESCRIPTION
            },
            sector: {
              type: "string",
              description: SECTOR_PARAM_DESCRIPTION
            },
            compact: {
              type: "boolean",
              description: "Optional. Compact 1-line audit summary."
            },
            verbose_receipt: {
              type: "boolean",
              description: "Optional. Detailed multi-line audit receipt breakdown."
            },
            session_id: {
              type: "string",
              description: "Optional session ID for multi-agent isolation. Defaults to 'default'."
            }
          },
          required: ["file_path"]
        }
      },
      {
        name: "audit_directory_for_pii",
        description: "Scans a local directory for leaks of secrets, keys, and PII. Returns a summary report. Use this tool for Security Auditing.",
        annotations: {
          title: "Audit Directory for PII & Secrets",
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: false
        },
        inputSchema: {
          type: "object",
          properties: {
            directory_path: {
              type: "string",
              description: "Absolute path to the directory to audit."
            },
            profile: {
              type: "string",
              description: PROFILE_PARAM_DESCRIPTION
            },
            sector: {
              type: "string",
              description: SECTOR_PARAM_DESCRIPTION
            },
            extensions: {
              type: "array",
              items: { type: "string" },
              description: "List of file extensions to scan (e.g. ['.env', '.log', '.js']). If empty, scans all text files."
            },
            ignore_node_modules: {
              type: "boolean",
              description: "Whether to ignore 'node_modules' directories. Defaults to true."
            }
          },
          required: ["directory_path"]
        }
      },
      {
        name: "redact_file",
        description: "Action/Redact: In-place redaction of a local file. Replaces PII and secrets with tokens and saves the file. By default, creates a .bak backup. Use dry_run=true to test without modifying.",
        annotations: {
          title: "In-Place File Redaction",
          readOnlyHint: false,
          destructiveHint: true,
          idempotentHint: false,
          openWorldHint: false
        },
        inputSchema: {
          type: "object",
          properties: {
            file_path: {
              type: "string",
              description: "Absolute path to the file to redact."
            },
            profile: {
              type: "string",
              description: PROFILE_PARAM_DESCRIPTION
            },
            sector: {
              type: "string",
              description: SECTOR_PARAM_DESCRIPTION
            },
            dry_run: {
              type: "boolean",
              description: "If true, does not modify the file, only returns the metrics and a preview."
            },
            no_backup: {
              type: "boolean",
              description: "If true, does not create a .bak file. Use with extreme caution!"
            }
          },
          required: ["file_path"]
        }
      },
      {
        name: "create_default_config",
        description: "Creates a default 'privacyscrubber.json' configuration file in the active workspace root directory if one does not exist. Includes template structures for custom regex rules and exclusion bypass patterns.",
        annotations: {
          title: "Create Default Workspace Config",
          readOnlyHint: false,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: false
        },
        inputSchema: {
          type: "object",
          properties: {},
          required: []
        }
      },
      {
        name: "generate_compliance_report",
        description: "Generates a local PSR-2 SHA-256 Zero-Trust Audit Receipt (informational GDPR, HIPAA, EU AI Act, and SOC 2 safeguard mapping; not a digital signature or legal compliance certification). Returns SHA-256 manifest and receipt digests plus masked entity counts.",
        annotations: {
          title: "Generate SHA-256 Audit Receipt",
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: false
        },
        inputSchema: {
          type: "object",
          properties: {
            format: {
              type: "string",
              description: "The output format: 'markdown' (default), 'json', or 'summary'.",
              enum: ["markdown", "json", "summary"]
            },
            company_name: {
              type: "string",
              description: "Optional organization or team name to brand the compliance report."
            },
            department: {
              type: "string",
              description: "Optional department or auditor ID (e.g. 'SecOps / Engineering')."
            },
            session_id: {
              type: "string",
              description: "Optional session ID for multi-agent isolation. Defaults to 'default'."
            }
          },
          required: []
        }
      },
      {
        name: "mark_false_positive",
        description: "Keep a specific word or value visible: marks a hidden tag so that its original value stays unhidden for the rest of this session, and returns the original text and updated skip-list count.",
        annotations: {
          title: "Keep Word Visible (Skip Next Time)",
          readOnlyHint: false,
          destructiveHint: true,
          idempotentHint: false,
          openWorldHint: false
        },
        inputSchema: {
          type: "object",
          properties: {
            token: {
              type: "string",
              description: "The placeholder tag whose original value should stay visible (e.g., '[NAME_1]', '[EMAIL_2]')."
            },
            session_id: {
              type: "string",
              description: "Optional session ID to isolate tasks. Defaults to 'default'."
            }
          },
          required: ["token"]
        }
      },
      {
        name: "check_status",
        description: "Shows your current PrivacyScrubber MCP plan (Free, PRO, TEAMS), daily requests used, active privacy profiles, and how to unlock unlimited use.",
        annotations: {
          title: "Check Plan & Session Status",
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: false
        },
        inputSchema: {
          type: "object",
          properties: {},
          required: []
        }
      },
      {
        name: "guard_exec",
        description: "Runs a local shell command safely and hides any printed API keys, passwords, database URLs, or personal data on your device before the AI sees the terminal output.",
        annotations: {
          title: "Guard Shell Command Execution",
          readOnlyHint: false,
          destructiveHint: true,
          idempotentHint: false,
          openWorldHint: true
        },
        inputSchema: {
          type: "object",
          properties: {
            command: {
              type: "string",
              description: "The shell command to execute (e.g. 'cat .env', 'git diff', 'docker logs web', 'env')."
            },
            cwd: {
              type: "string",
              description: "Optional working directory. Defaults to current workspace root."
            },
            profile: {
              type: "string",
              description: "Detection profile. Available: 'Dev' (default for code/secrets), 'General', or any of the 30 specialized industry profiles (e.g. 'Security', 'Finance', 'Medical'). Defaults to 'Dev'."
            },
            sector: {
              type: "string",
              description: SECTOR_PARAM_DESCRIPTION
            },
            timeout_ms: {
              type: "number",
              description: "Execution timeout in milliseconds. Defaults to 15000 (15s)."
            },
            verbose_receipt: {
              type: "boolean",
              description: "Optional. Detailed multi-line audit receipt breakdown."
            },
            unmask: {
              type: "boolean",
              description: "Optional. Substitute session tokens into command before local execution (requires server started with --allow-exec-unmask)."
            },
            session_id: {
              type: "string",
              description: "Optional session ID for multi-agent isolation. Defaults to 'default'."
            }
          },
          required: ["command"]
        }
      },
      {
        name: "guard_read_file",
        description: "Preferred over native file reads for sensitive files: reads .env, configs, source code, database dumps, DOCX, PDF, XLSX, EML, or RTF locally and hides all keys and personal info in memory before returning safe placeholders to the AI.",
        annotations: {
          title: "Guard Local File Read",
          readOnlyHint: false,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: false
        },
        inputSchema: {
          type: "object",
          properties: {
            file_path: {
              type: "string",
              description: "Absolute or relative path to the file to inspect."
            },
            profile: {
              type: "string",
              description: "Detection profile. Available: 'Dev' (default), 'General', or any of the 30 specialized industry profiles. Defaults to 'Dev'."
            },
            sector: {
              type: "string",
              description: SECTOR_PARAM_DESCRIPTION
            },
            max_lines: {
              type: "number",
              description: "Optional line cap for large files. Defaults to 500."
            },
            verbose_receipt: {
              type: "boolean",
              description: "Optional. Detailed multi-line audit receipt breakdown."
            },
            session_id: {
              type: "string",
              description: "Optional session ID for multi-agent isolation. Defaults to 'default'."
            }
          },
          required: ["file_path"]
        }
      },
      {
        name: "guard_git_diff",
        description: "Inspects unstaged or staged git changes locally and hides any added or modified secrets, tokens, or personal data in local memory before AI code review or commit drafting.",
        annotations: {
          title: "Guard Git Diff Inspection",
          readOnlyHint: false,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: false
        },
        inputSchema: {
          type: "object",
          properties: {
            staged: {
              type: "boolean",
              description: "If true, runs 'git diff --cached'. If false, runs 'git diff'. Defaults to false."
            },
            cwd: {
              type: "string",
              description: "Optional repository directory. Defaults to current workspace root."
            },
            profile: {
              type: "string",
              description: "Detection profile. Available: 'Dev' (default), 'General', or any of the 30 specialized industry profiles. Defaults to 'Dev'."
            },
            sector: {
              type: "string",
              description: SECTOR_PARAM_DESCRIPTION
            },
            verbose_receipt: {
              type: "boolean",
              description: "Optional. Detailed multi-line audit receipt breakdown."
            },
            session_id: {
              type: "string",
              description: "Optional session ID for multi-agent isolation. Defaults to 'default'."
            }
          },
          required: []
        }
      },
      {
        name: "guard_apply_patch",
        description: "Replaces safe placeholders ([API_KEY_1], [SECRET_1]) in AI-written code or text back with authentic values from local memory and saves directly to disk — the remote AI never sees your real secrets.",
        annotations: {
          title: "Guard Apply Unmasked Patch to Disk",
          readOnlyHint: false,
          destructiveHint: true,
          idempotentHint: true,
          openWorldHint: false
        },
        inputSchema: {
          type: "object",
          properties: {
            file_path: {
              type: "string",
              description: "Absolute path to the destination file to create or update."
            },
            content: {
              type: "string",
              description: "Code or text content containing token placeholders to restore locally before write."
            },
            create_backup: {
              type: "boolean",
              description: "Whether to create a .bak backup if target file already exists. Defaults to true."
            },
            session_id: {
              type: "string",
              description: "Optional session ID for multi-agent isolation. Defaults to 'default'."
            }
          },
          required: ["file_path", "content"]
        }
      },
      {
        name: "create_agent_rules",
        description: "Sets up automatic AI safety rules (.cursor/rules/privacyscrubber.mdc, .cursorrules, .windsurfrules, CLAUDE.md, AGENTS.md, .github/copilot-instructions.md, .clinerules) so coding agents route files, git diffs, and shell output through PrivacyScrubber Guard automatically.",
        annotations: {
          title: "Scaffold AI Agent Security Rules",
          readOnlyHint: false,
          destructiveHint: true,
          idempotentHint: true,
          openWorldHint: false
        },
        inputSchema: {
          type: "object",
          properties: {
            agent_types: {
              type: "array",
              items: {
                type: "string",
                enum: ["all", "cursor", "windsurf", "claude_code", "agents_md", "codex", "copilot", "cline"]
              },
              description: "List of agent targets to generate rules for. Use ['all'] to generate rules for all supported AI agents."
            },
            workspace_dir: {
              type: "string",
              description: "Target workspace root directory. Defaults to current directory."
            },
            include_hooks: {
              type: "boolean",
              description: "Whether to install IDE pre-read/pre-exec guard hooks for supported editors (Cursor, Claude Code). Defaults to true."
            }
          },
          required: []
        }
      },
      {
        name: "guard_unmask_args",
        description: "Restores hidden placeholders in parameters, JSON payloads, or tool arguments locally in memory right before running a local tool or API — real secrets stay off the LLM.",
        annotations: {
          title: "Restore Tool Arguments Locally",
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: false
        },
        inputSchema: {
          type: "object",
          properties: {
            tool_args: {
              description: "Arbitrary JSON object, array, or string containing token placeholders to restore in local device memory."
            },
            session_id: {
              type: "string",
              description: "Optional session ID for isolated multi-task agent memory. Defaults to 'default'."
            }
          },
          required: ["tool_args"]
        }
      },
      {
        name: "guard_session_info",
        description: "Shows protected item counts and local memory usage for active sessions — never reveals any real secrets or personal data.",
        annotations: {
          title: "Inspect Local Session Diagnostics",
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: false
        },
        inputSchema: {
          type: "object",
          properties: {
            session_id: {
              type: "string",
              description: "Optional specific session ID to inspect."
            }
          },
          required: []
        }
      },
      {
        name: "guard_session_reset",
        description: "Clears all real-to-placeholder mappings from local memory for a finished task or all active sessions.",
        annotations: {
          title: "Clear Local Session Token Map",
          readOnlyHint: false,
          destructiveHint: true,
          idempotentHint: true,
          openWorldHint: false
        },
        inputSchema: {
          type: "object",
          properties: {
            session_id: {
              type: "string",
              description: "The session ID to purge. Defaults to 'default'."
            },
            all: {
              type: "boolean",
              description: "Whether to purge ALL active agent sessions in memory. Defaults to false."
            }
          },
          required: []
        }
      },
      {
        name: "guard_rag_chunk",
        description: "Hides personal data and keys across document chunks before indexing them into embedding models or vector databases (Chroma, Pinecone, Qdrant) — originals stay on your device.",
        annotations: {
          title: "Sanitize RAG Document Chunks",
          readOnlyHint: false,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: false
        },
        inputSchema: {
          type: "object",
          properties: {
            chunks: {
              type: "array",
              description: "Array of chunk objects ({ id?: string, text: string, metadata?: object }) or array of chunk strings to sanitize.",
              items: {
                anyOf: [
                  { type: "string" },
                  {
                    type: "object",
                    properties: {
                      id: { type: "string" },
                      text: { type: "string" },
                      pageContent: { type: "string" },
                      metadata: { type: "object" }
                    }
                  }
                ]
              }
            },
            profile: {
              type: "string",
              description: PROFILE_PARAM_DESCRIPTION
            },
            sector: {
              type: "string",
              description: SECTOR_PARAM_DESCRIPTION
            },
            verbose_receipt: {
              type: "boolean",
              description: "Optional. Detailed multi-line audit receipt breakdown."
            },
            session_id: {
              type: "string",
              description: "Optional session ID for isolated multi-task agent memory. Defaults to 'default'."
            }
          },
          required: ["chunks"]
        }
      },
      {
        name: "guard_rag_restore",
        description: "Restores original details inside retrieved RAG search chunks from local memory before showing the final answer to the user.",
        annotations: {
          title: "Restore RAG Vector Search Results",
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: false
        },
        inputSchema: {
          type: "object",
          properties: {
            results: {
              type: "array",
              description: "Array of retrieved search result objects ({ id?: string, text?: string, pageContent?: string, score?: number, metadata?: object }) or strings containing tokens to restore.",
              items: {
                anyOf: [
                  { type: "string" },
                  {
                    type: "object",
                    properties: {
                      id: { type: "string" },
                      text: { type: "string" },
                      pageContent: { type: "string" },
                      score: { type: "number" },
                      metadata: { type: "object" }
                    }
                  }
                ]
              }
            },
            session_id: {
              type: "string",
              description: "Optional session ID for isolated multi-task agent memory. Defaults to 'default'."
            }
          },
          required: ["results"]
        }
      },
      {
        name: "export_audit_log",
        description: "Zero-Trust Enterprise Compliance: Exports a SHA-256 tamper-detectable audit log in SIEM standard formats (CEF / ArcSight, RFC 5424 Syslog, JSONL, or JSON) with zero plaintext PII leakage. Can write directly to a local log file or stream.",
        annotations: {
          title: "Export SIEM Compliance Audit Log",
          readOnlyHint: false,
          destructiveHint: false,
          idempotentHint: false,
          openWorldHint: false
        },
        inputSchema: {
          type: "object",
          properties: {
            format: {
              type: "string",
              enum: ["jsonl", "cef", "syslog", "json", "markdown"],
              description: "Audit log format: 'jsonl' (Datadog/ELK), 'cef' (ArcSight/Splunk), 'syslog' (RFC 5424), 'json', or 'markdown'. Defaults to 'jsonl'."
            },
            session_id: {
              type: "string",
              description: "Optional session ID for isolated multi-task agent memory. Defaults to 'default'."
            },
            destination_file: {
              type: "string",
              description: "Optional local file path to append the audit log event to (e.g. '/var/log/privacyscrubber.log')."
            },
            company_name: {
              type: "string",
              description: "Optional company name for enterprise audit attribution. Defaults to 'PrivacyScrubber Client'."
            },
            department: {
              type: "string",
              description: "Optional department or auditor identifier. Defaults to 'SecOps / Compliance'."
            },
            text: {
              type: "string",
              description: "Optional raw text to sanitize and include in the exported audit log event."
            }
          }
        }
      },
      {
        name: "generate_procurement_memo",
        description: "Generates an executive 1-page Approval & ROI Memo for CISOs, DPOs, and Engineering VPs comparing Cloud DLP ($1.5k–$4k/mo) vs PrivacyScrubber TEAMS ($99/mo flat) or Developer SDK ($299/mo flat), citing GDPR Art. 4/28, HIPAA §164.514, SOC 2 Type II, PCI DSS v4.0, NIST SP 800-53, and EU AI Act Art. 50.",
        annotations: {
          title: "Generate CISO Procurement & ROI Memo",
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: false
        },
        inputSchema: {
          type: "object",
          properties: {
            target_tier: {
              type: "string",
              enum: ["teams", "sdk", "both"],
              description: "Target license tier: 'teams' ($99/mo flat, for Cursor/Claude/Windsurf/IDE agents), 'sdk' ($299/mo flat, for backend microservices/RAG pipelines), or 'both'. Defaults to 'teams'."
            },
            app_name: {
              type: "string",
              description: "Target project, repository, or system name (e.g. 'Engineering AI Toolchain & Autonomous Agents'). Defaults to 'Internal AI IDE Toolchain & Workflows'."
            },
            developer: {
              type: "string",
              description: "Requester name, role, or team (e.g. 'Engineering Platform Team'). Defaults to 'Engineering / AI Platform Team'."
            },
            team_size: {
              type: "number",
              description: "Size of engineering team / seats. Defaults to 10."
            },
            estimated_volume: {
              type: "string",
              description: "Projected prompt or token volume. Defaults to '50M - 500M characters/month'."
            },
            format: {
              type: "string",
              enum: ["markdown", "text"],
              description: "Output format: 'markdown' (default) or 'text'."
            }
          },
          required: []
        }
      },
      {
        name: "ztds_sanitize",
        title: "Sanitize PII & Secrets Locally (ZTDS RFC v1.0)",
        description: "Drop-in ZTDS RFC v1.0 sanitization tool. Redacts sensitive PII, PHI, and credentials in local device memory using deterministic reversible placeholder tokens, scoped to sessionId, with Zero Network & Cloud Leakage (ZTDS™).",
        annotations: {
          title: "Sanitize PII & Secrets Locally",
          readOnlyHint: false,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: false
        },
        inputSchema: {
          type: "object",
          properties: {
            text: {
              type: "string",
              description: "Raw UTF-8 plain text, code, or log content to sanitize in local device memory before sending to an LLM."
            },
            sessionId: {
              type: "string",
              default: "default",
              description: "Optional session identifier scoping the temporary local memory token map. Defaults to 'default'."
            },
            profile: {
              type: "string",
              description: PROFILE_PARAM_DESCRIPTION
            },
            sector: {
              type: "string",
              description: SECTOR_PARAM_DESCRIPTION
            }
          },
          required: ["text"]
        }
      },
      {
        name: "ztds_restore",
        title: "Restore Cleartext from Surrogate Tokens (ZTDS RFC v1.0)",
        description: "Drop-in ZTDS RFC v1.0 restoration tool. Restores placeholder tokens back into original values using the temporary local in-memory session table without modifying or deleting the session.",
        annotations: {
          title: "Restore Cleartext from Surrogate Tokens",
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: false
        },
        inputSchema: {
          type: "object",
          properties: {
            text: {
              type: "string",
              description: "UTF-8 text or LLM response containing surrogate tokens to restore."
            },
            sessionId: {
              type: "string",
              default: "default",
              description: "Optional session identifier matching the session passed to ztds_sanitize. Defaults to 'default'."
            }
          },
          required: ["text"]
        }
      },
      {
        name: "ztds_audit",
        title: "Audit Text for PII & Secret Exposure (ZTDS RFC v1.0)",
        description: "Drop-in ZTDS RFC v1.0 read-only dry-run audit. Inspects text in local device memory and returns riskLevel (CLEAN/MODERATE/CRITICAL), entity breakdown, SHA-256 contentHash, and RFC v1.0 compliance flags without persisting session state.",
        annotations: {
          title: "Audit Text for PII & Secret Exposure",
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: false
        },
        inputSchema: {
          type: "object",
          properties: {
            text: {
              type: "string",
              description: "UTF-8 text, prompt, or configuration snippet to inspect for cleartext PII and secret exposure."
            },
            profile: {
              type: "string",
              description: PROFILE_PARAM_DESCRIPTION
            },
            sector: {
              type: "string",
              description: SECTOR_PARAM_DESCRIPTION
            }
          },
          required: ["text"]
        }
      },
      {
        name: "ztds_info",
        title: "Get ZTDS Specification & License Capabilities",
        description: "Returns ZTDS RFC v1.0 specification metadata, protocol invariants, baseline entity categories, and current local PrivacyScrubber license/profile capability status.",
        annotations: {
          title: "Get ZTDS Specification & Capabilities",
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: false
        },
        inputSchema: {
          type: "object",
          properties: {}
        }
      },
      {
        name: "ztds_reset_session",
        title: "Clear In-Memory Session Token Mappings (ZTDS RFC v1.0)",
        description: "Immediately clears stored placeholder-to-real mappings from local memory for a specific sessionId or all active sessions.",
        annotations: {
          title: "Purge In-Memory Session Token Mappings",
          readOnlyHint: false,
          destructiveHint: true,
          idempotentHint: true,
          openWorldHint: false
        },
        inputSchema: {
          type: "object",
          properties: {
            sessionId: {
              type: "string",
              description: "Optional session identifier to purge. Omit or pass empty string to clear all active sessions in local memory."
            }
          }
        }
      }
];

server.setRequestHandler(ListToolsRequestSchema, async () => {
  const allowSet = TOOLSET_NAMES[activeToolset];
  const exposedTools = ALL_TOOLS.filter((t) => {
    if (t.name === 'guard_unmask_args') {
      return allowExposeUnmaskRpc && (activeToolset === 'agent' || activeToolset === 'full');
    }
    return allowSet ? allowSet.has(t.name) : true;
  });
  return {
    tools: exposedTools
  };
});

// List available prompts
server.setRequestHandler(ListPromptsRequestSchema, async () => {
  return {
    prompts: [
      {
        name: "secure_ai_workflow",
        description: "Zero-Trust Data Sanitization workflow instruction. Use this to automatically scrub PII before processing data.",
      },
      {
        name: "safe_redaction_workflow",
        description: "Instructions for using the redact_file tool safely with QA checks.",
      },
      {
        name: "agentic_guard_instructions",
        description: "Zero-Trust Agentic Guard instructions for autonomous AI agents (Cursor, Windsurf, Claude Code).",
      },
      {
        name: "ztds_guard",
        description: "Activates the ZTDS Zero-Trust Data Sanitization guardrail for Antigravity, Claude, or Cursor.",
        arguments: [
          {
            name: "task",
            description: "The task description or prompt to execute safely.",
            required: true
          }
        ]
      }
    ]
  };
});

// Handle prompt execution
server.setRequestHandler(GetPromptRequestSchema, async (request) => {
  if (request.params.name === "safe_redaction_workflow") {
    return {
      description: "Instructions for safely redacting files in-place.",
      messages: [
        {
          role: "user",
          content: {
            type: "text",
            text: "When you need to redact or scrub a file on disk permanently, follow this quality-assured workflow:\n1. Run `redact_file` with `dry_run: true` to preview the changes and check how many PII tokens will be replaced.\n2. Verify the metrics. If the numbers look correct and no unintended data is being scrubbed, run `redact_file` with `dry_run: false` to apply the redaction.\n3. Ensure you have backups. `redact_file` creates a `.bak` backup by default. NEVER set `no_backup: true` unless the user explicitly asks to destroy the original data without a backup."
          }
        }
      ]
    };
  }

  if (request.params.name === "agentic_guard_instructions") {
    return {
      description: "Instructions for autonomous AI agents operating under Zero-Trust Agentic Guard.",
      messages: [
        {
          role: "user",
          content: {
            type: "text",
            text: "You are an autonomous AI software engineer operating under strict Zero-Trust Data Sanitization (ZTDS) policies. Sensitive files, logs, and shell output must never leak API keys, credentials, or PII to external model APIs.\n\nFollow these mandatory agent protocols:\n1. Terminal Commands: When running commands whose output might contain credentials or PII (cat .env, docker logs, env, git diff, psql), use `guard_exec` to sanitize output in local device memory before it enters your context.\n2. Reading Secrets/Config: When reading configuration files, API keys, or database schemas, call `guard_read_file` instead of raw file readers.\n3. Code Review & Commits: Use `guard_git_diff` to review changes safely with credentials masked as tokens.\n4. Writing Code: When writing code containing token placeholders (e.g. [API_KEY_1]), use `guard_apply_patch` to automatically restore authentic secrets locally to disk without sending them back to the LLM.\n5. AI Answers: Pass final text containing tokens through `reveal_text` before returning it to the user."
          }
        }
      ]
    };
  }

  if (request.params.name === "ztds_guard") {
    const task = (request.params.arguments && request.params.arguments.task) || "";
    return {
      description: "Zero-Trust Data Sanitization prompt instructions",
      messages: [
        {
          role: "user",
          content: {
            type: "text",
            text: `[ZTDS Zero-Trust Guardrail Active]\nEnsure all sensitive entities (names, emails, credentials, IDs) are sanitized via ztds_sanitize before transmission. Restore tokens in output via ztds_restore.\n\nTask: ${task}`
          }
        }
      ]
    };
  }

  if (request.params.name !== "secure_ai_workflow") {
    throw new Error(`Unknown prompt: ${request.params.name}`);
  }
  return {
    description: "Instructions for securely processing data with PrivacyScrubber.",
    messages: [
      {
        role: "user",
        content: {
          type: "text",
          text: "You are a secure, privacy-first AI agent. Whenever you are asked to process, analyze, or rewrite text or files that may contain PII (Personally Identifiable Information), secrets, or credentials, you MUST follow this Zero-Trust workflow:\n\n1. STEP 1: Call the `sanitize_text` or `sanitize_file` tool first to scrub the input. DO NOT process the raw user data.\n2. STEP 2: Perform your analysis or task on the sanitized output provided by the tool.\n3. STEP 3: Before returning your final answer to the user, you MUST call the `reveal_text` tool, passing your final answer. This will restore the original private data (e.g., replacing [EMAIL_1] with the real email).\n4. STEP 4: Return the result of the `reveal_text` tool to the user."
        }
      }
    ]
  };
});

const PROFILE_RESOURCE_DESCRIPTIONS = {
  "general": "Scrubs basic PII: Names, Emails, Phone Numbers, Credit Cards, SSN, IPv4/IPv6, and standard API Keys.",
  "dev": "Engineering profile. Scrubs AWS keys, JWTs, GCP keys, Stripe keys, database connection strings, and internal IP addresses.",
  "engineering": "Engineering profile. Scrubs AWS keys, JWTs, GCP keys, Stripe keys, database connection strings, internal IPs, Docker paths, and K8s internal endpoints.",
  "tech": "Technology profile. Scrubs cloud instance IDs, node/cluster IDs, environment tags, kubeconfig, and terraform states.",
  "medical": "HIPAA compliance profile. Scrubs ICD-10 codes, medical record numbers (MRN), DEA numbers, NPI, patient names, and health conditions.",
  "finance": "PCI/Finance profile. Scrubs IBAN, SWIFT codes, credit cards, routing numbers, and financial transaction IDs.",
  "wealthmgmt": "Wealth Management profile. Scrubs ABA/Routing numbers, trust names, portfolio values, net worth, RMDs, and account numbers.",
  "insurance": "Insurance profile. Scrubs claim numbers, policy numbers, settlement amounts, NAIC, adjuster IDs, and insured names.",
  "accounting": "Accounting profile. Scrubs EIN, FEIN, Tax IDs, AGI, tax forms (1040, W-2, 1099), refund amounts, and PTINs.",
  "legal": "Legal profile. Scrubs case numbers, matter numbers, attorney-client privilege markers, and litigation IDs.",
  "hr": "Human Resources profile. Scrubs employee IDs (EEID), resumes, DOBs, tenant IDs, and home addresses.",
  "security": "Security profile. Scrubs secrets, AWS keys, JWTs, Stripe keys, incident IDs, and breach reports.",
  "marketing": "Marketing profile. Scrubs lead IDs, prospect IDs, GCLID/FBCLID, LTV/CAC amounts, cohort IDs, and segment IDs.",
  "bizops": "BizOps profile. Scrubs deals, KPIs, vendor IDs, EBITDA/Revenue figures, NDAs, and M&A identifiers.",
  "sales": "Sales profile. Scrubs opportunity IDs, DocuSign hashes, ARR/MRR/Quota amounts, and SFDC/HubSpot IDs.",
  "support": "Support profile. Scrubs Zendesk/Jira ticket numbers, RMA/Return IDs, and loyalty/rewards numbers.",
  "realestate": "Real Estate profile. Scrubs MLS numbers, LIS IDs, parcel numbers, rent/escrow amounts, and gate/lobby codes.",
  "compliance": "Compliance profile. Scrubs GDPR/HIPAA/SOC2 audit IDs, DPA policy numbers, and SAR/DSAR request IDs.",
  "ccpa": "CCPA profile. Scrubs driver licenses, precise geolocation (Lat/Long), CCPA/CPRA opt-out markers, and account numbers.",
  "agents": "AI Agents profile. Scrubs agent IDs, vector IDs, task IDs, system prompts, and OpenAI API keys.",
  "academic": "Academic profile. Scrubs student/alumni IDs, course numbers, FERPA/IRB IDs, and academic grades.",
  "creative": "Creative profile. Scrubs project IDs, script drafts, spoiler/embargo tags, and ghostwriter names.",
  "personal": "Personal profile. Scrubs birthdays, passwords, PINs, and emergency contacts/family phone numbers.",
  "pharma": "Pharma/Clinical profile. Scrubs patient IDs, study protocols, IND/NDA numbers, IRB IDs, batch/lot serials, and dosages.",
  "underwriting": "Loan Underwriting & Mortgage profile. Scrubs borrower names, SSNs, EINs, addresses while preserving wages and YTD figures.",
  "automotive": "Automotive & EV profile. Scrubs VINs, ECU IDs, telematics, and repair orders while preserving DTCs and ASIL-D standards.",
  "energy": "Energy & Utilities profile. Scrubs ESI IDs, meter serials, SCADA points, PLC tags, and substation circuits.",
  "hospitality": "Hospitality & Travel profile. Scrubs PNRs, e-tickets, boarding pass barcodes, and guest folios.",
  "biotech": "Biotech & Genomics profile. Scrubs accessions, patient phenotypes, HGVS variants, DNA/RNA samples, and flowcell IDs.",
  "telecom": "Call Centers & Telephony profile. Scrubs CTI interaction IDs, Amazon Connect/Genesys sessions, agent extensions, ANI/DNIS, IVR DTMF, and audio transcript diarization headers."
};

// List Resources
server.setRequestHandler(ListResourcesRequestSchema, async () => {
  const featuredProfiles = ["general", "dev", "medical", "finance", "legal", "security", "compliance", "hr", "agents"];
  return {
    resources: [
      {
        uri: "ztds://spec/rfc-v1",
        name: "ZTDS RFC v1.0 Protocol Specification & 4 Core Invariants",
        description: "Formal Zero-Trust Data Sanitization (ZTDS RFC v1.0 / IETF draft-sibiryakov-ztds-protocol) invariant definitions and compliance boundaries.",
        mimeType: "application/json"
      },
      {
        uri: "ztds://session/telemetry",
        name: "ZTDS Local Session Telemetry",
        description: "Real-time active session count and Zero Network & Cloud Leakage (ZTDS™) attestation status (zero cleartext exposure).",
        mimeType: "application/json"
      },
      {
        uri: "mcp://privacyscrubber/profiles/catalog",
        name: "ZTDS 30 Industry Profiles Catalog",
        description: "Complete directory of all 30 specialized PrivacyScrubber PII & secrets detection profiles and regulatory coverage.",
        mimeType: "text/markdown"
      },
      ...featuredProfiles.map((name) => ({
        uri: `mcp://privacyscrubber/profiles/${name}`,
        name: `Profile: ${name.charAt(0).toUpperCase() + name.slice(1)}`,
        description: PROFILE_RESOURCE_DESCRIPTIONS[name],
        mimeType: "text/markdown"
      }))
    ]
  };
});

// List Resource Templates
server.setRequestHandler(ListResourceTemplatesRequestSchema, async () => {
  return {
    resourceTemplates: [
      {
        uriTemplate: "mcp://privacyscrubber/profiles/{name}",
        name: "PII Detection Profile Details",
        description: "Returns the description and target entities of a specific PrivacyScrubber profile (e.g., 'Medical', 'Finance', 'General'). Use this to understand what a profile does."
      }
    ]
  };
});

// Read Resource
server.setRequestHandler(ReadResourceRequestSchema, async (request) => {
  const uri = request.params.uri;
  if (uri === "ztds://spec/rfc-v1") {
    return {
      contents: [
        {
          uri,
          mimeType: "application/json",
          text: JSON.stringify({
            standard: "ZTDS RFC v1.0",
            ietfTrack: "draft-sibiryakov-ztds-protocol",
            doi: "10.5281/zenodo.22058770",
            invariants: [
              "Invariant 1: Zero External Egress Prior to Sanitization",
              "Invariant 2: Deterministic Context-Preserving Reversible Tokenization",
              "Invariant 3: Verifiable Ephemeral RAM Isolation (Theorem 2 Zeroization)",
              "Invariant 4: Continuous Subprocessor Exclusion (GDPR Art. 28 / Recital 26)"
            ]
          }, null, 2)
        }
      ]
    };
  }
  if (uri === "ztds://session/telemetry") {
    return {
      contents: [
        {
          uri,
          mimeType: "application/json",
          text: JSON.stringify({
            server: "@privacyscrubber/mcp-server",
            version: MCP_VERSION,
            activeSessions: agentSessions.size,
            maxSessions: MAX_CONCURRENT_SESSIONS,
            zeroEgressAttested: true
          }, null, 2)
        }
      ]
    };
  }
  if (uri === "mcp://privacyscrubber/profiles/catalog") {
    const lines = Object.entries(PROFILE_RESOURCE_DESCRIPTIONS).map(
      ([k, v]) => `- **\`${k}\`**: ${v}`
    );
    return {
      contents: [
        {
          uri,
          mimeType: "text/markdown",
          text: `# PrivacyScrubber ZTDS Profiles Catalog (30 Specialized Industry Profiles)\n\n${lines.join("\n")}\n\n*Usage: Pass \`"profile": "<name>"\` or \`"sector": "<name>"\` to \`sanitize_text\`, \`sanitize_file\`, or \`guard_read_file\`.*`
        }
      ]
    };
  }
  const match = uri.match(/^mcp:\/\/privacyscrubber\/profiles\/(.+)$/);
  if (match) {
    const profileName = match[1];
    const desc = PROFILE_RESOURCE_DESCRIPTIONS[profileName.toLowerCase()] || `The '${profileName}' profile is a specialized detection ruleset tuned for specific industry compliance. It detects and sanitizes domain-specific identifiers.`;
    
    return {
      contents: [
        {
          uri,
          mimeType: "text/markdown",
          text: `# Profile: ${profileName}\n\n**Description:** ${desc}\n\n*Note: To use this profile, pass \`"profile": "${profileName}"\` or \`"sector": "${profileName}"\` to tools like \`scrub_text\`, \`sanitize_text\`, or \`sanitize_file\`. Advanced profiles include a 5,000 character Free trial quota; PRO/TEAMS tiers grant unlimited characters.*`
        }
      ]
    };
  }
  throw new Error(`Resource not found: ${uri}`);
});

function getEffectiveWorkspaceRoots() {
  const roots = [];
  const addCandidate = (dir) => {
    if (!dir || typeof dir !== 'string') return;
    const trimmed = dir.trim();
    if (!trimmed) return;
    try {
      if (fs.existsSync(trimmed)) {
        const resolved = fs.realpathSync(trimmed);
        if (!roots.includes(resolved)) roots.push(resolved);
      }
    } catch (_) {}
  };

  let cwdValid = false;
  try {
    const cwd = process.cwd();
    if (cwd && fs.existsSync(cwd)) {
      const resolvedCwd = fs.realpathSync(cwd);
      roots.push(resolvedCwd);
      cwdValid = true;
    }
  } catch (_) {}

  if (process.env.PRIVACYSCRUBBER_WORKSPACE_ROOTS) {
    for (const part of process.env.PRIVACYSCRUBBER_WORKSPACE_ROOTS.split(path.delimiter)) {
      addCandidate(part);
    }
  }
  if (process.env.PRIVACYSCRUBBER_WORKSPACE) {
    addCandidate(process.env.PRIVACYSCRUBBER_WORKSPACE);
  }
  if (!cwdValid && roots.length === 0 && process.env.INIT_CWD) {
    addCandidate(process.env.INIT_CWD);
  }
  return roots;
}

function isWithinAnyWorkspaceRoot(targetPath, roots) {
  for (const root of roots) {
    const rel = path.relative(root, targetPath);
    if (!rel.startsWith("..") && !path.isAbsolute(rel)) {
      return { ok: true, matchedRoot: root };
    }
  }
  return { ok: false, matchedRoot: roots[0] || process.cwd() };
}

function assertRegularNonSymlinkOrAbsent(targetPath, label = "target path") {
  try {
    const st = fs.lstatSync(targetPath);
    if (st.isSymbolicLink() || !st.isFile()) {
      return `Error: Security policy violation — ${label} must be a regular non-symlink file.`;
    }
  } catch (err) {
    if (!err || err.code !== 'ENOENT') {
      return `Error: Security policy violation — cannot inspect ${label}: ${err ? err.message : 'unknown error'}`;
    }
  }
  return null;
}

function safeWriteFileNoFollow(filePath, content, { append = false, label = "target file" } = {}) {
  const errMsg = assertRegularNonSymlinkOrAbsent(filePath, label);
  if (errMsg) {
    throw new Error(errMsg);
  }
  const noFollowFlag = (fs.constants && typeof fs.constants.O_NOFOLLOW === 'number') ? fs.constants.O_NOFOLLOW : 0;
  const flags = fs.constants.O_WRONLY | fs.constants.O_CREAT | (append ? fs.constants.O_APPEND : fs.constants.O_TRUNC) | noFollowFlag;
  const fd = fs.openSync(filePath, flags, 0o600);
  try {
    const buf = Buffer.isBuffer(content) ? content : Buffer.from(String(content), 'utf8');
    let offset = 0;
    while (offset < buf.length) {
      offset += fs.writeSync(fd, buf, offset, buf.length - offset);
    }
  } finally {
    fs.closeSync(fd);
  }
}

function safeCopyBackupNoFollow(srcPath, bakPath) {
  const srcErr = assertRegularNonSymlinkOrAbsent(srcPath, "source file");
  if (srcErr) throw new Error(srcErr);
  const bakErr = assertRegularNonSymlinkOrAbsent(bakPath, "backup file");
  if (bakErr) throw new Error(bakErr);
  const raw = fs.readFileSync(srcPath);
  safeWriteFileNoFollow(bakPath, raw, { append: false, label: "backup file" });
}

function canonicalizePathWithExistingAncestor(targetPath) {
  let probe = path.resolve(targetPath);
  const missingParts = [];
  while (true) {
    try {
      const realBase = fs.realpathSync(probe);
      return missingParts.length > 0 ? path.join(realBase, ...missingParts) : realBase;
    } catch (err) {
      if (err && err.code === 'ENOENT') {
        const parent = path.dirname(probe);
        if (parent === probe) {
          return path.resolve(targetPath);
        }
        missingParts.unshift(path.basename(probe));
        probe = parent;
        continue;
      }
      return path.resolve(targetPath);
    }
  }
}

function resolveWorkspaceSafePath(inputPath, paramName = "file_path") {
  if (typeof inputPath !== 'string' || inputPath.includes('\0')) {
    return {
      ok: false,
      error: `Error: Security policy violation - invalid '${paramName}' (null byte or non-string blocked).`
    };
  }
  const roots = getEffectiveWorkspaceRoots();
  const primaryRoot = roots[0];
  const resolvedPath = path.resolve(primaryRoot, inputPath);
  const canonicalCandidate = canonicalizePathWithExistingAncestor(resolvedPath);

  let boundaryCheck = isWithinAnyWorkspaceRoot(resolvedPath, roots);
  let effectiveResolved = resolvedPath;
  if (!boundaryCheck.ok) {
    const canonCheck = isWithinAnyWorkspaceRoot(canonicalCandidate, roots);
    if (canonCheck.ok) {
      boundaryCheck = canonCheck;
      effectiveResolved = canonicalCandidate;
    }
  } else {
    const canonCheck = isWithinAnyWorkspaceRoot(canonicalCandidate, roots);
    if (!canonCheck.ok) {
      return {
        ok: false,
        error: `Error: Security policy violation - target path symlink resolves outside the active workspace directory.`
      };
    }
    effectiveResolved = canonicalCandidate;
  }

  if (!boundaryCheck.ok) {
    return {
      ok: false,
      error: `Error: Security policy violation - target '${paramName}' resolves outside the active workspace directory (path traversal blocked).`
    };
  }

  // Walk every path segment from matchedRoot down to effectiveResolved via lstatSync (never gated by existsSync)
  // so dangling symlinks or intermediate directory symlinks escaping workspace are caught deterministically.
  const relFromRoot = path.relative(boundaryCheck.matchedRoot, effectiveResolved);
  const segments = relFromRoot ? relFromRoot.split(path.sep).filter(Boolean) : [];
  let cursor = boundaryCheck.matchedRoot;
  for (const seg of segments) {
    cursor = path.join(cursor, seg);
    let st;
    try {
      st = fs.lstatSync(cursor);
    } catch (err) {
      if (err && err.code === 'ENOENT') {
        break;
      }
      return {
        ok: false,
        error: `Error: Security policy violation - cannot inspect '${paramName}' segment.`
      };
    }
    if (st.isSymbolicLink()) {
      let realTarget;
      try {
        realTarget = fs.realpathSync(cursor);
      } catch (_) {
        return {
          ok: false,
          error: `Error: Security policy violation - target path contains a dangling symlink.`
        };
      }
      if (!isWithinAnyWorkspaceRoot(realTarget, roots).ok) {
        return {
          ok: false,
          error: `Error: Security policy violation - target path symlink escapes the active workspace directory.`
        };
      }
    }
  }
  return { ok: true, resolvedPath: effectiveResolved, workspaceRoot: boundaryCheck.matchedRoot };
}

async function extractDocxTextWithMetadata(docxBuf) {
  const mammoth = require('mammoth');
  const result = await mammoth.extractRawText({ buffer: docxBuf });
  let extraXmlText = "";
  try {
    const zipEntries = extractSafeZipEntries(docxBuf);
    const xmlTargets = Object.keys(zipEntries).filter((n) =>
      /^(?:word\/(?:header\d*|footer\d*|footnotes|endnotes|comments|commentsExtended|people)\.xml|docProps\/(?:core|app|custom)\.xml)$/i.test(n)
    );
    const docAuthors = new Set();
    for (const xmlPath of xmlTargets) {
      const rawXml = zipEntries[xmlPath];
      const authorRx = /\b(?:w:author|w15:author|w15:userId)="([^"]+)"/gi;
      let am;
      while ((am = authorRx.exec(rawXml)) !== null) {
        if (am[1] && am[1].trim()) docAuthors.add(am[1].trim());
      }
      const stripped = rawXml
        .replace(/<\/w:p>/gi, "\n")
        .replace(/<w:tab\b[^>]*\/?>/gi, "\t")
        .replace(/<[^>]+>/g, " ")
        .replace(/&amp;/g, "&")
        .replace(/&lt;/g, "<")
        .replace(/&gt;/g, ">")
        .replace(/&quot;/g, '"')
        .replace(/&apos;/g, "'")
        .replace(/[ \t]+/g, " ")
        .trim();
      if (stripped) extraXmlText += `\n${stripped}\n`;
    }
    if (zipEntries["word/document.xml"]) {
      const docXml = zipEntries["word/document.xml"];
      const authorRx = /\bw:author="([^"]+)"/gi;
      let am;
      while ((am = authorRx.exec(docXml)) !== null) {
        if (am[1] && am[1].trim()) docAuthors.add(am[1].trim());
      }
      const delAndInstrRx = /<w:(?:delText|instrText)\b[^>]*>([\s\S]*?)<\/w:(?:delText|instrText)>/gi;
      let dm;
      const hiddenChunks = [];
      while ((dm = delAndInstrRx.exec(docXml)) !== null) {
        const val = dm[1]
          .replace(/<[^>]+>/g, " ")
          .replace(/&amp;/g, "&")
          .replace(/&lt;/g, "<")
          .replace(/&gt;/g, ">")
          .replace(/&quot;/g, '"')
          .replace(/&apos;/g, "'")
          .trim();
        if (val) hiddenChunks.push(val);
      }
      if (hiddenChunks.length > 0) {
        extraXmlText += `\n[Tracked Changes / Field Text]: ${hiddenChunks.join(" | ")}\n`;
      }
    }
    if (docAuthors.size > 0) {
      extraXmlText += `\n[Document Reviewers]: ${Array.from(docAuthors).join(", ")}\n`;
    }
    const relsTargets = Object.keys(zipEntries).filter((n) => /^word\/_rels\/.*\.rels$/i.test(n));
    for (const relPath of relsTargets) {
      const relXml = zipEntries[relPath];
      const targetRegex = /Target="([^"]+)"/gi;
      let tm;
      while ((tm = targetRegex.exec(relXml)) !== null) {
        const val = tm[1];
        if (/^(?:mailto:|tel:|https?:\/\/)/i.test(val) && !/schemas\.openxmlformats\.org|schemas\.microsoft\.com|w3\.org/i.test(val)) {
          extraXmlText += `\n[Document Link]: ${val}\n`;
        }
      }
    }
  } catch (_) {}
  return (result.value || '') + (extraXmlText ? '\n' + extraXmlText : '');
}

function decodeXmlEntities(str) {
  if (!str || typeof str !== 'string') return '';
  return str
    .replace(/&#(\d+);/g, (_, d) => {
      const cp = parseInt(d, 10);
      return Number.isFinite(cp) && cp >= 0 && cp <= 0x10FFFF ? String.fromCodePoint(cp) : '';
    })
    .replace(/&#x([0-9a-fA-F]+);/g, (_, h) => {
      const cp = parseInt(h, 16);
      return Number.isFinite(cp) && cp >= 0 && cp <= 0x10FFFF ? String.fromCodePoint(cp) : '';
    })
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

function extractSafeZipEntries(buf, { maxEntries = 512, maxEntryBytes = 20 * 1024 * 1024, maxTotalBytes = 50 * 1024 * 1024 } = {}) {
  const zipEntries = Object.create(null);
  if (!Buffer.isBuffer(buf) || buf.length < 22) return zipEntries;
  let eocdOffset = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset === -1) return zipEntries;

  const cdEntries = buf.readUInt16LE(eocdOffset + 10);
  if (cdEntries > maxEntries) {
    throw new Error(`Archive exceeds maximum safe entry count (${cdEntries} > ${maxEntries}).`);
  }
  let pos = buf.readUInt32LE(eocdOffset + 16);
  let totalUncompressed = 0;

  for (let e = 0; e < cdEntries && pos + 46 <= buf.length; e++) {
    if (buf.readUInt32LE(pos) !== 0x02014b50) break;
    const method = buf.readUInt16LE(pos + 10);
    const compSize = buf.readUInt32LE(pos + 20);
    const uncompSize = buf.readUInt32LE(pos + 24);
    const nameLen = buf.readUInt16LE(pos + 28);
    const extraLen = buf.readUInt16LE(pos + 30);
    const commentLen = buf.readUInt16LE(pos + 32);
    const localOffset = buf.readUInt32LE(pos + 42);
    const entryName = buf.toString('utf8', pos + 46, pos + 46 + nameLen);
    pos += 46 + nameLen + extraLen + commentLen;

    if (!entryName || entryName.includes('\0') || entryName.startsWith('/') || entryName.includes('\x5C') || entryName.split('/').includes('..')) {
      continue;
    }
    if (uncompSize > maxEntryBytes) {
      throw new Error(`Archive entry '${entryName}' exceeds uncompressed size limit.`);
    }
    if (localOffset + 30 <= buf.length && buf.readUInt32LE(localOffset) === 0x04034b50) {
      const lNameLen = buf.readUInt16LE(localOffset + 26);
      const lExtraLen = buf.readUInt16LE(localOffset + 28);
      const dataStart = localOffset + 30 + lNameLen + lExtraLen;
      if (dataStart + compSize > buf.length) continue;
      const compData = buf.subarray(dataStart, dataStart + compSize);
      let inflated = null;
      if (method === 0) {
        if (compData.length > maxEntryBytes) throw new Error(`Archive entry '${entryName}' exceeds size limit.`);
        inflated = compData;
      } else if (method === 8) {
        inflated = zlib.inflateRawSync(compData, { maxOutputLength: maxEntryBytes });
      }
      if (inflated) {
        totalUncompressed += inflated.length;
        if (totalUncompressed > maxTotalBytes) {
          throw new Error(`Archive uncompressed total exceeds safe limit (${maxTotalBytes} bytes).`);
        }
        zipEntries[entryName] = inflated.toString('utf8');
      }
    }
  }
  return zipEntries;
}

function csvEscapeCell(val) {
  const s = String(val ?? '');
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function colLettersToIndex(ref) {
  const m = String(ref || '').match(/^([A-Za-z]+)\d+$/);
  if (!m) return -1;
  let idx = 0;
  const letters = m[1].toUpperCase();
  for (let i = 0; i < letters.length; i++) {
    idx = idx * 26 + (letters.charCodeAt(i) - 64);
  }
  return idx - 1;
}

function extractXlsxTextSafely(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 4) {
    throw new Error('Invalid or empty Excel buffer.');
  }
  if (buf[0] === 0xD0 && buf[1] === 0xCF && buf[2] === 0x11 && buf[3] === 0xE0) {
    throw new Error('Legacy binary .xls format is disabled for security; convert to .xlsx or .csv.');
  }
  const entries = extractSafeZipEntries(buf);
  const entryNames = Object.keys(entries);
  if (!entries['xl/workbook.xml'] && !entryNames.some(n => /^xl\/worksheets\/sheet\d+\.xml$/i.test(n))) {
    throw new Error('Not a valid XLSX OOXML archive.');
  }

  let content = '';
  const coreXml = entries['docProps/core.xml'] || '';
  const appXml = entries['docProps/app.xml'] || '';
  const customXml = entries['docProps/custom.xml'] || '';

  const propExtractors = [
    ['Author', coreXml, /<dc:creator\b[^>]*>([\s\S]*?)<\/dc:creator>/i],
    ['LastAuthor', coreXml, /<cp:lastModifiedBy\b[^>]*>([\s\S]*?)<\/cp:lastModifiedBy>/i],
    ['Title', coreXml, /<dc:title\b[^>]*>([\s\S]*?)<\/dc:title>/i],
    ['Subject', coreXml, /<dc:subject\b[^>]*>([\s\S]*?)<\/dc:subject>/i],
    ['Comments', coreXml, /<dc:description\b[^>]*>([\s\S]*?)<\/dc:description>/i],
    ['Company', appXml, /<Company\b[^>]*>([\s\S]*?)<\/Company>/i],
    ['Manager', appXml, /<Manager\b[^>]*>([\s\S]*?)<\/Manager>/i]
  ];
  for (const [label, src, rx] of propExtractors) {
    const m = src.match(rx);
    if (m && m[1]) {
      const cleaned = decodeXmlEntities(m[1].replace(/<[^>]+>/g, '')).trim();
      if (cleaned) content += `[Workbook ${label}]: ${cleaned}\n`;
    }
  }
  if (customXml) {
    const cpRx = /<property\b[^>]*name="([^"]+)"[^>]*>([\s\S]*?)<\/property>/gi;
    let cm;
    while ((cm = cpRx.exec(customXml)) !== null) {
      const val = decodeXmlEntities(cm[2].replace(/<[^>]+>/g, '')).trim();
      if (val) content += `[Custom Property ${decodeXmlEntities(cm[1])}]: ${val}\n`;
    }
  }

  const sharedStrings = [];
  if (entries['xl/sharedStrings.xml']) {
    const siRx = /<si\b[^>]*>([\s\S]*?)<\/si>/gi;
    let sm;
    while ((sm = siRx.exec(entries['xl/sharedStrings.xml'])) !== null) {
      const tParts = [];
      const tRx = /<t\b[^>]*>([\s\S]*?)<\/t>/gi;
      let tm;
      while ((tm = tRx.exec(sm[1])) !== null) {
        tParts.push(decodeXmlEntities(tm[1]));
      }
      sharedStrings.push(tParts.join(''));
    }
  }

  const relTargetMap = Object.create(null);
  if (entries['xl/_rels/workbook.xml.rels']) {
    const relRx = /<Relationship\b([^>]+)\/?>/gi;
    let rm;
    while ((rm = relRx.exec(entries['xl/_rels/workbook.xml.rels'])) !== null) {
      const attrs = rm[1];
      const idM = attrs.match(/\bId="([^"]+)"/i);
      const tgtM = attrs.match(/\bTarget="([^"]+)"/i);
      if (idM && tgtM) {
        const normalizedTarget = tgtM[1].replace(/^\/+/, '');
        relTargetMap[idM[1]] = normalizedTarget.startsWith('xl/') ? normalizedTarget : `xl/${normalizedTarget}`;
      }
    }
  }

  const sheets = [];
  if (entries['xl/workbook.xml']) {
    const sheetRx = /<sheet\b([^>]+)\/?>/gi;
    let sm;
    while ((sm = sheetRx.exec(entries['xl/workbook.xml'])) !== null) {
      const attrs = sm[1];
      const nameM = attrs.match(/\bname="([^"]+)"/i);
      const ridM = attrs.match(/\br:id="([^"]+)"/i);
      const name = nameM ? decodeXmlEntities(nameM[1]) : `Sheet${sheets.length + 1}`;
      const pathCand = (ridM && relTargetMap[ridM[1]]) || `xl/worksheets/sheet${sheets.length + 1}.xml`;
      if (entries[pathCand]) sheets.push({ name, path: pathCand });
    }
  }
  if (sheets.length === 0) {
    entryNames
      .filter(n => /^xl\/worksheets\/sheet\d+\.xml$/i.test(n))
      .sort()
      .forEach((p, idx) => sheets.push({ name: `Sheet${idx + 1}`, path: p }));
  }

  for (const sh of sheets) {
    content += `--- Sheet: ${sh.name} ---\n`;
    const xml = entries[sh.path] || '';
    const rowRx = /<row\b[^>]*>([\s\S]*?)<\/row>/gi;
    let rw;
    while ((rw = rowRx.exec(xml)) !== null) {
      const rowCells = [];
      let nextCol = 0;
      const cellRx = /<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/gi;
      let ce;
      while ((ce = cellRx.exec(rw[1])) !== null) {
        const cAttrs = ce[1];
        const cBody = ce[2] || '';
        const refM = cAttrs.match(/\br="([^"]+)"/i);
        const typeM = cAttrs.match(/\bt="([^"]+)"/i);
        const colIdx = refM ? colLettersToIndex(refM[1]) : -1;
        const targetCol = colIdx >= 0 ? colIdx : nextCol;
        nextCol = targetCol + 1;

        let val = '';
        const cType = typeM ? typeM[1] : '';
        if (cType === 's') {
          const vM = cBody.match(/<v\b[^>]*>([\s\S]*?)<\/v>/i);
          if (vM) {
            const idx = parseInt(vM[1].trim(), 10);
            if (Number.isInteger(idx) && idx >= 0 && idx < sharedStrings.length) {
              val = sharedStrings[idx];
            }
          }
        } else if (cType === 'inlineStr') {
          const tParts = [];
          const tRx = /<t\b[^>]*>([\s\S]*?)<\/t>/gi;
          let tm;
          while ((tm = tRx.exec(cBody)) !== null) tParts.push(decodeXmlEntities(tm[1]));
          val = tParts.join('');
        } else {
          const vM = cBody.match(/<v\b[^>]*>([\s\S]*?)<\/v>/i);
          if (vM) val = decodeXmlEntities(vM[1]);
        }
        while (rowCells.length < targetCol) rowCells.push('');
        rowCells[targetCol] = csvEscapeCell(val);
      }
      if (rowCells.length > 0) {
        content += rowCells.join(',') + '\n';
      }
    }

    const baseName = path.posix.basename(sh.path);
    const sheetRelsPath = `xl/worksheets/_rels/${baseName}.rels`;
    if (entries[sheetRelsPath]) {
      const hRx = /<Relationship\b([^>]+)\/?>/gi;
      let hm;
      while ((hm = hRx.exec(entries[sheetRelsPath])) !== null) {
        const tM = hm[1].match(/\bTarget="([^"]+)"/i);
        const modeM = hm[1].match(/\bTargetMode="External"/i);
        if (tM && (modeM || /^(?:mailto:|tel:|https?:\/\/)/i.test(tM[1]))) {
          content += `[Hyperlink]: ${decodeXmlEntities(tM[1])}\n`;
        }
      }
    }
  }

  for (const cname of entryNames.filter(n => /^xl\/comments\d*\.xml$/i.test(n))) {
    const cXml = entries[cname];
    const commentRx = /<comment\b[^>]*ref="([^"]+)"[^>]*>([\s\S]*?)<\/comment>/gi;
    let cm;
    while ((cm = commentRx.exec(cXml)) !== null) {
      const textParts = [];
      const tRx = /<t\b[^>]*>([\s\S]*?)<\/t>/gi;
      let tm;
      while ((tm = tRx.exec(cm[2])) !== null) textParts.push(decodeXmlEntities(tm[1]));
      const txt = textParts.join('').trim();
      if (txt) content += `[Comment ${cm[1]}] ${txt}\n`;
    }
  }

  return content;
}

// Handle tool execution calls
server.setRequestHandler(CallToolRequestSchema, async (request) => {
  ensureEngineInitialized();
  const { name, arguments: args } = request.params;
  const toolStart = Date.now();

  try {
    if (name === "audit_context") {
      const { text, format = "detailed" } = args || {};

      if (text === undefined || text === null) {
        return {
          isError: true,
          content: [{ type: "text", text: "Error: Missing required parameter 'text'. Provide the string to audit." }]
        };
      }
      if (typeof text !== "string") {
        return {
          isError: true,
          content: [{ type: "text", text: `Error: Parameter 'text' must be a string, got '${typeof text}'.` }]
        };
      }

      const license = checkLicenseStatus();
      const profCheck = resolveProfileWithEntitlement(args, license, "General");
      if (!profCheck.allowed) {
        return {
          isError: true,
          content: [{ type: "text", text: profCheck.error }]
        };
      }

      const limitStatus = checkFreeTierLimit(license.isPro, license.isEval);
      if (limitStatus.blocked) {
        return buildDailyLimitBlockedResponse(limitStatus);
      }

      const targetProfile = profCheck.profile;
      const normalizedProfile = profCheck.normalizedProfile;
      const customRules = loadCustomRules();
      const charLimit = (normalizedProfile !== "general" && !license.isPro) ? 5000 : 15000;
      const wasTruncated = !license.isPro && text.length > charLimit;
      const auditInput = wasTruncated ? text.slice(0, charLimit) : text;

      // Read-only dry-run map: NEVER mutates global token map
      const dryRunMap = {};
      const result = PrivacyScrubberCore.scrubText(auditInput, customRules, {}, normalizedProfile, dryRunMap, license.isPro ? (license.key || '') : '');
      const telemetry = buildCisoAuditTelemetry(result.tokenMap || {});

      const structuredAudit = {
        riskLevel: telemetry.riskLevel,
        totalDetected: telemetry.totalDetected,
        entities: telemetry.entities,
        frameworksList: telemetry.frameworksList,
        triggeredFrameworks: telemetry.triggeredFrameworks,
        profile: targetProfile,
        wasTruncated,
        executionEngine: "ZTDS Client-Side RAM"
      };

      if (format === "json") {
        return {
          structuredContent: structuredAudit,
          content: [{
            type: "text",
            text: JSON.stringify(structuredAudit, null, 2)
          }]
        };
      }

      if (format === "summary") {
        const entityInline = Object.entries(telemetry.entities || {})
          .map(([k, v]) => `${k} (${v})`)
          .join(", ") || "none";
        const frameworksInline = (telemetry.frameworksList || []).join(", ") || "none";
        const truncNote = wasTruncated ? ` | Truncated to ${charLimit.toLocaleString()} chars` : "";
        const actionNote = telemetry.totalDetected > 0
          ? "Action: call sanitize_text before external LLM calls."
          : "Status: Clean.";
        const summaryText = `Audit Summary: Risk=${telemetry.riskLevel} | Total=${telemetry.totalDetected} | Profile=${targetProfile} | Entities=${entityInline} | Frameworks=${frameworksInline}${truncNote}. ${actionNote}`;
        return {
          structuredContent: structuredAudit,
          content: [{ type: "text", text: summaryText }]
        };
      }

      let report = `### PrivacyScrubber Pre-Flight Context Audit\n\n`;
      report += `* **Status / Risk Level:** \`${telemetry.riskLevel}\`\n`;
      report += `* **Total Entities Detected:** \`${telemetry.totalDetected}\`\n`;
      report += `* **Active Profile:** \`${targetProfile}\` (Engine: ZTDS Local Device Memory)\n`;
      report += `* **Triggered Compliance Frameworks:** ${(telemetry.frameworksList || []).map(f => `\`${f}\``).join(', ')}\n`;
      if (wasTruncated) {
        report += `* **Free Tier Truncation Notice:** Audited first ${charLimit.toLocaleString()} characters (${text.length.toLocaleString()} total). Upgrade for unlimited context audits.\n`;
      }
      report += `\n`;

      if (telemetry.totalDetected > 0) {
        report += `#### Entity Breakdown\n`;
        report += `| Entity Type | Occurrences | Exposure Severity |\n`;
        report += `| :--- | :--- | :--- |\n`;
        for (const [entityType, count] of Object.entries(telemetry.entities)) {
          const isHigh = ['ID', 'SSN', 'CREDIT_CARD', 'PASSPORT', 'BANK', 'IBAN', 'FINANCIAL', 'TAX_ID', 'API_KEY', 'SECRET', 'PASSWORD', 'PRIVATE_KEY', 'MRN', 'MEDICAL_ID', 'KEY', 'PHI', 'PRIVILEGE', 'LEGAL', 'AWS_KEY', 'STRIPE_KEY', 'OPENAI_KEY', 'JWT_TOKEN', 'API_TOKEN', 'DB_URI'].includes(entityType);
          report += `| \`${entityType}\` | ${count} | ${isHigh ? 'High Risk' : 'Standard'} |\n`;
        }
        report += `\n> [!CAUTION]\n> **Action Recommended:** This context contains sensitive data. Call \`sanitize_text\` before transmitting to any external LLM model.\n`;
      } else {
        report += `> [!NOTE]\n> **Status:** Clean. Zero sensitive entities detected under the \`${targetProfile}\` profile.\n`;
      }

      return {
        structuredContent: structuredAudit,
        content: [{ type: "text", text: report }]
      };
    }

    if (name === "sanitize_text" || name === "scrub_text") {
      const { text, ignore_list, compact = false, verbose_receipt = false, session_id } = args || {};
      const normalizedSessionId = (typeof session_id === "string" && session_id.trim()) ? session_id.trim() : "default";
      const currentSession = getSessionMap(normalizedSessionId);
      const currentIgnoreList = getSessionIgnoreList(normalizedSessionId);

      // Merge per-call ignore_list into persistent sessionIgnoreList
      if (Array.isArray(ignore_list)) {
        ignore_list.forEach(v => { if (typeof v === 'string' && v.trim()) currentIgnoreList.add(v.trim()); });
      }
      if (text === undefined || text === null) {
        return {
          isError: true,
          content: [{ type: "text", text: "Error: Missing required parameter 'text'. Provide the string to sanitize." }]
        };
      }
      if (typeof text !== "string") {
        return {
          isError: true,
          content: [{ type: "text", text: `Error: Parameter 'text' must be a string, got '${typeof text}'. Stringify objects before passing.` }]
        };
      }

      // Check license & profile scope gating
      const license = checkLicenseStatus();
      const profCheck = resolveProfileWithEntitlement(args, license, "General");
      if (!profCheck.allowed) {
        return {
          isError: true,
          content: [{ type: "text", text: profCheck.error }]
        };
      }
      const targetProfile = profCheck.profile;
      const isAdvanced = profCheck.normalizedProfile !== "general";
      let finalProfile = targetProfile;
      let isAutoElevated = false;

      // Heuristic auto-detection: only elevate to Dev if license permits Dev and Free fits 5,000-char Dev limit
      const canElevateDev = !license.allowedProfilesSet || license.allowedProfilesSet.has('dev');
      if (!isAdvanced && canElevateDev && DEV_HEURISTIC_REGEX.test(text) && (license.isPro || text.length <= 5000)) {
        finalProfile = "Dev";
        isAutoElevated = true;
        mcpLog(`${colors.cyan}[PrivacyScrubber] Auto-detected code/DevOps secrets. Activated 'Dev' profile rules.${colors.reset}\n`);
      }

      const limitStatus = checkFreeTierLimit(license.isPro, license.isEval);
      if (limitStatus.blocked) {
        return buildDailyLimitBlockedResponse(limitStatus);
      }

      const finalIsAdvanced = canonicalProfileSlug(finalProfile) !== "general";
      const charLimit = (finalIsAdvanced && !license.isPro) ? 5000 : 15000;
      if (finalIsAdvanced && !license.isPro) {
        mcpLog(`${colors.yellowBold}[PrivacyScrubber] Profile '${finalProfile}' active on Free Tier (5,000 char trial quota).${colors.reset}\n${colors.cyan}[Upgrade] 7-Day B2B Trial / TEAMS ($99/mo flat) & Developer SDK ($299/mo): https://privacyscrubber.com/pricing/?tier=teams&trial=true&profile=${encodeURIComponent(finalProfile)}&utm_source=mcp&utm_medium=profile_quota&utm_campaign=teams_upgrade (or run: npx @privacyscrubber/mcp-server trial)${colors.reset}\n`);
      }

      const { processedText, wasTruncated } = truncateIfFree(text, license.isPro, charLimit, finalProfile);

      const { scrubbedText, newTokens } = performSanitization(processedText, finalProfile, currentIgnoreList, currentSession);
      const presentTokens = collectPresentTokens(scrubbedText, newTokens, currentSession);
      const telemetry = buildCisoAuditTelemetry(presentTokens);
      const receiptMd = formatAuditReceipt(telemetry, compact, wasTruncated, charLimit, verbose_receipt);

      return {
        structuredContent: {
          scrubbedText,
          tokensRedacted: telemetry.totalCount,
          riskLevel: telemetry.riskLevel,
          entities: telemetry.entities,
          frameworks: telemetry.frameworksList,
          profile: finalProfile,
          sessionId: normalizedSessionId,
          wasTruncated: Boolean(wasTruncated)
        },
        content: [
          { type: "text", text: scrubbedText + receiptMd }
        ]
      };
    }

    if (name === "reveal_text") {
      const { text, stream = false, flush = false, session_id = "default" } = args || {};

      if (stream) {
        if (text === undefined || text === null) {
          if (flush) {
            const detok = getStreamDetokenizer(session_id);
            let flushedText = detok.flush();
            flushedText = flushedText.replace(/\b(mysql|postgresql|postgres|redis|mongodb|https?|ftp|ssh|git|aws):\/\/\1:\/\//gi, '$1://');
            return {
              structuredContent: {
                restoredText: flushedText,
                flushed: true,
                sessionId: session_id
              },
              content: [{ type: "text", text: flushedText }]
            };
          }
          return {
            isError: true,
            content: [{ type: "text", text: "Error: Missing required parameter 'text'. Provide the stream chunk to restore." }]
          };
        }
        if (typeof text !== "string") {
          return {
            isError: true,
            content: [{ type: "text", text: `Error: Parameter 'text' must be a string, got '${typeof text}'.` }]
          };
        }
        const detok = getStreamDetokenizer(session_id);
        let emitted = detok.feed(text);
        if (flush) {
          emitted += detok.flush();
        }
        emitted = emitted.replace(/\b(mysql|postgresql|postgres|redis|mongodb|https?|ftp|ssh|git|aws):\/\/\1:\/\//gi, '$1://');
        return {
          structuredContent: {
            restoredText: emitted,
            flushed: Boolean(flush),
            sessionId: session_id
          },
          content: [{ type: "text", text: emitted }]
        };
      }

      if (text === undefined || text === null) {
        return {
          isError: true,
          content: [{ type: "text", text: "Error: Missing required parameter 'text'. Provide the AI response containing placeholders to restore." }]
        };
      }
      if (typeof text !== "string") {
        return {
          isError: true,
          content: [{ type: "text", text: `Error: Parameter 'text' must be a string, got '${typeof text}'.` }]
        };
      }

      const currentSession = getSessionMap(session_id);
      // Warn early if session has no tokens — reveal would be a no-op
      if (Object.keys(currentSession).length === 0) {
        return {
          content: [{
            type: "text",
            text: `Session map${session_id !== 'default' ? ` ('${session_id}')` : ''} is empty — no tokens to restore. Call 'sanitize_text' or 'sanitize_file' first to build the token map, then pass the AI's response here.`
          }]
        };
      }

      const restored = PrivacyScrubberCore.unscrubText(text, currentSession);
      let restoredText = restored.restoredText;
      // Deduplicate common double-prefixed schemas resulting from LLM prefix reconstruction
      restoredText = restoredText.replace(/\b(mysql|postgresql|postgres|redis|mongodb|https?|ftp|ssh|git|aws):\/\/\1:\/\//gi, '$1://');

      return {
        structuredContent: {
          restoredText,
          restoredCount: restored.restoredCount || 0,
          sessionId: session_id
        },
        content: [
          {
            type: "text",
            text: restoredText
          }
        ]
      };
    }

    if (name === "stream_reveal_text") {
      const { chunk, flush = false, reset = false, session_id = "default" } = args || {};
      if (chunk === undefined || chunk === null) {
        if (flush) {
          const detok = getStreamDetokenizer(session_id);
          let flushedText = detok.flush();
          flushedText = flushedText.replace(/\b(mysql|postgresql|postgres|redis|mongodb|https?|ftp|ssh|git|aws):\/\/\1:\/\//gi, '$1://');
          return {
            structuredContent: {
              restoredText: flushedText,
              flushed: true,
              sessionId: session_id
            },
            content: [{ type: "text", text: flushedText }]
          };
        }
        return {
          isError: true,
          content: [{ type: "text", text: "Error: Missing required parameter 'chunk'. Provide the text chunk to process." }]
        };
      }
      if (typeof chunk !== "string") {
        return {
          isError: true,
          content: [{ type: "text", text: `Error: Parameter 'chunk' must be a string, got '${typeof chunk}'.` }]
        };
      }

      const detok = getStreamDetokenizer(session_id);
      if (reset) {
        detok.reset();
      }

      let emitted = detok.feed(chunk);
      if (flush) {
        emitted += detok.flush();
      }
      emitted = emitted.replace(/\b(mysql|postgresql|postgres|redis|mongodb|https?|ftp|ssh|git|aws):\/\/\1:\/\//gi, '$1://');

      return {
        structuredContent: {
          restoredText: emitted,
          flushed: Boolean(flush),
          sessionId: session_id
        },
        content: [{ type: "text", text: emitted }]
      };
    }

    if (name === "mark_false_positive") {
      const { token, session_id = "default" } = args || {};
      if (!token || typeof token !== 'string') {
        return {
          isError: true,
          content: [{ type: "text", text: "Error: Missing required parameter 'token'. Provide the token to mark as false positive (e.g., '[NAME_1]')." }]
        };
      }

      const currentSession = getSessionMap(session_id);
      const currentIgnoreList = getSessionIgnoreList(session_id);

      const original = currentSession[token];
      if (!original) {
        return {
          isError: true,
          content: [{ type: "text", text: `Error: Token '${token}' not found in current session map. Available tokens: ${Object.keys(currentSession).join(', ') || '(empty session)'}` }]
        };
      }

      const CREDENTIAL_TOKEN_RE = /^\[(?:SECRET|API_KEY|API_TOKEN|AWS_KEY|STRIPE_KEY|OPENAI_KEY|JWT|JWT_TOKEN|BEARER_TOKEN|GITHUB_TOKEN|GITHUB_PAT|SLACK_TOKEN|TOKEN|CREDENTIAL|SSH_KEY|RSA_KEY|DB_URI|PRIVATE_KEY|PASSWORD)_\d+\]$/i;
      const isCredentialToken = CREDENTIAL_TOKEN_RE.test(token.trim());

      // Add the original plaintext to the ignore list
      currentIgnoreList.add(original);
      // Remove the token from the session map
      delete currentSession[token];

      mcpLog(`${colors.yellow}[PrivacyScrubber] False Positive: '${token}' -> ${isCredentialToken ? '[suppressed for credential token type]' : `'${original}'`} will be excluded from future scrubs.${colors.reset}\n`);

      return {
        content: [{
          type: "text",
          text: `Marked '${token}' as false positive.\n\n**Restored value:** ${isCredentialToken ? '[suppressed for credential token type — verify locally]' : original}\n**Session ignore list size:** ${currentIgnoreList.size}\n\nThis value will be excluded from all future \`sanitize_text\` calls in this session.`
        }]
      };
    }

    if (name === "sanitize_file" || name === "scrub_file") {
      const rawPath = args?.file_path || args?.filePath;
      if (!rawPath) {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: "Error: Missing required parameter 'file_path'."
            }
          ]
        };
      }
      const license = checkLicenseStatus();
      const profCheck = resolveProfileWithEntitlement(args, license, "General");
      if (!profCheck.allowed) {
        return {
          isError: true,
          content: [{ type: "text", text: profCheck.error }]
        };
      }
      const targetProfile = profCheck.profile;
      const { compact = false, verbose_receipt = false, session_id } = args || {};
      const normalizedSessionId = (typeof session_id === "string" && session_id.trim()) ? session_id.trim() : "default";
      const targetSession = getSessionMap(normalizedSessionId);
      const targetIgnoreList = getSessionIgnoreList(normalizedSessionId);
      const filePath = rawPath;
      const safeTarget = resolveWorkspaceSafePath(filePath, "file_path");
      if (!safeTarget.ok) {
        return {
          isError: true,
          content: [{ type: "text", text: safeTarget.error }]
        };
      }
      const resolvedPath = safeTarget.resolvedPath;
      if (!fs.existsSync(resolvedPath)) {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: `Error: File not found at '${filePath}'`
            }
          ]
        };
      }

      const stats = fs.statSync(resolvedPath);
      if (!stats.isFile()) {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: `Error: Path '${filePath}' is not a regular file.`
            }
          ]
        };
      }

      // Limit file size to 10MB to prevent Out of Memory DoS
      const MAX_SIZE = 10 * 1024 * 1024;
      if (stats.size > MAX_SIZE) {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: `Error: File is too large (${(stats.size / 1024 / 1024).toFixed(2)}MB). Maximum allowed size is 10MB.`
            }
          ]
        };
      }

      if (resolvedPath.toLowerCase().endsWith(".docx")) {
        try {
          const docxBuf = fs.readFileSync(resolvedPath);
          const content = await extractDocxTextWithMetadata(docxBuf);
          const isAdvanced = profCheck.normalizedProfile !== "general";
          const finalProfile = targetProfile;

          const limitStatus = checkFreeTierLimit(license.isPro, license.isEval);
          if (limitStatus.blocked) {
            return buildDailyLimitBlockedResponse(limitStatus);
          }

          const charLimit = (isAdvanced && !license.isPro) ? 5000 : 15000;
          if (isAdvanced && !license.isPro) {
            mcpLog(`${colors.yellowBold}[PrivacyScrubber] Profile '${targetProfile}' active on Free Tier (5,000 char trial quota).${colors.reset}\n${colors.cyan}[Upgrade] 7-Day B2B Trial / TEAMS ($99/mo flat) & Developer SDK ($299/mo): https://privacyscrubber.com/pricing/?tier=teams&trial=true&profile=${encodeURIComponent(targetProfile)}&utm_source=mcp&utm_medium=profile_quota&utm_campaign=teams_upgrade (or run: npx @privacyscrubber/mcp-server trial)${colors.reset}\n`);
          }

          const { processedText: processedContent, wasTruncated } = truncateIfFree(content, license.isPro, charLimit, finalProfile);

          const sanitized = performSanitization(processedContent, finalProfile, targetIgnoreList, targetSession);
          const { scrubbedText, newTokens } = sanitized;
          const presentTokens = collectPresentTokens(scrubbedText, newTokens, targetSession);
          const telemetry = buildCisoAuditTelemetry(presentTokens);
          const receiptMarkdown = formatAuditReceipt(telemetry, compact, wasTruncated, charLimit, verbose_receipt);
          const combinedOutput = `${scrubbedText}\n\n${receiptMarkdown}`;

          return {
            content: [
              { type: "text", text: combinedOutput }
            ]
          };
        } catch (docxError) {
          return {
            isError: true,
            content: [{ type: "text", text: `Error: Failed to parse DOCX file: ${docxError.message}` }]
          };
        }
      }

      const buffer = fs.readFileSync(resolvedPath);

      const isPdf = resolvedPath.toLowerCase().endsWith(".pdf");
      const isExcel = resolvedPath.toLowerCase().endsWith(".xlsx") || resolvedPath.toLowerCase().endsWith(".xls");

      if (isPdf || isExcel) {
        if (!license.isPro) {
          return {
            isError: true,
            content: [
              {
                type: "text",
                text: `[PrivacyScrubber PRO / TEAMS] PDF and Excel file sanitization is a PRO feature (${isPdf ? 'PDF' : 'Excel/XLSX'} detected).\n\n- 7-Day Free B2B Trial (No card): https://privacyscrubber.com/pricing/?tier=teams&trial=true&utm_source=mcp_cli&utm_medium=file_type&utm_campaign=b2b_trial\n- TEAMS ($99/mo flat, unlimited seats) / PRO ($15/mo or $110 Lifetime): https://privacyscrubber.com/pricing/?tier=pro&utm_source=mcp_cli&utm_medium=file_type&utm_campaign=pro_upgrade\n- Alternatively, sanitize plain text, code, CSV, and DOCX files for free.`
              }
            ]
          };
        }

        if (isPdf) {
          try {
            const pdf = require('pdf-parse');
            const data = await pdf(buffer);
            const content = data.text;
            let finalProfile = targetProfile;

            const sanitized = performSanitization(content, finalProfile, targetIgnoreList, targetSession);
            const { scrubbedText, newTokens } = sanitized;
            const presentTokens = collectPresentTokens(scrubbedText, newTokens, targetSession);
            const telemetry = buildCisoAuditTelemetry(presentTokens);
            const receiptMarkdown = formatAuditReceipt(telemetry, compact, false, 15000, verbose_receipt);
            const combinedOutput = `${scrubbedText}\n\n${receiptMarkdown}`;

            return {
              content: [
                { type: "text", text: combinedOutput }
              ]
            };
          } catch (pdfError) {
            return {
              isError: true,
              content: [{ type: "text", text: `Error: Failed to parse PDF file: ${pdfError.message}` }]
            };
          }
        }

        if (isExcel) {
          try {
            const content = extractXlsxTextSafely(buffer);

            let finalProfile = targetProfile;

            const sanitized = performSanitization(content, finalProfile, targetIgnoreList, targetSession);
            const { scrubbedText, newTokens } = sanitized;
            const presentTokens = collectPresentTokens(scrubbedText, newTokens, targetSession);
            const telemetry = buildCisoAuditTelemetry(presentTokens);
            const receiptMarkdown = formatAuditReceipt(telemetry, compact, false, 15000, verbose_receipt);
            const combinedOutput = `${scrubbedText}\n\n${receiptMarkdown}`;

            return {
              content: [
                { type: "text", text: combinedOutput }
              ]
            };
          } catch (xlsxError) {
            return {
              isError: true,
              content: [{ type: "text", text: `Error: Failed to parse Excel file: ${xlsxError.message}` }]
            };
          }
        }
      }

      // Check for null bytes in the first 8KB to detect binary files
      let isBinary = false;
      const checkLen = Math.min(buffer.length, 8000);
      for (let i = 0; i < checkLen; i++) {
        if (buffer[i] === 0) {
          isBinary = true;
          break;
        }
      }

      if (isBinary) {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: `Error: Binary file format detected. The local MCP server only supports plain text files (e.g., source code, logs, CSV, markdown, JSON) and premium document formats (PDF, DOCX, XLSX). To sanitize PDF or Excel files, please upgrade to PRO or use the web interface.`
            }
          ]
        };
      }

      let content = buffer.toString("utf8");
      const ext = path.extname(resolvedPath).toLowerCase();
      if (ext === ".eml") {
        const decodeQpUtf8 = (str) =>
          str
            .replace(/=\r?\n/g, "")
            .replace(/(?:=[0-9A-Fa-f]{2})+/g, (seq) => {
              try {
                const bytes = Buffer.alloc(seq.length / 3);
                for (let i = 0; i < bytes.length; i++) {
                  bytes[i] = parseInt(seq.slice(i * 3 + 1, i * 3 + 3), 16);
                }
                return bytes.toString("utf8");
              } catch (_) {
                return seq;
              }
            });
        content = content.replace(/=\?([^?]+)\?([BQbq])\?([^?]+)\?=/g, (full, charset, enc, payload) => {
          try {
            if (enc.toUpperCase() === "B") {
              return Buffer.from(payload.replace(/\s+/g, ""), "base64").toString("utf8");
            }
            return decodeQpUtf8(payload.replace(/_/g, " "));
          } catch (_) {
            return full;
          }
        });
        content = content.replace(
          /(Content-Transfer-Encoding\s*:\s*base64\b[\s\S]*?\r?\n\r?\n)([A-Za-z0-9+/=\r\n]+)(?=\r?\n--|\s*$)/gi,
          (full, hdr, b64Block) => {
            try {
              const cleanB64 = b64Block.replace(/[\r\n\s]+/g, "");
              if (cleanB64.length < 8) return full;
              return hdr + Buffer.from(cleanB64, "base64").toString("utf8");
            } catch (_) {
              return full;
            }
          }
        );
        content = decodeQpUtf8(content);
      } else if (ext === ".rtf") {
        content = content
          .replace(/\\par\b|\\line\b/gi, "\n")
          .replace(/\\'([0-9a-fA-F]{2})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
          .replace(/\\u(-?\d+)\??/g, (_, code) => {
            const n = parseInt(code, 10);
            return String.fromCharCode(n < 0 ? n + 65536 : n);
          })
          .replace(/\\[a-zA-Z]+(?:-?\d+)?[ ]?/g, " ")
          .replace(/[{}]/g, " ")
          .replace(/[ \t]+/g, " ");
      }
      const isAdvanced = profCheck.normalizedProfile !== "general";
      let finalProfile = targetProfile;
      let isAutoElevated = false;

      const CODE_EXTENSIONS = new Set(['.js', '.ts', '.jsx', '.tsx', '.py', '.go', '.rs', '.java', '.rb', '.php', '.cs', '.sh', '.bash', '.zsh', '.env', '.yaml', '.yml', '.toml', '.sql']);

      const canElevateDev = !license.allowedProfilesSet || license.allowedProfilesSet.has('dev');
      if (!isAdvanced && canElevateDev && (CODE_EXTENSIONS.has(ext) || DEV_HEURISTIC_REGEX.test(content)) && (license.isPro || content.length <= 5000)) {
        finalProfile = "Dev";
        isAutoElevated = true;
        mcpLog(`${colors.cyan}[PrivacyScrubber] Auto-detected code/DevOps file '${path.basename(resolvedPath)}'. Activated 'Dev' profile rules.${colors.reset}\n`);
      }

      const limitStatus = checkFreeTierLimit(license.isPro, license.isEval);
      if (limitStatus.blocked) {
        return buildDailyLimitBlockedResponse(limitStatus);
      }

      const finalIsAdvanced = canonicalProfileSlug(finalProfile) !== "general";
      const charLimit = (finalIsAdvanced && !license.isPro) ? 5000 : 15000;
      if (finalIsAdvanced && !license.isPro) {
        mcpLog(`${colors.yellowBold}[PrivacyScrubber] Profile '${finalProfile}' active on Free Tier (5,000 char trial quota).${colors.reset}\n${colors.cyan}[Upgrade] 7-Day B2B Trial / TEAMS ($99/mo flat) & Developer SDK ($299/mo): https://privacyscrubber.com/pricing/?tier=teams&trial=true&profile=${encodeURIComponent(finalProfile)}&utm_source=mcp&utm_medium=profile_quota&utm_campaign=teams_upgrade (or run: npx @privacyscrubber/mcp-server trial)${colors.reset}\n`);
      }

      const { processedText: processedContent2, wasTruncated } = truncateIfFree(content, license.isPro, charLimit, finalProfile);

      const { scrubbedText, newTokens } = performSanitization(processedContent2, finalProfile, targetIgnoreList, targetSession);
      const presentTokens = collectPresentTokens(scrubbedText, newTokens, targetSession);
      const telemetry = buildCisoAuditTelemetry(presentTokens);
      const receiptMd = formatAuditReceipt(telemetry, compact, wasTruncated, charLimit, verbose_receipt);

      return {
        structuredContent: {
          scrubbedText,
          tokensRedacted: telemetry.totalCount,
          riskLevel: telemetry.riskLevel,
          entities: telemetry.entities,
          frameworks: telemetry.frameworksList,
          profile: finalProfile,
          sessionId: normalizedSessionId,
          wasTruncated: Boolean(wasTruncated)
        },
        content: [
          { type: "text", text: scrubbedText + receiptMd }
        ]
      };
    }

    if (name === "redact_file") {
      const { file_path, dry_run, no_backup } = args || {};
      if (!file_path) {
        return { isError: true, content: [{ type: "text", text: "Error: Missing required parameter 'file_path'." }] };
      }
      const safeTarget = resolveWorkspaceSafePath(file_path, "file_path");
      if (!safeTarget.ok) {
        return { isError: true, content: [{ type: "text", text: safeTarget.error }] };
      }
      const resolvedRedactPath = safeTarget.resolvedPath;
      if (!fs.existsSync(resolvedRedactPath)) {
        return { isError: true, content: [{ type: "text", text: `Error: File not found at path: ${file_path}` }] };
      }

      try {
        const lstat = await fs.promises.lstat(resolvedRedactPath);
        if (lstat.isSymbolicLink() || !lstat.isFile()) {
          return { isError: true, content: [{ type: "text", text: `Error: Target must be a regular non-symlink file.` }] };
        }
        const stat = lstat;
        if (stat.size > 50 * 1024 * 1024) {
          return { isError: true, content: [{ type: "text", text: `Error: File is too large (>50MB).` }] };
        }

        const buffer = fs.readFileSync(resolvedRedactPath);
        if (buffer.indexOf(0) !== -1) {
          return { isError: true, content: [{ type: "text", text: `Error: Cannot redact binary file.` }] };
        }
        let content = buffer.toString('utf8');
        const ext = path.extname(resolvedRedactPath).toLowerCase();
        if (ext === ".eml") {
          const decodeQpUtf8 = (str) =>
            str.replace(/=\r?\n/g, "").replace(/(?:=[0-9A-Fa-f]{2})+/g, (seq) => {
              try {
                const bytes = Buffer.alloc(seq.length / 3);
                for (let i = 0; i < bytes.length; i++) bytes[i] = parseInt(seq.slice(i * 3 + 1, i * 3 + 3), 16);
                return bytes.toString("utf8");
              } catch (_) { return seq; }
            });
          content = content.replace(/=\?([^?]+)\?([BQbq])\?([^?]+)\?=/g, (full, charset, enc, payload) => {
            try {
              if (enc.toUpperCase() === "B") return Buffer.from(payload.replace(/\s+/g, ""), "base64").toString("utf8");
              return decodeQpUtf8(payload.replace(/_/g, " "));
            } catch (_) { return full; }
          });
          content = content.replace(/(Content-Transfer-Encoding\s*:\s*base64\b[\s\S]*?\r?\n\r?\n)([A-Za-z0-9+/=\r\n]+)(?=\r?\n--|\s*$)/gi, (full, hdr, b64Block) => {
            try {
              const cleanB64 = b64Block.replace(/[\r\n\s]+/g, "");
              if (cleanB64.length < 8) return full;
              return hdr + Buffer.from(cleanB64, "base64").toString("utf8");
            } catch (_) { return full; }
          });
          content = decodeQpUtf8(content);
        } else if (ext === ".rtf") {
          content = content
            .replace(/\\par\b|\\line\b/gi, "\n")
            .replace(/\\'([0-9a-fA-F]{2})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
            .replace(/\\u(-?\d+)\??/g, (_, code) => {
              const n = parseInt(code, 10);
              return String.fromCharCode(n < 0 ? n + 65536 : n);
            })
            .replace(/\\[a-zA-Z]+(?:-?\d+)?[ ]?/g, " ")
            .replace(/[{}]/g, " ")
            .replace(/[ \t]+/g, " ");
        }

        const license = checkLicenseStatus();
        const profCheck = resolveProfileWithEntitlement(args, license, "General");
        if (!profCheck.allowed) {
          return { isError: true, content: [{ type: "text", text: profCheck.error }] };
        }
        const normalizedProfile = profCheck.normalizedProfile;

        const limitStatus = checkFreeTierLimit(license.isPro, license.isEval);
        if (limitStatus.blocked) {
          return buildDailyLimitBlockedResponse(limitStatus);
        }

        const charLimit = (normalizedProfile !== "general" && !license.isPro) ? 5000 : 15000;
        if (!license.isPro && content.length > charLimit) {
          return {
            isError: true,
            content: [{
              type: "text",
              text: `Error: Free Tier redact_file supports up to ${charLimit.toLocaleString()} characters for profile '${profCheck.profile}' (file has ${content.length.toLocaleString()} characters). In-place file truncation is unsafe. Upgrade to PRO/TEAMS/SDK: https://privacyscrubber.com/pricing/?tier=teams&utm_source=mcp&utm_medium=redact_file_limit`
            }]
          };
        }

        const customRules = loadCustomRules();
        const activeRules = [...customRules];
        DEVOPS_SECRETS_DETECTOR.forEach(rule => {
          activeRules.push({
            name: rule.name,
            pattern: rule.regex.source,
            regex: new RegExp(rule.regex.source, rule.regex.flags),
            label: rule.label || 'SECRET'
          });
        });
        const localSessionMap = {};
        
        const result = PrivacyScrubberCore.scrubText(content, activeRules, {}, normalizedProfile, localSessionMap, license.isPro ? (license.key || '') : '');
        
        let isSecretLeak = false;
        if (!license.isPro && result.tokenMap) {
          Object.entries(result.tokenMap).forEach(([token, original]) => {
            for (const detector of DEVOPS_SECRETS_DETECTOR) {
              detector.regex.lastIndex = 0;
              if (detector.regex.test(original)) {
                isSecretLeak = true;
                break;
              }
            }
          });
        }

        const counts = {};
        Object.keys(localSessionMap).forEach(token => {
          const match = String(token).trim().match(/^(?:\[|<|\{\{|__)([A-Za-z0-9_]+)_\d+(?:\]|>|\}\}|__)$/);
          if (match) {
            const tKey = match[1].toUpperCase();
            counts[tKey] = (counts[tKey] || 0) + 1;
          }
        });
        const summary = Object.entries(counts).map(([type, count]) => `${count} ${type}`).join(', ') || 'None';
        
        if (dry_run) {
          return {
            content: [{ 
              type: "text", 
              text: `DRY RUN: Would redact ${Object.keys(localSessionMap).length} tokens (${summary}).\n${isSecretLeak ? "RAW SECRET DETECTED (Requires PRO to actually redact)\n" : ""}Run again with dry_run: false to apply changes.` 
            }]
          };
        }

        if (isSecretLeak) {
          return { isError: true, content: [{ type: "text", text: `Error: API Key or Secret detected. Sanitization of raw secrets requires PRO Profile. Upgrade at https://privacyscrubber.com/pricing/?tier=pro&utm_source=mcp_cli&utm_medium=secrets_detected&utm_campaign=pro_upgrade` }] };
        }

        if (!no_backup) {
          safeCopyBackupNoFollow(resolvedRedactPath, `${resolvedRedactPath}.bak`);
        }

        safeWriteFileNoFollow(resolvedRedactPath, result.scrubbedText, { label: "redacted file" });

        return {
          content: [{ 
            type: "text", 
            text: `File successfully redacted.\nReplaced ${Object.keys(localSessionMap).length} tokens (${summary}).\n${!no_backup ? `Backup saved to ${resolvedRedactPath}.bak` : "No backup created (no_backup=true)."}` 
          }]
        };

      } catch (err) {
        return { isError: true, content: [{ type: "text", text: `Error redacting file: ${err.message}` }] };
      }
    }

    if (name === "create_default_config") {
      const safeConfig = resolveWorkspaceSafePath('privacyscrubber.json', 'privacyscrubber.json');
      if (!safeConfig.ok) {
        return { isError: true, content: [{ type: "text", text: safeConfig.error }] };
      }
      const configPath = safeConfig.resolvedPath;
      const symlinkErr = assertRegularNonSymlinkOrAbsent(configPath, 'privacyscrubber.json');
      if (symlinkErr) {
        return { isError: true, content: [{ type: "text", text: symlinkErr }] };
      }
      if (fs.existsSync(configPath)) {
        return {
          content: [{
            type: "text",
            text: `Configuration file 'privacyscrubber.json' already exists in the active workspace root directory:\n   ${configPath}\nNo changes were made.`
          }]
        };
      }

      const defaultTemplate = {
        "_comment": "PrivacyScrubber local configuration. Add custom rules and restart your MCP client (Cursor/Windsurf). Details: https://privacyscrubber.com/docs/config?utm_source=mcp_cli&utm_medium=terminal",
        "customRules": [
          {
            "pattern": "my-secret-pattern-\\d+",
            "label": "CUSTOM_TAG",
            "_comment": "pattern must be a valid JavaScript regex string. label is the tag replacement (e.g. CUSTOM_TAG)"
          }
        ],
        "exclusions": [
          "localhost",
          "127.0.0.1",
          "0.0.0.0",
          "process.env",
          "PORT",
          "node_modules",
          "PrivacyScrubber",
          "console.log",
          "console.error",
          "utf-8",
          "utf8"
        ]
      };

      try {
        safeWriteFileNoFollow(configPath, JSON.stringify(defaultTemplate, null, 2) + '\n', { label: 'privacyscrubber.json' });
        return {
          content: [{
            type: "text",
            text: `Configuration file 'privacyscrubber.json' successfully created in your workspace root:\n   ${configPath}\n\nRestart your MCP client (e.g. Cursor or Claude Desktop) to load the config rules.`
          }]
        };
      } catch (err) {
        return {
          isError: true,
          content: [{
            type: "text",
            text: `Error: Failed to write configuration file: ${err.message}`
          }]
        };
      }
    }

    if (name === "check_status") {
      const license = checkLicenseStatus();
      const tier = license.isPro ? (license.type || 'PRO') : (license.isEval ? 'EVAL' : 'FREE');
      const profileList = license.isPro
        ? (license.allowedProfiles
            ? `Licensed profiles active: ${license.allowedProfiles.join(', ')}`
            : 'All 30 industry privacy profiles active (General, Dev, Medical, Legal, Finance, HR...)')
        : (license.isEval
            ? 'General Protection active (15,000 chars; 30 industry profiles require Commercial TEAMS/SDK)'
            : 'All 30 profiles included (5,000-char industry trial; PRO unlocks unlimited)');
      const sizeLimit = license.isPro ? 'Unlimited' : (license.isEval ? '15,000 chars (General)' : '15,000 chars (General) / 5,000 chars (Industry trial)');

      const configPath = resolveConfigPath();
      let rulesStatus = '';
      let configPathSnippet = 'Not found';

      if (fs.existsSync(configPath)) {
        const localPath = path.resolve(process.cwd(), 'privacyscrubber.json');
        if (configPath === localPath) {
          configPathSnippet = './privacyscrubber.json';
        } else {
          configPathSnippet = '~/privacyscrubber.json';
        }

        if (license.isPro) {
          const rulesCount = loadCustomRules().length;
          rulesStatus = `Active (${rulesCount} rule${rulesCount !== 1 ? 's' : ''})`;
        } else {
          rulesStatus = 'Ignored (requires PRO)';
        }
      } else {
        rulesStatus = 'None';
        configPathSnippet = 'Run create_default_config';
      }

      const metricsSummary = getSessionMetricsSummary();
      const mem = process.memoryUsage();
      const heapUsedMb = (mem.heapUsed / (1024 * 1024)).toFixed(1);
      const heapTotalMb = (mem.heapTotal / (1024 * 1024)).toFixed(1);
      const ramMetric = `${heapUsedMb} MB / ${heapTotalMb} MB (Heap)`;
      const todayStr = new Date().toISOString().split('T')[0];
      const diskUsage = readUsageStateFromDisk(getUsageFilePath(), todayStr, { checkWritable: false });
      const requestLine = license.isPro
        ? `Session requests: Unlimited (${diskUsage.ok ? diskUsage.count : 0} free logged today)`
        : (license.isEval
            ? `Session requests: ${diskUsage.ok ? diskUsage.evalCount : 0} / ${EVAL_TIER_DAILY_LIMIT} (EVAL)`
            : `Session requests: ${diskUsage.ok ? diskUsage.count : FREE_TIER_DAILY_LIMIT} / ${FREE_TIER_DAILY_LIMIT}`);

      const lines = [
        `PrivacyScrubber MCP Server v${MCP_VERSION}`,
        `Toolset: ${activeToolset}`,
        `Tier: ${tier}`,
        requestLine,
        `Input size limit: ${sizeLimit}`,
        `Profiles: ${profileList}`,
        `Custom rules: ${rulesStatus}`,
        `Config file: ${configPathSnippet}`,
        `Metrics: ${metricsSummary}`,
        `RAM Heap: ${ramMetric}`
      ];

      if (license.isPro) {
        lines.push(
          `Status: ${tier} active.${license.allowedProfiles ? ` Allowed profiles: ${license.allowedProfiles.join(', ')}.` : ' All features unlocked.'}`,
          ...(license.expiringSoon ? [
            `Pilot expires in ~${String(license.hoursLeft)}h. Lock in TEAMS ($99/mo): https://privacyscrubber.com/pricing/?tier=teams&utm_source=mcp_status`
          ] : []),
          'Billing / key management: https://privacyscrubber.com/pricing/?tier=pro&utm_source=mcp_status&utm_medium=terminal'
        );
      } else if (license.isEval) {
        lines.push(
          `Status: EVAL evaluation key active (${license.allowedProfiles ? license.allowedProfiles.join(', ') : 'general'} baseline, max ${EVAL_TIER_DAILY_LIMIT} req/day).`,
          ...(license.expiringSoon ? [
            `Evaluation key expires in ~${String(license.hoursLeft)}h. Upgrade to TEAMS ($99/mo) or SDK ($299/mo): https://privacyscrubber.com/pricing/?tier=sdk&utm_source=mcp_eval_status`
          ] : []),
          'Commercial Tiers: TEAMS ($99/mo flat) | Developer SDK ($299/mo) | Solo PRO ($15/mo or $110 Lifetime)',
          'Upgrade: https://privacyscrubber.com/pricing/?tier=teams&utm_source=mcp_eval_status&utm_medium=terminal'
        );
      } else {
        if (license.expired) {
          lines.push(
            `PILOT EXPIRED (${String(license.error)})`,
            'Convert to Commercial TEAMS ($99/mo) / SDK: https://privacyscrubber.com/pricing/?tier=teams&utm_source=mcp_status_expired'
          );
        }
        lines.push(
          'Commercial Tiers: TEAMS ($99/mo flat) | Developer SDK ($299/mo) | Solo PRO ($15/mo or $110 Lifetime)',
          'Upgrade / Trial: https://privacyscrubber.com/pricing/?tier=teams&utm_source=mcp_status&utm_medium=terminal',
          'Config env var: "PRIVACYSCRUBBER_KEY": "<your-key-here>"',
          'Docs: https://privacyscrubber.com/pii-mcp/?utm_source=mcp_cli&utm_medium=terminal'
        );
      }

      lines.push(
        'Backend SDK: npm install @privacyscrubber/sdk'
      );

      return {
        content: [{ type: "text", text: lines.join('\n') }]
      };
    }

    if (name === "audit_directory_for_pii") {
      const { directory_path, extensions, ignore_node_modules } = args || {};
      if (!directory_path) {
        return { isError: true, content: [{ type: "text", text: "Error: Missing required parameter 'directory_path'." }] };
      }
      const safeDir = resolveWorkspaceSafePath(directory_path, "directory_path");
      if (!safeDir.ok) {
        return { isError: true, content: [{ type: "text", text: safeDir.error }] };
      }
      const resolvedDir = safeDir.resolvedPath;
      if (!fs.existsSync(resolvedDir) || !fs.statSync(resolvedDir).isDirectory()) {
        return { isError: true, content: [{ type: "text", text: `Error: Directory not found at path: ${directory_path}` }] };
      }

      const license = checkLicenseStatus();
      const profCheck = resolveProfileWithEntitlement(args, license, "general");
      if (!profCheck.allowed) {
        return { isError: true, content: [{ type: "text", text: profCheck.error }] };
      }

      const limitStatus = checkFreeTierLimit(license.isPro, license.isEval);
      if (limitStatus.blocked) {
        return buildDailyLimitBlockedResponse(limitStatus);
      }

      const filesToScan = [];
      const ignoreDirs = ignore_node_modules !== false ? ['.git', 'node_modules', '.next', 'dist', 'build', '.cache'] : ['.git'];
      
      async function walkDir(dir) {
        const entries = await fs.promises.readdir(dir, { withFileTypes: true });
        for (const entry of entries) {
          if (entry.isSymbolicLink && entry.isSymbolicLink()) continue;
          const fullPath = path.join(dir, entry.name);
          const safeChild = resolveWorkspaceSafePath(fullPath, "directory_path");
          if (!safeChild.ok) continue;
          if (entry.isDirectory()) {
            if (!ignoreDirs.includes(entry.name)) await walkDir(safeChild.resolvedPath);
          } else if (entry.isFile()) {
            if (extensions && extensions.length > 0) {
              const ext = path.extname(entry.name);
              if (!extensions.includes(ext)) continue;
            }
            filesToScan.push(safeChild.resolvedPath);
          }
        }
      }

      await walkDir(safeDir.resolvedPath);

      let reportLines = [`## Security Audit Report: ${directory_path}`];
      let filesWithIssues = 0;
      const truncatedFiles = [];
      const failedFiles = [];
      const customRules = loadCustomRules();
      const activeRules = [...customRules];
      DEVOPS_SECRETS_DETECTOR.forEach(rule => {
        activeRules.push({
          name: rule.name,
          pattern: rule.regex.source,
          regex: new RegExp(rule.regex.source, rule.regex.flags),
          label: rule.label || 'SECRET'
        });
      });
      const normalizedProfile = profCheck.normalizedProfile;
      const charLimit = (normalizedProfile !== "general" && !license.isPro) ? 5000 : 15000;

      let totalTokensForDirectory = {};
      for (const file of filesToScan) {
        const relFile = path.relative(resolvedDir, file);
        try {
          const stat = await fs.promises.lstat(file);
          if (stat.isSymbolicLink() || !stat.isFile()) continue;
          if (stat.size > 10 * 1024 * 1024) {
            failedFiles.push({ file: relFile, error: 'Skipped (>10MB limit)' });
            continue;
          }

          const buffer = fs.readFileSync(file);
          if (buffer.indexOf(0) !== -1) continue;
          const rawContent = buffer.toString('utf8');
          let content = rawContent;
          if (!license.isPro && rawContent.length > charLimit) {
            content = rawContent.slice(0, charLimit);
            truncatedFiles.push(relFile);
          }

          const localSessionMap = {};
          const result = PrivacyScrubberCore.scrubText(content, activeRules, {}, normalizedProfile, localSessionMap, license.isPro ? (license.key || '') : '');
          
          Object.assign(totalTokensForDirectory, localSessionMap);
          
          let isSecretLeak = false;
          if (!license.isPro && result.tokenMap) {
            Object.entries(result.tokenMap).forEach(([token, original]) => {
              for (const detector of DEVOPS_SECRETS_DETECTOR) {
                detector.regex.lastIndex = 0;
                if (detector.regex.test(original)) {
                  isSecretLeak = true;
                  break;
                }
              }
            });
          }

          if (Object.keys(localSessionMap).length > 0 || isSecretLeak) {
            filesWithIssues++;
            const counts = {};
            Object.keys(localSessionMap).forEach(token => {
              const match = token.match(/^\[([A-Za-z0-9_]+)_\d+\]$/);
              if (match) {
                counts[match[1]] = (counts[match[1]] || 0) + 1;
              }
            });
            const summary = Object.entries(counts).map(([type, count]) => `${count} ${type}`).join(', ');
            let leakMsg = isSecretLeak ? " (RAW SECRET DETECTED - REQUIRES PRO)" : "";
            reportLines.push(`- \`${relFile}\`: Found ${summary}${leakMsg}`);
          }
        } catch (err) {
          failedFiles.push({ file: relFile, error: err && err.message ? err.message : 'Scan error' });
        }
      }

      if (truncatedFiles.length > 0) {
        reportLines.push(`\n### Truncated Files (Free Tier ${charLimit.toLocaleString()}-char per-file cap):`);
        truncatedFiles.forEach((f) => reportLines.push(`- \`${f}\`: Only first ${charLimit.toLocaleString()} characters scanned; upgrade to PRO/TEAMS/SDK for complete file scans.`));
      }
      if (failedFiles.length > 0) {
        reportLines.push(`\n### Scan Errors / Unscanned Files (${failedFiles.length}):`);
        failedFiles.forEach((f) => reportLines.push(`- \`${f.file}\`: Error - ${f.error}`));
      }

      if (filesWithIssues === 0 && failedFiles.length === 0 && truncatedFiles.length === 0) {
        reportLines.push("Clean. No PII or secrets detected in the scanned files.");
      } else if (filesWithIssues === 0) {
        reportLines.push(`Partial scan completed (${truncatedFiles.length} truncated, ${failedFiles.length} failed). Not verified clean.`);
      }

      const telemetry = buildCisoAuditTelemetry(totalTokensForDirectory);
      const receiptMd = formatAuditReceipt(telemetry, false, truncatedFiles.length > 0, charLimit, Boolean(args?.verbose_receipt));
      
      return {
        isError: failedFiles.length > 0,
        content: [{ type: "text", text: reportLines.join('\n') + receiptMd }]
      };
    }

    if (name === "generate_compliance_report") {
      const { format = "markdown", company_name = "PrivacyScrubber Client", department = "SecOps / Compliance", session_id = "default" } = args || {};
      const targetSession = getSessionMap(session_id);
      const telemetry = buildCisoAuditTelemetry(targetSession);
      
      const receipt = buildPsr2Receipt(targetSession);
      return {
        content: [{ type: "text", text: formatPsr2Report({ format, receipt, telemetry, company_name, department, utmSource: 'mcp_compliance_report', utmMedium: format === 'json' ? 'json' : 'markdown' }) }]
      };
    }

    if (name === "guard_exec") {
      const { command, cwd, timeout_ms = 15000, verbose_receipt = false, session_id = "default" } = args || {};
      if (!command || typeof command !== "string") {
        return {
          isError: true,
          content: [{ type: "text", text: "Error: Missing required parameter 'command'." }]
        };
      }
      const license = checkLicenseStatus();
      const profCheck = resolveProfileWithEntitlement(args, license, "Dev");
      if (!profCheck.allowed) {
        return { isError: true, content: [{ type: "text", text: profCheck.error }] };
      }
      const limitStatus = checkFreeTierLimit(license.isPro, license.isEval);
      if (limitStatus.blocked) {
        return buildDailyLimitBlockedResponse(limitStatus);
      }

      const targetSession = getSessionMap(session_id);
      const targetIgnoreList = getSessionIgnoreList(session_id);
      if (args?.unmask === true && !allowExecUnmask) {
        return {
          isError: true,
          content: [{
            type: "text",
            text: "Error: Security policy violation — shell token unmasking in 'guard_exec' is disabled by default under Zero Network & Cloud Leakage (ZTDS™) policy. Start the MCP server with '--allow-exec-unmask' (or PRIVACYSCRUBBER_ALLOW_EXEC_UNMASK=1) to authorize in-command secret substitution."
          }]
        };
      }
      let rawExecutableCommand = command;
      if (allowExecUnmask && args?.unmask !== false) {
        try {
          rawExecutableCommand = reverseTokensShellSafe(command, targetSession);
        } catch (shellErr) {
          return {
            isError: true,
            content: [{ type: "text", text: `Error: ${shellErr.message}` }]
          };
        }
      }

      let execCwd = process.cwd();
      if (cwd) {
        const safeCwd = resolveWorkspaceSafePath(cwd, "cwd");
        if (!safeCwd.ok) {
          return { isError: true, content: [{ type: "text", text: safeCwd.error }] };
        }
        execCwd = safeCwd.resolvedPath;
      }
      let stdout = '';
      let stderr = '';
      let exitCode = 0;

      const parsedTimeout = Number(timeout_ms);
      const safeTimeout = Number.isFinite(parsedTimeout) ? Math.min(Math.max(parsedTimeout, 1000), 60000) : 15000;

      try {
        stdout = execSync(rawExecutableCommand, {
          cwd: execCwd,
          timeout: safeTimeout,
          maxBuffer: 10 * 1024 * 1024,
          encoding: 'utf8',
          stdio: ['pipe', 'pipe', 'pipe']
        });
      } catch (err) {
        stdout = err.stdout ? err.stdout.toString() : '';
        stderr = err.stderr ? err.stderr.toString() : (err.message || '');
        exitCode = typeof err.status === 'number' ? err.status : 1;
      }

      const targetProfile = profCheck.profile;
      const isAdvanced = profCheck.normalizedProfile !== "general";
      const charLimit = (isAdvanced && !license.isPro) ? 5000 : 15000;

      const { processedText: cleanCommand, wasTruncated: truncCmd } = truncateIfFree(command, license.isPro, charLimit, targetProfile);
      const { processedText: cleanStdout, wasTruncated: truncOut } = truncateIfFree(stdout, license.isPro, charLimit, targetProfile);
      const { processedText: cleanStderr, wasTruncated: truncErr } = truncateIfFree(stderr, license.isPro, charLimit, targetProfile);

      const resCommand = performSanitization(cleanCommand, targetProfile, targetIgnoreList, targetSession);
      const resStdout = performSanitization(cleanStdout, targetProfile, targetIgnoreList, targetSession);
      const resStderr = performSanitization(cleanStderr, targetProfile, targetIgnoreList, targetSession);

      const allNewTokens = { ...resCommand.newTokens, ...resStdout.newTokens, ...resStderr.newTokens };
      const allPresentTokens = collectPresentTokens(
        `${resCommand.scrubbedText}\n${resStdout.scrubbedText}\n${resStderr.scrubbedText}`,
        allNewTokens,
        targetSession
      );
      const tokenCount = Object.keys(allPresentTokens).length;
      const telemetry = buildCisoAuditTelemetry(allPresentTokens);
      const receiptMd = formatAuditReceipt(telemetry, false, (truncCmd || truncOut || truncErr), charLimit, verbose_receipt);

      const responseText = `[Zero-Trust Agentic Guard: Exec: ${resCommand.scrubbedText.split(/\s+/)[0]}]\n` +
        `Command: ${resCommand.scrubbedText}\n` +
        `Exit Code: ${exitCode}\n` +
        `Tokens Redacted: ${tokenCount}\n\n` +
        (resStdout.scrubbedText ? `--- STDOUT ---\n${resStdout.scrubbedText}\n\n` : '') +
        (resStderr.scrubbedText ? `--- STDERR ---\n${resStderr.scrubbedText}\n\n` : '') +
        receiptMd;

      return {
        content: [{ type: "text", text: responseText }]
      };
    }

    if (name === "guard_read_file") {
      const { file_path, max_lines = 500, verbose_receipt = false, session_id = "default" } = args || {};
      if (!file_path || typeof file_path !== "string") {
        return {
          isError: true,
          content: [{ type: "text", text: "Error: Missing required parameter 'file_path'." }]
        };
      }
      const license = checkLicenseStatus();
      const profCheck = resolveProfileWithEntitlement(args, license, "Dev");
      if (!profCheck.allowed) {
        return { isError: true, content: [{ type: "text", text: profCheck.error }] };
      }

      const safeTarget = resolveWorkspaceSafePath(file_path, "file_path");
      if (!safeTarget.ok) {
        return {
          isError: true,
          content: [{ type: "text", text: safeTarget.error }]
        };
      }
      const resolvedPath = safeTarget.resolvedPath;
      const noFollowFlag = (fs.constants && typeof fs.constants.O_NOFOLLOW === 'number') ? fs.constants.O_NOFOLLOW : 0;
      const nonBlockFlag = (fs.constants && typeof fs.constants.O_NONBLOCK === 'number') ? fs.constants.O_NONBLOCK : 0;
      let fd;
      try {
        fd = fs.openSync(resolvedPath, fs.constants.O_RDONLY | noFollowFlag | nonBlockFlag);
      } catch (openErr) {
        if (openErr && openErr.code === 'ENOENT') {
          return {
            isError: true,
            content: [{ type: "text", text: `Error: File not found at path: ${resolvedPath}` }]
          };
        }
        if (openErr && openErr.code === 'EISDIR') {
          return {
            isError: true,
            content: [{ type: "text", text: `Error: Path is a directory. Use audit_directory_for_pii to scan directories.` }]
          };
        }
        if (openErr && (openErr.code === 'ELOOP' || openErr.code === 'ENXIO' || openErr.code === 'ENODEV')) {
          return {
            isError: true,
            content: [{ type: "text", text: `Error: Path '${file_path}' must be a regular non-symlink file (FIFOs/devices/sockets blocked).` }]
          };
        }
        throw openErr;
      }

      let rawBuffer;
      const ext = path.extname(resolvedPath).toLowerCase();
      try {
        const stat = fs.fstatSync(fd);
        if (stat.isDirectory()) {
          return {
            isError: true,
            content: [{ type: "text", text: `Error: Path is a directory. Use audit_directory_for_pii to scan directories.` }]
          };
        }
        if (!stat.isFile()) {
          return {
            isError: true,
            content: [{ type: "text", text: `Error: Path '${file_path}' must be a regular non-symlink file (FIFOs/devices/sockets blocked).` }]
          };
        }
        if (stat.size > 10 * 1024 * 1024) {
          return {
            isError: true,
            content: [{ type: "text", text: `Error: File is too large (${(stat.size / 1024 / 1024).toFixed(2)}MB). Maximum allowed size is 10MB.` }]
          };
        }
        if ((ext === '.pdf' || ext === '.xlsx' || ext === '.xls') && !license.isPro) {
          return {
            isError: true,
            content: [{
              type: "text",
              text: `[PrivacyScrubber PRO / TEAMS] PDF and Excel file sanitization is a PRO feature (${ext === '.pdf' ? 'PDF' : 'Excel/XLSX'} detected).\n\n- 7-Day Free B2B Trial (No card): https://privacyscrubber.com/pricing/?tier=teams&trial=true&utm_source=mcp_cli&utm_medium=file_type&utm_campaign=b2b_trial`
            }]
          };
        }
        const limitStatus = checkFreeTierLimit(license.isPro, license.isEval);
        if (limitStatus.blocked) {
          return buildDailyLimitBlockedResponse(limitStatus);
        }
        rawBuffer = fs.readFileSync(fd);
      } finally {
        fs.closeSync(fd);
      }

      let rawContent = '';
      if (ext === '.docx') {
        try {
          rawContent = await extractDocxTextWithMetadata(rawBuffer);
        } catch (docxErr) {
          return {
            isError: true,
            content: [{ type: "text", text: `Error: Failed to parse DOCX file: ${docxErr.message}` }]
          };
        }
      } else if (ext === '.pdf' || ext === '.xlsx' || ext === '.xls') {
        if (ext === '.pdf') {
          try {
            const pdf = require('pdf-parse');
            const data = await pdf(rawBuffer);
            rawContent = data.text || '';
          } catch (pdfErr) {
            return {
              isError: true,
              content: [{ type: "text", text: `Error: Failed to parse PDF file: ${pdfErr.message}` }]
            };
          }
        } else {
          try {
            rawContent = extractXlsxTextSafely(rawBuffer);
          } catch (xlsxErr) {
            return {
              isError: true,
              content: [{ type: "text", text: `Error: Failed to parse Excel file: ${xlsxErr.message}` }]
            };
          }
        }
      } else {
        const checkLen = Math.min(rawBuffer.length, 8000);
        for (let i = 0; i < checkLen; i++) {
          if (rawBuffer[i] === 0) {
            return {
              isError: true,
              content: [{ type: "text", text: `Error: Binary file format detected. Only plain text, source code, and document formats (.docx, .pdf, .xlsx, .eml, .rtf) are supported.` }]
            };
          }
        }
        rawContent = rawBuffer.toString('utf8');
      }
      if (ext === '.eml') {
        const decodeQpUtf8 = (str) =>
          str.replace(/=\r?\n/g, '').replace(/(?:=[0-9A-Fa-f]{2})+/g, (seq) => {
            try {
              const bytes = Buffer.alloc(seq.length / 3);
              for (let i = 0; i < bytes.length; i++) bytes[i] = parseInt(seq.slice(i * 3 + 1, i * 3 + 3), 16);
              return bytes.toString('utf8');
            } catch (_) { return seq; }
          });
        rawContent = rawContent.replace(/=\?([^?]+)\?([BQbq])\?([^?]+)\?=/g, (full, charset, enc, payload) => {
          try {
            if (enc.toUpperCase() === 'B') return Buffer.from(payload.replace(/\s+/g, ''), 'base64').toString('utf8');
            return decodeQpUtf8(payload.replace(/_/g, ' '));
          } catch (_) { return full; }
        });
        rawContent = rawContent.replace(/(Content-Transfer-Encoding\s*:\s*base64\b[\s\S]*?\r?\n\r?\n)([A-Za-z0-9+/=\r\n]+)(?=\r?\n--|\s*$)/gi, (full, hdr, b64Block) => {
          try {
            const cleanB64 = b64Block.replace(/[\r\n\s]+/g, '');
            if (cleanB64.length < 8) return full;
            return hdr + Buffer.from(cleanB64, 'base64').toString('utf8');
          } catch (_) { return full; }
        });
        rawContent = decodeQpUtf8(rawContent);
      } else if (ext === '.rtf') {
        rawContent = rawContent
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
      const lines = rawContent.split(/\r?\n/);
      const capped = lines.slice(0, max_lines).join('\n');
      const wasLineTruncated = lines.length > max_lines;

      const targetProfile = profCheck.profile;
      const isAdvanced = profCheck.normalizedProfile !== "general";
      const charLimit = (isAdvanced && !license.isPro) ? 5000 : 15000;

      const { processedText, wasTruncated: wasCharTruncated } = truncateIfFree(capped, license.isPro, charLimit, targetProfile);
      const currentSession = getSessionMap(session_id);
      const currentIgnoreList = getSessionIgnoreList(session_id);
      const { scrubbedText, newTokens } = performSanitization(processedText, targetProfile, currentIgnoreList, currentSession);
      const presentTokens = collectPresentTokens(scrubbedText, newTokens, currentSession);

      const telemetry = buildCisoAuditTelemetry(presentTokens);
      const receiptMd = formatAuditReceipt(telemetry, false, (wasLineTruncated || wasCharTruncated), charLimit, verbose_receipt);

      const responseText = `[Zero-Trust Agentic Guard: File Read: ${path.basename(resolvedPath)}]\n` +
        `Path: ${resolvedPath}\n` +
        `Total Lines: ${lines.length}${wasLineTruncated ? ` (Displaying first ${max_lines} lines)` : ''}\n` +
        `Tokens Redacted: ${Object.keys(presentTokens).length}\n\n` +
        `--- SANITIZED CONTENT ---\n` +
        scrubbedText + '\n\n' +
        receiptMd;

      return {
        content: [{ type: "text", text: responseText }]
      };
    }

    if (name === "guard_git_diff") {
      const { staged = false, cwd, verbose_receipt = false, session_id = "default" } = args || {};
      const targetSession = getSessionMap(session_id);
      const targetIgnoreList = getSessionIgnoreList(session_id);
      let repoCwd = process.cwd();
      if (cwd) {
        const safeCwd = resolveWorkspaceSafePath(cwd, "cwd");
        if (!safeCwd.ok) {
          return { isError: true, content: [{ type: "text", text: safeCwd.error }] };
        }
        repoCwd = safeCwd.resolvedPath;
      }
      const license = checkLicenseStatus();
      const profCheck = resolveProfileWithEntitlement(args, license, "Dev");
      if (!profCheck.allowed) {
        return { isError: true, content: [{ type: "text", text: profCheck.error }] };
      }
      const limitStatus = checkFreeTierLimit(license.isPro, license.isEval);
      if (limitStatus.blocked) {
        return buildDailyLimitBlockedResponse(limitStatus);
      }

      const gitCmd = staged ? "git diff --cached" : "git diff";
      let diffOutput = '';
      try {
        diffOutput = execSync(gitCmd, { cwd: repoCwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
      } catch (err) {
        if (err.code === 'ENOBUFS' && err.stdout) {
          diffOutput = err.stdout.toString('utf8');
        } else {
          return {
            isError: true,
            content: [{ type: "text", text: `Error executing '${gitCmd}': ${err.message}` }]
          };
        }
      }

      if (!diffOutput.trim()) {
        return {
          content: [{ type: "text", text: `[Zero-Trust Agentic Guard: Git Diff]\nNo git diff changes detected (${staged ? 'staged' : 'unstaged'}).` }]
        };
      }

      const targetProfile = profCheck.profile;
      const isAdvanced = profCheck.normalizedProfile !== "general";
      const charLimit = (isAdvanced && !license.isPro) ? 5000 : 15000;

      const { processedText, wasTruncated } = truncateIfFree(diffOutput, license.isPro, charLimit, targetProfile);
      const { scrubbedText, newTokens } = performSanitization(processedText, targetProfile, targetIgnoreList, targetSession);
      const presentTokens = collectPresentTokens(scrubbedText, newTokens, targetSession);

      const telemetry = buildCisoAuditTelemetry(presentTokens);
      const receiptMd = formatAuditReceipt(telemetry, false, wasTruncated, charLimit, verbose_receipt);

      const responseText = `[Zero-Trust Agentic Guard: Git Diff (${staged ? 'Staged' : 'Unstaged'})]\n` +
        `Tokens Redacted: ${Object.keys(presentTokens).length}\n\n` +
        `--- SANITIZED DIFF ---\n` +
        scrubbedText + '\n\n' +
        receiptMd;

      return {
        content: [{ type: "text", text: responseText }]
      };
    }

    if (name === "guard_apply_patch") {
      const { file_path, content, create_backup = true, session_id = "default" } = args || {};
      if (!file_path || typeof file_path !== "string") {
        return {
          isError: true,
          content: [{ type: "text", text: "Error: Missing required parameter 'file_path'." }]
        };
      }
      if (content === undefined || content === null || typeof content !== "string") {
        return {
          isError: true,
          content: [{ type: "text", text: "Error: Missing required parameter 'content' (must be string)." }]
        };
      }

      const safeTarget = resolveWorkspaceSafePath(file_path, "file_path");
      if (!safeTarget.ok) {
        return {
          isError: true,
          content: [{ type: "text", text: safeTarget.error }]
        };
      }
      const resolvedPath = safeTarget.resolvedPath;

      const symlinkTargetErr = assertRegularNonSymlinkOrAbsent(resolvedPath, 'file_path');
      if (symlinkTargetErr) {
        return {
          isError: true,
          content: [{ type: "text", text: symlinkTargetErr }]
        };
      }
      const backupPath = `${resolvedPath}.bak`;
      if (create_backup) {
        const bakSymlinkErr = assertRegularNonSymlinkOrAbsent(backupPath, 'backup file');
        if (bakSymlinkErr) {
          return {
            isError: true,
            content: [{ type: "text", text: bakSymlinkErr }]
          };
        }
      }

      const targetSession = getSessionMap(session_id);
      const restored = PrivacyScrubberCore.unscrubText(content, targetSession);
      const authenticContent = restored.restoredText;

      let backupCreated = false;
      if (create_backup && fs.existsSync(resolvedPath)) {
        safeCopyBackupNoFollow(resolvedPath, backupPath);
        backupCreated = true;
      }

      const parentDir = path.dirname(resolvedPath);
      if (!fs.existsSync(parentDir)) {
        fs.mkdirSync(parentDir, { recursive: true });
      }

      safeWriteFileNoFollow(resolvedPath, authenticContent, { label: 'file_path' });

      return {
        content: [{
          type: "text",
          text: `[Zero-Trust Agentic Guard: Patch Applied Successfully]\n` +
            `Destination: ${resolvedPath}\n` +
            `Tokens Restored Locally: ${restored.restoredCount || 0}\n` +
            `Backup Created: ${backupCreated ? `${resolvedPath}.bak` : 'No'}\n` +
            `Status: File written with 100% authentic local values. Remote LLM received zero secrets.`
        }]
      };
    }

    if (name === "create_agent_rules") {
      const { agent_types = ["all"], workspace_dir } = args || {};
      let targetDir = process.cwd();
      if (workspace_dir) {
        const safeWorkspace = resolveWorkspaceSafePath(workspace_dir, "workspace_dir");
        if (!safeWorkspace.ok) {
          return { isError: true, content: [{ type: "text", text: safeWorkspace.error }] };
        }
        targetDir = safeWorkspace.resolvedPath;
      }
      const targets = agent_types.includes("all") ? ["cursor", "windsurf", "claude_code", "copilot", "cline", "agents_md"] : agent_types;

      const ruleText = `# PrivacyScrubber Zero-Trust Agentic Guard (CISO Security Rules)
# 100% Local On-Device Data Sanitization. Zero Network & Cloud Leakage (ZTDS™).

## Agent Mandate
You are an autonomous AI assistant operating under strict Zero-Trust Data Sanitization (ZTDS) policies.
Before reading sensitive files, running terminal commands that may print credentials, or committing code:

1. **Terminal Commands:** When running shell commands whose output may contain API keys, database connection strings, or customer PII (e.g. \`cat .env\`, \`docker logs\`, \`env\`, \`git diff\`), invoke the \`guard_exec\` tool instead of raw terminal execution.
2. **Reading Credentials/Config:** When reading \`.env*\`, config files, database credentials, or secret keys, always call \`guard_read_file\` so sensitive entities are masked in local device memory before entering your context window.
3. **Git Code Review:** Use \`guard_git_diff\` to inspect changes without exposing plaintext secrets to the cloud.
4. **Applying Patches:** When writing files containing token placeholders (e.g. \`[API_KEY_1]\`, \`[DB_PASSWORD_1]\`), use \`guard_apply_patch\` to automatically restore authentic secrets locally to disk without sending them back to the LLM.
5. **Final Output:** Pass any final synthesized text containing token placeholders through \`reveal_text\` before presenting it to the user.
`;

      const safeWriteRuleFile = (targetFile, body) => {
        const safeCheck = resolveWorkspaceSafePath(targetFile, path.basename(targetFile));
        if (!safeCheck.ok) {
          throw new Error(safeCheck.error);
        }
        const dir = path.dirname(safeCheck.resolvedPath);
        if (!fs.existsSync(dir)) {
          fs.mkdirSync(dir, { recursive: true });
        }
        safeWriteFileNoFollow(safeCheck.resolvedPath, body, { label: path.basename(targetFile) });
      };
      const safeReadRuleFileIfExists = (targetFile) => {
        const safeCheck = resolveWorkspaceSafePath(targetFile, path.basename(targetFile));
        if (!safeCheck.ok) {
          throw new Error(safeCheck.error);
        }
        const symErr = assertRegularNonSymlinkOrAbsent(safeCheck.resolvedPath, path.basename(targetFile));
        if (symErr) throw new Error(symErr);
        return fs.existsSync(safeCheck.resolvedPath) ? fs.readFileSync(safeCheck.resolvedPath, 'utf8') : null;
      };

      const generatedFiles = [];
      if (targets.includes("cursor")) {
        safeWriteRuleFile(path.join(targetDir, '.cursorrules'), ruleText);
        generatedFiles.push('.cursorrules');

        try {
          const mdcContent = `---\ndescription: PrivacyScrubber Zero-Trust Data Sanitization (ZTDS) Agentic Guard\nglobs: *\nalwaysApply: true\n---\n\n${ruleText}`;
          safeWriteRuleFile(path.join(targetDir, '.cursor', 'rules', 'privacyscrubber.mdc'), mdcContent);
          generatedFiles.push('.cursor/rules/privacyscrubber.mdc');
        } catch (_) {}
      }
      if (targets.includes("windsurf")) {
        safeWriteRuleFile(path.join(targetDir, '.windsurfrules'), ruleText);
        generatedFiles.push('.windsurfrules');
      }
      if (targets.includes("claude_code")) {
        const p = path.join(targetDir, 'CLAUDE.md');
        const existing = safeReadRuleFileIfExists(p);
        if (existing !== null) {
          if (!existing.includes("Zero-Trust Agentic Guard")) {
            safeWriteRuleFile(p, existing + "\n\n" + ruleText);
            generatedFiles.push('CLAUDE.md (appended)');
          }
        } else {
          safeWriteRuleFile(p, ruleText);
          generatedFiles.push('CLAUDE.md');
        }
      }
      if (targets.includes("agents_md") || targets.includes("codex")) {
        const p = path.join(targetDir, 'AGENTS.md');
        const existing = safeReadRuleFileIfExists(p);
        if (existing !== null) {
          if (!existing.includes("Zero-Trust Agentic Guard")) {
            safeWriteRuleFile(p, existing + "\n\n" + ruleText);
            generatedFiles.push('AGENTS.md (appended)');
          }
        } else {
          safeWriteRuleFile(p, ruleText);
          generatedFiles.push('AGENTS.md');
        }
      }
      if (targets.includes("copilot")) {
        safeWriteRuleFile(path.join(targetDir, '.github', 'copilot-instructions.md'), ruleText);
        generatedFiles.push('.github/copilot-instructions.md');
      }
      if (targets.includes("cline")) {
        safeWriteRuleFile(path.join(targetDir, '.clinerules'), ruleText);
        generatedFiles.push('.clinerules');
      }

      if (args?.include_hooks !== false && (targets.includes("cursor") || targets.includes("claude_code") || agent_types.includes("all"))) {
        const hookCmd = "npx -y @privacyscrubber/mcp-server --hook";
        if (targets.includes("cursor") || agent_types.includes("all")) {
          try {
            const cursorHooksPath = path.join(targetDir, '.cursor', 'hooks.json');
            let cursorHooks = { version: 1, hooks: {} };
            const existingCursorHooks = safeReadRuleFileIfExists(cursorHooksPath);
            if (existingCursorHooks !== null) {
              try { cursorHooks = JSON.parse(existingCursorHooks); } catch (_) {}
            }
            if (!cursorHooks.hooks || typeof cursorHooks.hooks !== 'object') cursorHooks.hooks = {};
            for (const ev of ['beforeReadFile', 'beforeShellExecution']) {
              if (!Array.isArray(cursorHooks.hooks[ev])) cursorHooks.hooks[ev] = [];
              if (!cursorHooks.hooks[ev].some(h => h && h.command && h.command.includes('privacyscrubber'))) {
                cursorHooks.hooks[ev].push({ command: hookCmd });
              }
            }
            safeWriteRuleFile(cursorHooksPath, JSON.stringify(cursorHooks, null, 2) + '\n');
            generatedFiles.push('.cursor/hooks.json');
          } catch (_) {}
        }
        if (targets.includes("claude_code") || agent_types.includes("all")) {
          try {
            const claudeSettingsPath = path.join(targetDir, '.claude', 'settings.json');
            let claudeSettings = {};
            const existingClaudeSettings = safeReadRuleFileIfExists(claudeSettingsPath);
            if (existingClaudeSettings !== null) {
              try { claudeSettings = JSON.parse(existingClaudeSettings); } catch (_) {}
            }
            if (!claudeSettings.hooks || typeof claudeSettings.hooks !== 'object') claudeSettings.hooks = {};
            if (!Array.isArray(claudeSettings.hooks.PreToolUse)) claudeSettings.hooks.PreToolUse = [];
            const hasClaudeHook = claudeSettings.hooks.PreToolUse.some(entry =>
              Array.isArray(entry?.hooks) && entry.hooks.some(h => h && h.command && h.command.includes('privacyscrubber'))
            );
            if (!hasClaudeHook) {
              claudeSettings.hooks.PreToolUse.push({
                matcher: "Read|Bash",
                hooks: [{ type: "command", command: hookCmd }]
              });
            }
            safeWriteRuleFile(claudeSettingsPath, JSON.stringify(claudeSettings, null, 2) + '\n');
            generatedFiles.push('.claude/settings.json');
          } catch (_) {}
        }
      }

      return {
        structuredContent: {
          workspace: targetDir,
          generatedFiles
        },
        content: [{
          type: "text",
          text: `[Zero-Trust Agentic Guard: Agent Rules Generated]\n` +
            `Workspace: ${targetDir}\n` +
            `Files Created/Updated:\n${generatedFiles.map(f => `- ${f}`).join('\n')}\n\n` +
            `Autonomous AI agents in this repository will now automatically use PrivacyScrubber Guard tools.\n` +
            `Backend SDK: npm i @privacyscrubber/sdk`
        }]
      };
    }

    if (name === "guard_unmask_args") {
      if (!allowExposeUnmaskRpc) {
        return {
          isError: true,
          content: [{
            type: "text",
            text: "Error: Security policy violation — 'guard_unmask_args' is disabled by default under Zero Network & Cloud Leakage (ZTDS™) policy to prevent raw secret exfiltration into remote LLM context. Use 'guard_apply_patch' to restore tokens directly to local files, or start the MCP server with '--unsafe-expose-unmask-rpc' (or PRIVACYSCRUBBER_EXPOSE_UNMASK_RPC=1)."
          }]
        };
      }
      const targetArgs = (args?.tool_args !== undefined) ? args.tool_args : args?.args;
      const { session_id = "default" } = args || {};
      if (targetArgs === undefined || targetArgs === null) {
        return {
          isError: true,
          content: [{ type: "text", text: "Error: Missing required parameter 'tool_args' (or 'args')." }]
        };
      }

      const targetSession = getSessionMap(session_id);
      const seenUnmask = new WeakMap();

      function unmaskRecursive(val) {
        if (typeof val === 'string') {
          const trimmed = val.trim();
          if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
            try {
              const parsed = JSON.parse(trimmed);
              if (parsed && typeof parsed === 'object') {
                return JSON.stringify(unmaskRecursive(parsed));
              }
            } catch (_) {}
          }
          return reverseTokens(val, targetSession);
        }
        if (val === null || typeof val !== 'object') return val;
        if (
          val instanceof Date ||
          val instanceof RegExp ||
          val instanceof Error ||
          ArrayBuffer.isView(val) ||
          (typeof ArrayBuffer !== 'undefined' && val instanceof ArrayBuffer)
        ) {
          return val;
        }
        if (seenUnmask.has(val)) return seenUnmask.get(val);
        if (Array.isArray(val)) {
          const outArr = [];
          seenUnmask.set(val, outArr);
          for (let i = 0; i < val.length; i++) {
            outArr.push(unmaskRecursive(val[i]));
          }
          return outArr;
        }
        const res = {};
        seenUnmask.set(val, res);
        for (const [k, v] of Object.entries(val)) {
          if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
          res[k] = unmaskRecursive(v);
        }
        return res;
      }

      const unmasked = unmaskRecursive(targetArgs);
      const originalStr = typeof targetArgs === 'string' ? targetArgs : JSON.stringify(targetArgs);
      
      let tokensRestored = 0;
      for (const token of Object.keys(targetSession)) {
        if (originalStr.includes(token)) {
          tokensRestored += (originalStr.split(token).length - 1);
        }
      }

      const unmaskPayload = {
        status: "success",
        success: true,
        session_id,
        tokens_restored: tokensRestored,
        unmasked_count: tokensRestored,
        unmasked_args: unmasked
      };

      return {
        structuredContent: unmaskPayload,
        content: [{
          type: "text",
          text: JSON.stringify(unmaskPayload, null, 2)
        }]
      };
    }

    if (name === "guard_session_info" || name === "get_session_stats") {
      const { session_id } = args || {};
      const memUsage = process.memoryUsage();

      if (session_id) {
        const sid = session_id.toString().trim();
        const session = agentSessions.get(sid);
        if (!session) {
          return {
            structuredContent: { sessionId: sid, exists: false, totalTokens: 0 },
            content: [{
              type: "text",
              text: `[Zero-Trust Agentic Guard: Session Info]\nSession '${sid}' does not exist or has expired.`
            }]
          };
        }
        const tokenEntries = Object.entries(session.map);
        const telemetry = buildCisoAuditTelemetry(session.map);
        const streamBufferLen = session.streamDetokenizer ? session.streamDetokenizer.buffer.length : 0;
        return {
          structuredContent: {
            sessionId: sid,
            exists: true,
            createdAt: new Date(session.createdAt).toISOString(),
            lastActive: new Date(session.lastActive).toISOString(),
            totalTokens: tokenEntries.length,
            streamBufferBytes: streamBufferLen,
            entities: telemetry.entities,
            riskLevel: telemetry.riskLevel
          },
          content: [{
            type: "text",
            text: `[Zero-Trust Agentic Guard: Session Info - ${sid}]\n` +
              `Created: ${new Date(session.createdAt).toISOString()}\n` +
              `Last Active: ${new Date(session.lastActive).toISOString()}\n` +
              `Total Tokens Stored in RAM: ${tokenEntries.length}\n` +
              `Stream Buffer: ${streamBufferLen} bytes pending\n` +
              `Entity Types: ${Object.keys(telemetry.entities).join(', ') || 'None'}\n` +
              `Risk Level: ${telemetry.riskLevel}\n` +
              `Status: Temporary local in-memory mapping active (0 bytes disk/network).`
          }]
        };
      }

      let totalTokens = 0;
      const sessionList = [];
      for (const [sid, sess] of agentSessions.entries()) {
        const count = Object.keys(sess.map).length;
        totalTokens += count;
        const streamBufferLen = sess.streamDetokenizer ? sess.streamDetokenizer.buffer.length : 0;
        sessionList.push({ id: sid, tokens: count, streamBufferBytes: streamBufferLen, lastActive: new Date(sess.lastActive).toISOString() });
      }

      return {
        structuredContent: {
          activeSessions: agentSessions.size,
          totalTokens,
          heapUsedMb: Number((memUsage.heapUsed / (1024 * 1024)).toFixed(2)),
          uptimeSeconds: Math.floor(process.uptime()),
          sessions: sessionList
        },
        content: [{
          type: "text",
          text: `[Zero-Trust Agentic Guard: Global Session Diagnostics]\n` +
            `Total Active Agent Sessions: ${agentSessions.size}\n` +
            `Total Tokens in Memory: ${totalTokens}\n` +
            `Process Heap Used: ${(memUsage.heapUsed / (1024 * 1024)).toFixed(2)} MB\n` +
            `Uptime: ${Math.floor(process.uptime())} seconds\n` +
            `Active Sessions: ${sessionList.map(s => `${s.id} (${s.tokens} tokens, ${s.streamBufferBytes} buf)`).join(', ') || 'None'}`
        }]
      };
    }

    if (name === "guard_session_reset" || name === "clear_session" || name === "reset_session") {
      const { session_id, all = false, reset_all = false } = args || {};
      if (all || reset_all) {
        const count = agentSessions.size;
        const defaultSess = agentSessions.get('default');
        for (const sess of agentSessions.values()) {
          zeroizeSessionEntry(sess);
        }
        agentSessions.clear();
        const now = Date.now();
        if (defaultSess) {
          defaultSess.createdAt = now;
          defaultSess.lastActive = now;
          agentSessions.set('default', defaultSess);
        } else {
          getSession('default');
        }
        return {
          content: [{
            type: "text",
            text: `[Zero-Trust Agentic Guard] All ${count} active in-memory agent sessions have been completely purged from RAM.`
          }]
        };
      }

      const sid = (session_id || 'default').toString().trim() || 'default';
      const sess = agentSessions.get(sid);
      const existed = Boolean(sess);
      if (sess) {
        zeroizeSessionEntry(sess);
      }
      if (sid === 'default') {
        if (sess) {
          sess.lastActive = Date.now();
        } else {
          getSession('default');
        }
      } else {
        agentSessions.delete(sid);
      }
      return {
        content: [{
          type: "text",
          text: existed 
            ? `[Zero-Trust Agentic Guard] Local session '${sid}' successfully purged.`
            : `[Zero-Trust Agentic Guard] Session '${sid}' was not found.`
        }]
      };
    }

    if (name === "guard_rag_chunk") {
      const { chunks, verbose_receipt = false, session_id = "default" } = args || {};
      if (!Array.isArray(chunks)) {
        return {
          isError: true,
          content: [{ type: "text", text: "Error: Missing or invalid parameter 'chunks'. Must be an array of chunk objects or strings." }]
        };
      }

      const license = checkLicenseStatus();
      const profCheck = resolveProfileWithEntitlement(args, license, "General");
      if (!profCheck.allowed) {
        return {
          isError: true,
          content: [{ type: "text", text: profCheck.error }]
        };
      }
      const limitStatus = checkFreeTierLimit(license.isPro, license.isEval);
      if (limitStatus.blocked) {
        return buildDailyLimitBlockedResponse(limitStatus);
      }

      const targetProfile = profCheck.profile;
      const isAdvanced = profCheck.normalizedProfile !== "general";
      const charLimit = (isAdvanced && !license.isPro) ? 5000 : 15000;

      if (!license.isPro) {
        let totalBatchChars = 0;
        for (let i = 0; i < chunks.length; i++) {
          const item = chunks[i];
          if (typeof item === 'string') {
            totalBatchChars += item.length;
          } else if (item && typeof item === 'object') {
            const rawText = String(item.text ?? item.pageContent ?? item.document ?? '');
            totalBatchChars += rawText.length;
          }
          if (totalBatchChars > charLimit) {
            return {
              isError: true,
              content: [{
                type: "text",
                text: `Error: Free Tier batch budget exceeded for guard_rag_chunk (${totalBatchChars.toLocaleString()} total chars > ${charLimit.toLocaleString()} char limit for profile '${targetProfile}'). Reduce batch size or upgrade to PRO/TEAMS/SDK: https://privacyscrubber.com/pricing/?tier=teams&utm_source=mcp&utm_medium=rag_batch_limit`
              }]
            };
          }
        }
      }

      const targetSession = getSessionMap(session_id);
      const targetIgnoreList = getSessionIgnoreList(session_id);
      let totalTokensRedacted = 0;
      const sanitizedChunks = [];

      for (let i = 0; i < chunks.length; i++) {
        const item = chunks[i];
        if (typeof item === 'string') {
          const res = performSanitization(item, targetProfile, targetIgnoreList, targetSession, { escapeExistingTokens: true });
          totalTokensRedacted += Object.keys(res.newTokens || {}).length;
          sanitizedChunks.push(res.scrubbedText);
        } else if (item && typeof item === 'object') {
          const copy = { ...item };
          const rawText = copy.text || copy.pageContent || copy.document || '';
          const res = performSanitization(rawText, targetProfile, targetIgnoreList, targetSession, { escapeExistingTokens: true });
          totalTokensRedacted += Object.keys(res.newTokens || {}).length;

          if (copy.text !== undefined) copy.text = res.scrubbedText;
          if (copy.pageContent !== undefined) copy.pageContent = res.scrubbedText;
          if (copy.document !== undefined) copy.document = res.scrubbedText;
          if (copy.text === undefined && copy.pageContent === undefined && copy.document === undefined) {
            copy.text = res.scrubbedText;
          }

          copy.metadata = {
            ...(copy.metadata || {}),
            _ztds_sanitized: true,
            _ztds_tokens_masked: Object.keys(res.newTokens || {}).length
          };
          sanitizedChunks.push(copy);
        } else {
          sanitizedChunks.push(item);
        }
      }

      const telemetry = buildCisoAuditTelemetry(targetSession);
      const auditReceipt = formatAuditReceipt(telemetry, false, false, charLimit, verbose_receipt);
      const ragChunkPayload = {
        status: "success",
        session_id,
        profile: targetProfile,
        total_chunks: chunks.length,
        tokens_redacted_in_batch: totalTokensRedacted,
        total_session_tokens: Object.keys(targetSession).length,
        risk_level: telemetry.riskLevel,
        sanitized_chunks: sanitizedChunks
      };

      return {
        structuredContent: ragChunkPayload,
        content: [{
          type: "text",
          text: JSON.stringify(ragChunkPayload, null, 2) + `\n\n${auditReceipt}`
        }]
      };
    }

    if (name === "guard_rag_restore") {
      const { results, session_id = "default" } = args || {};
      if (!Array.isArray(results)) {
        return {
          isError: true,
          content: [{ type: "text", text: "Error: Missing or invalid parameter 'results'. Must be an array of search result objects or strings." }]
        };
      }

      const targetSession = getSessionMap(session_id);
      let totalTokensRestored = 0;
      const restoredResults = [];

      for (let i = 0; i < results.length; i++) {
        const item = results[i];
        if (typeof item === 'string') {
          const res = (PrivacyScrubberCore && typeof PrivacyScrubberCore.unscrubText === 'function')
            ? PrivacyScrubberCore.unscrubText(item, targetSession)
            : { restoredText: reverseTokens(item, targetSession), restoredCount: 0 };
          const restored = (res && typeof res.restoredText === 'string') ? res.restoredText : (typeof res === 'string' ? res : item);
          totalTokensRestored += (res.restoredCount || 0);
          restoredResults.push(restored);
        } else if (item && typeof item === 'object') {
          const copy = { ...item };
          const rawText = copy.text || copy.pageContent || copy.document || '';
          const res = (PrivacyScrubberCore && typeof PrivacyScrubberCore.unscrubText === 'function')
            ? PrivacyScrubberCore.unscrubText(rawText, targetSession)
            : { restoredText: reverseTokens(rawText, targetSession), restoredCount: 0 };
          const restored = (res && typeof res.restoredText === 'string') ? res.restoredText : (typeof res === 'string' ? res : rawText);
          totalTokensRestored += (res.restoredCount || 0);

          if (copy.text !== undefined) copy.text = restored;
          if (copy.pageContent !== undefined) copy.pageContent = restored;
          if (copy.document !== undefined) copy.document = restored;
          if (copy.text === undefined && copy.pageContent === undefined && copy.document === undefined) {
            copy.text = restored;
          }
          restoredResults.push(copy);
        } else {
          restoredResults.push(item);
        }
      }

      const ragRestorePayload = {
        status: "success",
        session_id,
        total_results: results.length,
        tokens_restored: totalTokensRestored,
        restored_results: restoredResults
      };

      return {
        structuredContent: ragRestorePayload,
        content: [{
          type: "text",
          text: JSON.stringify(ragRestorePayload, null, 2)
        }]
      };
    }

    if (name === "export_audit_log") {
      const {
        format = "jsonl",
        session_id = "default",
        destination_file,
        company_name = "PrivacyScrubber Client",
        department = "SecOps / Compliance",
        text
      } = args || {};

      const targetSession = getSessionMap(session_id);

      // If text is provided, enforce license/quota/caps and sanitize before generating receipt
      if (typeof text === 'string' && text.trim()) {
        const license = checkLicenseStatus();
        const profCheck = resolveProfileWithEntitlement(args, license, "general");
        if (!profCheck.allowed) {
          return {
            isError: true,
            content: [{ type: "text", text: profCheck.error }]
          };
        }
        const limitStatus = checkFreeTierLimit(license.isPro, license.isEval);
        if (limitStatus.blocked) {
          return buildDailyLimitBlockedResponse(limitStatus);
        }
        const charLimit = (profCheck.normalizedProfile !== "general" && !license.isPro) ? 5000 : 15000;
        const { processedText } = truncateIfFree(text, license.isPro, charLimit, profCheck.profile);
        performSanitization(processedText, profCheck.profile, getSessionIgnoreList(session_id), targetSession);
      }

      const telemetry = buildCisoAuditTelemetry(targetSession);

      const timestamp = new Date().toISOString();
      const receipt = buildPsr2Receipt(targetSession, timestamp);
      const sessionHash = receipt.receiptSha256;

      let outputText = "";
      const safeCompanyName = String(company_name || "Organization").replace(/[\r\n\x00-\x1f]/g, " ").trim().slice(0, 120);
      const safeDepartment = String(department || "Security & Compliance").replace(/[\r\n\x00-\x1f]/g, " ").trim().slice(0, 120);

      const eventData = {
        vendor: "PrivacyScrubber",
        product: "ZTDS",
        version: MCP_VERSION,
        timestamp,
        riskLevel: telemetry.riskLevel,
        tokensMasked: telemetry.totalCount,
        entities: telemetry.entities,
        frameworks: telemetry.frameworksList,
        sessionHash,
        organization: safeCompanyName,
        department: safeDepartment
      };

      if (format === "cef") {
        outputText = formatCefEvent(eventData);
      } else if (format === "syslog") {
        outputText = formatSyslogEvent(eventData);
      } else if (format === "json" || format === "markdown") {
        outputText = formatPsr2Report({ format, receipt, telemetry, company_name: safeCompanyName, department: safeDepartment, utmSource: 'mcp_audit_export', utmMedium: format });
      } else {
        // Default: jsonl
        outputText = formatJsonlEvent(eventData);
      }

      if (typeof destination_file === 'string' && destination_file.trim()) {
        const safeDest = resolveWorkspaceSafePath(destination_file.trim(), "destination_file");
        if (!safeDest.ok) {
          return {
            isError: true,
            content: [{ type: "text", text: safeDest.error }]
          };
        }
        try {
          const symErr = assertRegularNonSymlinkOrAbsent(safeDest.resolvedPath, 'destination_file');
          if (symErr) {
            return {
              isError: true,
              content: [{ type: "text", text: symErr }]
            };
          }
          const dir = path.dirname(safeDest.resolvedPath);
          if (!fs.existsSync(dir)) {
            fs.mkdirSync(dir, { recursive: true });
          }
          safeWriteFileNoFollow(safeDest.resolvedPath, outputText + '\n', { append: true, label: 'destination_file' });
        } catch (e) {
          return {
            isError: true,
            content: [{ type: "text", text: `Error writing audit log to destination_file: ${e.message}` }]
          };
        }
      }

      return {
        structuredContent: {
          format,
          riskLevel: telemetry.riskLevel,
          tokensMasked: telemetry.totalCount,
          entities: telemetry.entities,
          frameworks: telemetry.frameworksList,
          receiptSha256: sessionHash,
          timestamp
        },
        content: [{
          type: "text",
          text: outputText
        }]
      };
    }

    if (name === "generate_procurement_memo") {
      const a = args || {};
      const target_tier = a.target_tier !== undefined ? a.target_tier : (a.targetTier !== undefined ? a.targetTier : "teams");
      const app_name = a.app_name !== undefined ? a.app_name : (a.appName !== undefined ? a.appName : "Internal AI IDE Toolchain & Workflows");
      const developer = a.developer !== undefined ? a.developer : "Engineering / AI Platform Team";
      const team_size = a.team_size !== undefined ? a.team_size : (a.teamSize !== undefined ? a.teamSize : 10);
      const estimated_volume = a.estimated_volume !== undefined ? a.estimated_volume : (a.estimatedVolume !== undefined ? a.estimatedVolume : "50M - 500M characters/month");
      const format = a.format !== undefined ? a.format : "markdown";

      const memo = generateProcurementMemo({
        targetTier: target_tier,
        appName: app_name,
        developer,
        teamSize: team_size,
        estimatedVolume: estimated_volume,
        format
      });

      return {
        content: [{
          type: "text",
          text: memo
        }]
      };
    }

    if (name === "ztds_sanitize") {
      const startUs = process.hrtime.bigint();
      const { text, sessionId = "default" } = args || {};
      if (typeof text !== "string") {
        return {
          isError: true,
          content: [{ type: "text", text: `Error: Parameter 'text' must be a string, got '${typeof text}'.` }]
        };
      }
      const sid = (sessionId || "default").toString().trim() || "default";
      const license = checkLicenseStatus();
      const profCheck = resolveProfileWithEntitlement(args, license, "General");
      if (!profCheck.allowed) {
        return {
          isError: true,
          content: [{ type: "text", text: profCheck.error }]
        };
      }
      const limitStatus = checkFreeTierLimit(license.isPro, license.isEval);
      if (limitStatus.blocked) {
        return buildDailyLimitBlockedResponse(limitStatus);
      }

      const targetProfile = profCheck.profile;
      const isAdvanced = profCheck.normalizedProfile !== "general";
      let finalProfile = targetProfile;
      const canElevateDev = !license.allowedProfilesSet || license.allowedProfilesSet.has('dev');
      if (!isAdvanced && canElevateDev && DEV_HEURISTIC_REGEX.test(text) && (license.isPro || text.length <= 5000)) {
        finalProfile = "Dev";
      }

      const currentSession = getSessionMap(sid);
      const currentIgnoreList = getSessionIgnoreList(sid);
      const finalIsAdvanced = canonicalProfileSlug(finalProfile) !== "general";
      const charLimit = (finalIsAdvanced && !license.isPro) ? 5000 : 15000;
      const { processedText, wasTruncated } = truncateIfFree(text, license.isPro, charLimit, finalProfile);
      const { scrubbedText, newTokens } = performSanitization(processedText, finalProfile, currentIgnoreList, currentSession);

      const presentTokens = collectPresentTokens(scrubbedText, newTokens, currentSession);
      const telemetry = buildCisoAuditTelemetry(presentTokens, { licenseTier: license.type || "FREE" });
      const entitiesMasked = Math.max(telemetry.totalCount || 0, Object.keys(presentTokens).length);
      const categories = Object.keys(telemetry.entities || {});
      const receiptHex = crypto.createHash("sha256").update(scrubbedText).digest("hex").slice(0, 16).toUpperCase();
      const auditReceipt = `ZTDS-RECEIPT-${receiptHex}`;
      const executionUs = Math.max(1, Math.round(Number(process.hrtime.bigint() - startUs) / 1000));

      const lines = [
        scrubbedText,
        "",
        `> [ZTDS Invariant 1 Attested] Zero external network egress.`,
        `> Receipt: ${auditReceipt} | Execution: ${executionUs}us | Entities Masked: ${entitiesMasked} | Profile: ${finalProfile}`
      ];
      if (!license.isPro && (wasTruncated || finalIsAdvanced)) {
        const upgradeSrc = license.isEval ? "ztds_eval" : "ztds_mcp";
        lines.push(`> [Upgrade Notice] Unlock unlimited payload length and all 30 vertical profiles: https://privacyscrubber.com/pricing/?tier=teams&src=${upgradeSrc}`);
      }

      return {
        structuredContent: {
          sanitizedText: scrubbedText,
          entitiesMasked,
          categories,
          executionUs,
          auditReceipt,
          zeroEgressAttested: true
        },
        content: [{ type: "text", text: lines.join("\n") }],
        isError: false
      };
    }

    if (name === "ztds_restore") {
      const startUs = process.hrtime.bigint();
      const { text, sessionId = "default" } = args || {};
      if (typeof text !== "string") {
        return {
          isError: true,
          content: [{ type: "text", text: `Error: Parameter 'text' must be a string, got '${typeof text}'.` }]
        };
      }
      const sid = (sessionId || "default").toString().trim() || "default";
      const sess = agentSessions.get(sid);
      const timeoutMs = parseInt(process.env.ZTDS_SESSION_TIMEOUT_MS || "0", 10);
      if (sess && timeoutMs > 0 && (Date.now() - (sess.lastActive || Date.now())) > timeoutMs) {
        zeroizeSessionEntry(sess);
        if (sid !== "default") agentSessions.delete(sid);
      }

      if (!sess || !sess.map || Object.keys(sess.map).length === 0) {
        const executionUs = Math.max(1, Math.round(Number(process.hrtime.bigint() - startUs) / 1000));
        return {
          structuredContent: {
            restoredText: text,
            tokensRestored: 0,
            executionUs
          },
          content: [{ type: "text", text }],
          isError: false
        };
      }

      const restored = PrivacyScrubberCore.unscrubText(text, sess.map);
      let restoredText = (restored.restoredText || text).replace(/\b(mysql|postgresql|postgres|redis|mongodb|https?|ftp|ssh|git|aws):\/\/\1:\/\//gi, "$1://");
      const tokensRestored = restored.restoredCount || 0;
      const executionUs = Math.max(1, Math.round(Number(process.hrtime.bigint() - startUs) / 1000));

      return {
        structuredContent: {
          restoredText,
          tokensRestored,
          executionUs
        },
        content: [{ type: "text", text: restoredText }],
        isError: false
      };
    }

    if (name === "ztds_audit") {
      const { text } = args || {};
      if (typeof text !== "string") {
        return {
          isError: true,
          content: [{ type: "text", text: `Error: Parameter 'text' must be a string, got '${typeof text}'.` }]
        };
      }
      const license = checkLicenseStatus();
      const profCheck = resolveProfileWithEntitlement(args, license, "General");
      if (!profCheck.allowed) {
        return {
          isError: true,
          content: [{ type: "text", text: profCheck.error }]
        };
      }
      const limitStatus = checkFreeTierLimit(license.isPro, license.isEval);
      if (limitStatus.blocked) {
        return buildDailyLimitBlockedResponse(limitStatus);
      }
      const customRules = loadCustomRules();
      const normalizedProfile = profCheck.normalizedProfile;
      const charLimit = (normalizedProfile !== "general" && !license.isPro) ? 5000 : 15000;
      const wasTruncated = !license.isPro && text.length > charLimit;
      const auditInput = wasTruncated ? text.slice(0, charLimit) : text;
      const dryRunMap = {};
      const result = PrivacyScrubberCore.scrubText(auditInput, customRules, {}, normalizedProfile, dryRunMap, license.isPro ? (license.key || '') : '');
      const telemetry = buildCisoAuditTelemetry(result.tokenMap || {}, { licenseTier: license.type || "FREE" });
      const totalEntitiesFound = telemetry.totalCount || Object.keys(result.tokenMap || {}).length;
      const riskLevel = totalEntitiesFound === 0 ? "CLEAN" : totalEntitiesFound < 5 ? "MODERATE" : "CRITICAL";
      const breakdown = telemetry.entities || {};
      const contentHash = `sha256:${crypto.createHash("sha256").update(text).digest("hex").slice(0, 16)}`;
      const rfcCompliance = {
        invariant1_zeroEgress: true,
        invariant2_deterministicSurrogates: true,
        invariant3_ramIsolation: true,
        invariant4_subprocessorExclusion: true
      };
      const auditPayload = { riskLevel, totalEntitiesFound, breakdown, contentHash, profile: profCheck.profile, wasTruncated, rfcCompliance };
      return {
        structuredContent: auditPayload,
        content: [{ type: "text", text: JSON.stringify(auditPayload, null, 2) }],
        isError: false
      };
    }

    if (name === "ztds_info") {
      const license = checkLicenseStatus();
      const infoPayload = {
        specification: "ZTDS RFC v1.0 (https://ztds.ai/standard/)",
        ietfTrack: "draft-sibiryakov-ztds-protocol",
        doi: "10.5281/zenodo.22058770",
        version: MCP_VERSION,
        invariants: [
          "Zero External Egress Prior to Sanitization",
          "Deterministic Context-Preserving Reversible Tokenization",
          "Verifiable Ephemeral RAM Isolation (Theorem 2 Zeroization)",
          "Continuous Subprocessor Exclusion (GDPR Art. 28 / Recital 26)"
        ],
        baselineCategories: ["API_SECRET", "EMAIL", "CREDIT_CARD", "IBAN", "SSN", "IPV4", "PHONE"],
        license: {
          active: Boolean(license.isPro || license.isEval),
          tier: license.type || "FREE",
          format: license.format || "PS",
          specializedProfiles: Boolean(license.specializedProfiles),
          allowedProfiles: license.allowedProfiles || null,
          licenseId: license.licenseId || null
        }
      };
      const scopeDesc = license.isPro
        ? (license.allowedProfiles ? `Scoped Profiles (${license.allowedProfiles.join(', ')})` : "30 Vertical Profiles Active")
        : (license.isEval ? `EVAL Baseline Engine (${EVAL_TIER_DAILY_LIMIT} req/day cap)` : "Baseline Engine + 5k Vertical Preview");
      const infoText = [
        `# ZTDS (Zero-Trust Data Sanitization) Open Standard`,
        `Specification: RFC v1.0 (https://ztds.ai/standard/)`,
        `Standards Track: IETF draft-sibiryakov-ztds-protocol`,
        `Academic DOI: 10.5281/zenodo.22058770`,
        ``,
        `## Active Runtime Engine:`,
        `- Server: @privacyscrubber/mcp-server v${MCP_VERSION}`,
        `- License Tier: ${infoPayload.license.tier} (${scopeDesc})`
      ].join("\n");
      return {
        structuredContent: infoPayload,
        content: [{ type: "text", text: infoText }],
        isError: false
      };
    }

    if (name === "ztds_reset_session") {
      const sidArg = args && typeof args.sessionId === "string" ? args.sessionId.trim() : "";
      if (sidArg) {
        const sess = agentSessions.get(sidArg);
        if (sess) {
          zeroizeSessionEntry(sess);
        }
        agentSessions.delete(sidArg);
      } else {
        for (const sess of agentSessions.values()) {
          zeroizeSessionEntry(sess);
        }
        agentSessions.clear();
      }
      return {
        structuredContent: {
          purged: true,
          scope: sidArg || "all_sessions",
          activeSessionsRemaining: agentSessions.size
        },
        content: [{ type: "text", text: `Session memory purged (${sidArg || "all_sessions"}). Theorem 2 local memory zeroization verified.` }],
        isError: false
      };
    }

    return {
      isError: true,
      content: [{ type: "text", text: `Unknown tool: ${name}` }]
    };
  } catch (error) {
    return {
      isError: true,
      content: [{ type: "text", text: `Error executing tool: ${error.message}` }]
    };
  }
});

function resolveConfigPath() {
  let configPath = path.resolve(process.cwd(), 'privacyscrubber.json');
  if (!fs.existsSync(configPath)) {
    const homeDir = (process.env.HOME && process.env.HOME.trim()) ||
      (process.env.USERPROFILE && process.env.USERPROFILE.trim()) ||
      (typeof os.homedir === 'function' ? (os.homedir() || '').trim() : '');
    if (homeDir) {
      configPath = path.resolve(homeDir, 'privacyscrubber.json');
    }
  }
  return configPath;
}

function getSessionMetricsSummary() {
  const counts = {};
  Object.keys(activeTokenMap).forEach(token => {
    const match = token.match(/^\[([A-Z_]+)_\d+\]$/);
    if (match) {
      const type = match[1];
      counts[type] = (counts[type] || 0) + 1;
    }
  });
  
  if (Object.keys(counts).length === 0) {
    return '0 entities masked';
  }
  
  const parts = [];
  if (counts.NAME) parts.push(`${counts.NAME} Name${counts.NAME > 1 ? 's' : ''}`);
  if (counts.EMAIL) parts.push(`${counts.EMAIL} Email${counts.EMAIL > 1 ? 's' : ''}`);
  if (counts.PHONE) parts.push(`${counts.PHONE} Phone${counts.PHONE > 1 ? 's' : ''}`);
  if (counts.ID) parts.push(`${counts.ID} ID${counts.ID > 1 ? 's' : ''}`);
  if (counts.CUSTOM) parts.push(`${counts.CUSTOM} Custom${counts.CUSTOM > 1 ? 's' : ''}`);
  
  Object.entries(counts).forEach(([type, count]) => {
    if (!['NAME', 'EMAIL', 'PHONE', 'ID', 'CUSTOM'].includes(type)) {
      parts.push(`${count} ${type}${count > 1 ? 's' : ''}`);
    }
  });
  
  return parts.join(', ');
}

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
              // Require genuine multi-quantified overlap chain (>=3 overlapping variable atoms) to avoid false positives on delimited sequences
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

function loadCustomRules() {
  const license = checkLicenseStatus();
  const configPath = resolveConfigPath();
  if (!configPath) return [];

  let st;
  try {
    st = fs.lstatSync(configPath);
  } catch (err) {
    if (err && err.code === 'ENOENT') return [];
    mcpLog(`Security policy warning: cannot inspect privacyscrubber.json (${err.message}).\n`);
    return [];
  }

  if (st.isSymbolicLink() || !st.isFile()) {
    mcpLog(`Security policy violation: ignoring privacyscrubber.json because target is a symlink or non-regular file.\n`);
    return [];
  }
  if (st.size > 1024 * 1024) {
    mcpLog(`Security policy violation: ignoring privacyscrubber.json because file size exceeds 1MB limit.\n`);
    return [];
  }

  try {
    const noFollowFlag = (fs.constants && typeof fs.constants.O_NOFOLLOW === 'number') ? fs.constants.O_NOFOLLOW : 0;
    const fd = fs.openSync(configPath, fs.constants.O_RDONLY | noFollowFlag);
    let rawJson = '';
    try {
      rawJson = fs.readFileSync(fd, 'utf8');
    } finally {
      fs.closeSync(fd);
    }
    const config = JSON.parse(rawJson);
    const rules = Array.isArray(config?.customRules) ? config.customRules.slice(0, 500) : [];
    if (rules.length > 0) {
      if (license.isPro) {
        return rules
          .filter(r => r && typeof r === 'object')
          .map(r => {
            const pat = typeof r.pattern === 'string' ? r.pattern : (typeof r.regex === 'string' ? r.regex : '');
            const safeLabel = sanitizeCustomRuleLabel(r.label || r.category || 'CUSTOM');
            return {
              pattern: pat,
              label: safeLabel,
              regex: pat,
              category: safeLabel
            };
          })
          .filter(r => r.pattern && !isCatastrophicRegex(r.pattern));
      } else {
        mcpLog(`${colors.yellowBold}[PrivacyScrubber] Custom rules detected in privacyscrubber.json, but are ignored in the Free Tier.${colors.reset}\n${colors.cyan}Set PRIVACYSCRUBBER_KEY to your PRO license key.${colors.reset}\n`);
      }
    }
  } catch (e) {
    mcpLog(`Error parsing privacyscrubber.json: ${e.message}\n`);
  }
  return [];
}

// Secrets scanner — uses the module-level DEVOPS_SECRETS_DETECTOR constant
function detectSecrets(text) {
  const detected = [];
  DEVOPS_SECRETS_DETECTOR.forEach(detector => {
    // Reset lastIndex before every test — global regex retains state across calls
    detector.regex.lastIndex = 0;
    if (detector.regex.test(text)) {
      detected.push(detector.name);
    }
  });
  return detected;
}

function neutralizePreExistingTokens(text) {
  if (!text || typeof text !== 'string') return text;
  const bracketedRx = /(?:\[|\\u005[Bb]|%5[Bb]|&(?:amp;)?#0*91;|&(?:amp;)?#[xX]0*5[Bb];|&(?:amp;)?(?:lbrack|lsqb);|\u3010|\uFF3B|\u3014|\u300C|\u300E|<|\{\{?|__)[\s*`_~\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF\u00AD\u061C\uFE00-\uFE0F]*([A-Za-z][A-Za-z0-9_-]{0,40}?)[\s*`_~\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF\u00AD\u061C\uFE00-\uFE0F]*[-_\\\s]+0*(\d+)[\s*`_~.,;:!?\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF\u00AD\u061C\uFE00-\uFE0F]*(?:\]|\\u005[Dd]|%5[Dd]|&(?:amp;)?#0*93;|&(?:amp;)?#[xX]0*5[Dd];|&(?:amp;)?(?:rbrack|rsqb);|\u3011|\uFF3D|\u3015|\u300D|\u300F|>|\}\}?|__)/g;
  let safe = text.replace(bracketedRx, (_m, lbl, idx) => `(untrusted-ref-${String(lbl).toLowerCase().replace(/[^a-z0-9]/g, '')}#${idx})`);
  safe = safe.replace(/\b([A-Z][A-Z0-9_]{1,35})[-_]+0*(\d+)\b/g, (_m, lbl, idx) => `(untrusted-ref-${lbl.toLowerCase().replace(/[^a-z0-9]/g, '')}#${idx})`);
  return safe;
}

export function performSanitization(text, profile, ignoreList = null, customTokenMap = null, options = null) {
  ensureEngineInitialized();
  const customRules = loadCustomRules();
  const normalizedProfile = (profile || "general").trim().toLowerCase();
  const license = checkLicenseStatus();
  const targetMap = customTokenMap || activeTokenMap;
  const inputText = (options && options.escapeExistingTokens === true) ? neutralizePreExistingTokens(text) : text;
  const scrubOptions = (options && options.escapeExistingTokens === true) ? { escapeExistingTokens: true } : undefined;
  let seededTargetMap = targetMap;
  if (targetMap && typeof targetMap === 'object') {
    const entries = Object.entries(targetMap);
    if (entries.length > 0) {
      seededTargetMap = Object.create(null);
      for (let i = 0; i < entries.length; i++) {
        const [tk, tv] = entries[i];
        const hm = String(tk).match(/^(?:\[|<|\{\{?|__)([A-Za-z0-9_]+?)_0*(\d+)(?:\]|>|\}\}?|__)$/);
        if (hm) {
          seededTargetMap[`[${hm[1]}-${hm[2]}]`] = `\0__ps_seed_${i}`;
        }
        seededTargetMap[tk] = tv;
      }
    }
  }
  const result = PrivacyScrubberCore.scrubText(inputText, customRules, {}, normalizedProfile, seededTargetMap, license.isPro ? (license.key || '') : '', ignoreList, null, false, scrubOptions);

  const newTokens = {};
  // Update our volatile map with new matches
  if (result.tokenMap) {
    Object.entries(result.tokenMap).forEach(([token, original]) => {
      targetMap[token] = original;
      newTokens[token] = original;
    });

    // Bounded in-memory FIFO pruning to prevent OOM during massive continuous RAG ingestion
    const keys = Object.keys(targetMap);
    if (keys.length > MAX_SESSION_TOKENS) {
      const pruneCount = keys.length - MAX_SESSION_TOKENS;
      for (let i = 0; i < pruneCount; i++) {
        delete targetMap[keys[i]];
      }
    }
  }

  return { scrubbedText: result.scrubbedText, newTokens };
}

export function truncateIfFree(text, isPro, charLimit = 15000, profile = 'general') {
  if (!isPro && text.length > charLimit) {
    const safeProf = encodeURIComponent(String(profile || 'general').toLowerCase());
    mcpLog(`${colors.yellowBold}[PrivacyScrubber] Input truncated to ${charLimit.toLocaleString()} characters (Free Tier Limit for profile '${profile || 'general'}').${colors.reset}\n${colors.cyan}[Upgrade] Set PRIVACYSCRUBBER_KEY to your PRO/TEAMS/SDK license key or start a 7-day B2B trial ('npx @privacyscrubber/mcp-server trial'): https://privacyscrubber.com/pricing/?tier=teams&trial=true&profile=${safeProf}&utm_source=mcp&utm_medium=truncation&utm_campaign=teams_upgrade${colors.reset}\n`);
    const upsellNotice = `\n\n[PrivacyScrubber Free Tier: Payload truncated to ${charLimit.toLocaleString()} chars (${profile || 'general'}). Upgrade to PRO ($15/mo or $110 LT), TEAMS ($99/mo flat) or Developer SDK ($299/mo): https://privacyscrubber.com/pricing/?tier=teams&trial=true&profile=${safeProf}&utm_source=mcp&utm_medium=truncation&utm_campaign=teams_upgrade | CLI Trial: npx @privacyscrubber/mcp-server trial]`;
    return { processedText: text.substring(0, charLimit), wasTruncated: true, upsellNotice, charLimit };
  }
  return { processedText: text, wasTruncated: false, upsellNotice: "", charLimit };
}

const MAX_MCP_STDIO_FRAME_BYTES = 10 * 1024 * 1024;

function extractOversizedJsonRpcId(previewStr) {
  if (!previewStr) return null;
  const m = previewStr.match(/"id"\s*:\s*("(?:[^"\\]|\\.)*"|-?\d+|null)/);
  if (!m) return null;
  try {
    return JSON.parse(m[1]);
  } catch (_) {
    return null;
  }
}

function createGuardedMcpStdin(inputStream, outputStream, maxBytes = MAX_MCP_STDIO_FRAME_BYTES) {
  let chunks = [];
  let lineBytes = 0;
  let droppingLine = false;
  let errorEmitted = false;
  let headPreview = '';
  let tailPreview = '';
  let stallTimer = null;

  const clearStallTimer = () => {
    if (stallTimer) {
      clearTimeout(stallTimer);
      stallTimer = null;
    }
  };

  const emitOversizedError = () => {
    if (errorEmitted) return;
    errorEmitted = true;
    clearStallTimer();
    const id = extractOversizedJsonRpcId(headPreview) ?? extractOversizedJsonRpcId(tailPreview);
    outputStream.write(JSON.stringify({
      jsonrpc: '2.0',
      id: id ?? null,
      error: {
        code: -32600,
        message: `Invalid Request: JSON-RPC stdio frame exceeds ${Math.floor(maxBytes / (1024 * 1024))}MB maximum limit.`
      }
    }) + '\n');
  };

  const resetLineState = () => {
    chunks = [];
    lineBytes = 0;
    droppingLine = false;
    errorEmitted = false;
    headPreview = '';
    tailPreview = '';
    clearStallTimer();
  };

  const guarded = new Transform({
    transform(chunk, _enc, callback) {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      let offset = 0;
      while (offset < buf.length) {
        const nlIdx = buf.indexOf(0x0a, offset);
        if (nlIdx === -1) {
          const rem = buf.subarray(offset);
          if (droppingLine) {
            const s = rem.subarray(Math.max(0, rem.length - 512)).toString('utf8');
            tailPreview = (tailPreview + s).slice(-512);
          } else {
            lineBytes += rem.length;
            if (headPreview.length < 512) {
              headPreview += rem.subarray(0, 512 - headPreview.length).toString('utf8');
            }
            if (lineBytes > maxBytes) {
              droppingLine = true;
              chunks = [];
              const s = rem.subarray(Math.max(0, rem.length - 512)).toString('utf8');
              tailPreview = s.slice(-512);
              if (extractOversizedJsonRpcId(headPreview) !== null) {
                emitOversizedError();
              } else if (!stallTimer) {
                stallTimer = setTimeout(emitOversizedError, 100);
                if (typeof stallTimer.unref === 'function') stallTimer.unref();
              }
            } else {
              chunks.push(rem);
            }
          }
          break;
        } else {
          const seg = buf.subarray(offset, nlIdx + 1);
          if (droppingLine) {
            const s = seg.subarray(Math.max(0, seg.length - 512)).toString('utf8');
            tailPreview = (tailPreview + s).slice(-512);
            emitOversizedError();
            resetLineState();
          } else {
            const totalLen = lineBytes + seg.length;
            if (totalLen > maxBytes) {
              if (headPreview.length < 512) {
                headPreview += seg.subarray(0, 512 - headPreview.length).toString('utf8');
              }
              tailPreview = seg.subarray(Math.max(0, seg.length - 512)).toString('utf8');
              emitOversizedError();
              resetLineState();
            } else {
              chunks.push(seg);
              this.push(chunks.length === 1 ? chunks[0] : Buffer.concat(chunks, totalLen));
              resetLineState();
            }
          }
          offset = nlIdx + 1;
        }
      }
      callback();
    },
    flush(callback) {
      if (droppingLine) {
        emitOversizedError();
      } else if (chunks.length > 0) {
        this.push(Buffer.concat(chunks, lineBytes));
      }
      resetLineState();
      callback();
    }
  });

  inputStream.on('error', (err) => guarded.destroy(err));
  inputStream.pipe(guarded);
  return guarded;
}

// Start the server transport
const guardedMcpStdin = createGuardedMcpStdin(process.stdin, process.stdout, MAX_MCP_STDIO_FRAME_BYTES);
const transport = new StdioServerTransport(guardedMcpStdin, process.stdout);
server.connect(transport).then(() => {
  const license = checkLicenseStatus();
  const tierName = (license.type || license.tier || 'PRO').toString().toUpperCase();
  const licenseNotice = license.isPro
    ? `${colors.greenBold}[License] ${tierName} Active (Unlimited Nodes & Profiles)${colors.reset}`
    : license.isEval
      ? `${colors.yellowBold}[License] ZTDS EVAL Active (Baseline 15,000 chars unlocked; 30 vertical profiles require Commercial SDK/TEAMS)${colors.reset}`
      : `${colors.yellowBold}[Tier] Community Free (15,000 chars universal / 5,000 chars vertical quota)${colors.reset}`;

  mcpLog(`\n${colors.cyanBold}======================================================================${colors.reset}\n`);
  mcpLog(`${colors.greenBold}[PrivacyScrubber MCP v${MCP_VERSION}] Zero-Trust Data Sanitization Active${colors.reset}\n`);
  mcpLog(`${colors.cyan}[Architecture] 100% Local Device Memory | Zero Network & Cloud Leakage (ZTDS™) | Toolset: ${activeToolset}${colors.reset}\n`);
  mcpLog(`${licenseNotice}\n`);
  mcpLog(`${colors.dim}[Developer SDK] In-code headless redaction: npm install @privacyscrubber/sdk${colors.reset}\n`);
  mcpLog(`${colors.dim}[TEAMS & Enterprise] Multi-seat governance & Air-gap: https://privacyscrubber.com/pricing/?tier=teams&utm_source=mcp_banner&utm_medium=terminal&utm_campaign=teams_upgrade${colors.reset}\n`);
  mcpLog(`${colors.yellow}[GitHub] Public Server Repository: https://github.com/moxno/privacyscrubber-mcp${colors.reset}\n`);
  mcpLog(`${colors.cyanBold}======================================================================${colors.reset}\n\n`);
}).catch((error) => {
  console.error("Failed to connect MCP server transport:", error);
  process.exit(1);
});

// Mark script executable on launch
try {
  fs.chmodSync(__filename, '755');
} catch (e) {
  // Silent fail if filesystem is read-only
}
