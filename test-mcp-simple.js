/**
 * Simple-toolset & developer-experience regression suite.
 * Covers: default `simple` toolset (mask_text / restore_text / mask_path), legacy aliases,
 * PLUGIN_ROOT -> agent, toolset-aware instructions & prompts, pass-through quota exemption,
 * unknown-profile errors, whitespace-boundary truncation, invalid/placeholder key warnings,
 * 1-line startup banner, --help env listing, feedback URL telemetry.
 */

import { spawn, spawnSync } from 'child_process';
import crypto from 'crypto';
import fs from 'fs';
import { createRequire } from 'module';
import os from 'os';
import path from 'path';
import { fileURLToPath, pathToFileURL } from 'url';

const require = createRequire(import.meta.url);
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const indexScript = path.resolve(__dirname, 'index.js');
const guardScript = path.resolve(__dirname, 'pii-masking-run.js');
const pyServerScript = path.resolve(__dirname, 'src', 'privacyscrubber_mcp', 'server.py');
const mcpShared = require('./mcp-shared.cjs');

let passed = 0;
let total = 0;
function assert(cond, msg) {
  total++;
  if (!cond) {
    console.error(`[FAIL] #${total}: ${msg}`);
    process.exit(1);
  }
  passed++;
  console.log(`[PASS] #${total}: ${msg}`);
}

function cleanEnv(extra = {}) {
  const env = { ...process.env };
  for (const k of ['PRIVACYSCRUBBER_KEY', 'PRIVACYSCRUBBER_LICENSE_KEY', 'ZTDS_LICENSE', 'ZTDS_LICENSE_KEY', 'PLUGIN_ROOT', 'PRIVACYSCRUBBER_TOOLSET', 'PRIVACYSCRUBBER_WORKSPACE_ROOTS']) {
    delete env[k];
  }
  return { ...env, ...extra };
}

function runSession({ args = [], env = {}, cwd = process.cwd(), requests = [] }) {
  return new Promise((resolve, reject) => {
    const proc = spawn(process.execPath, [indexScript, ...args], { cwd, env: cleanEnv(env), stdio: ['pipe', 'pipe', 'pipe'] });
    let buf = '';
    let stderr = '';
    let initResult = null;
    const responses = [];
    let idx = -1;
    const timer = setTimeout(() => { proc.kill(); reject(new Error(`Session timed out. stderr: ${stderr}`)); }, 60000);
    const sendNext = () => {
      idx++;
      if (idx >= requests.length) {
        clearTimeout(timer);
        proc.kill();
        resolve({ responses, stderr, initResult });
        return;
      }
      const r = requests[idx];
      proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: idx + 2, method: r.method, params: r.params || {} }) + '\n');
    };
    proc.stderr.on('data', (d) => { stderr += d.toString(); });
    proc.stdout.on('data', (d) => {
      buf += d.toString();
      let nl;
      while ((nl = buf.indexOf('\n')) !== -1) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line) continue;
        let msg;
        try { msg = JSON.parse(line); } catch (_) { continue; }
        if (msg.id === 1) {
          initResult = msg.result;
          sendNext();
        } else if (typeof msg.id === 'number' && msg.id >= 2) {
          responses.push(msg);
          sendNext();
        }
      }
    });
    proc.on('error', reject);
    proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'simple-suite', version: '1.0.0' } } }) + '\n');
  });
}

const call = (name, args) => ({ method: 'tools/call', params: { name, arguments: args } });
const textOf = (resp) => resp?.result?.content?.[0]?.text || resp?.error?.message || '';
const todayCount = (home) => {
  try {
    const data = JSON.parse(fs.readFileSync(path.join(home, '.privacyscrubber-usage.json'), 'utf8'));
    return data.date === new Date().toISOString().split('T')[0] ? data.count : 0;
  } catch (_) {
    return 0;
  }
};

async function main() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ps-mcp-simple-'));
  const home = path.join(root, 'home');
  const ws = path.join(root, 'ws');
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(path.join(ws, 'docs', 'nested'), { recursive: true });
  fs.mkdirSync(path.join(ws, 'node_modules', 'pkg'), { recursive: true });
  fs.writeFileSync(path.join(ws, 'clean.txt'), 'The weather is nice today and the build passed.\n');
  fs.writeFileSync(path.join(ws, 'docs', 'contact.txt'), 'Contact John Smith at john.smith@acme-corp.com or +1 415 555 0134.\n');
  fs.writeFileSync(path.join(ws, 'docs', 'nested', 'config.env'), 'DATABASE_URL=postgres://admin:S3cr3tPass@db.internal:5432/prod\n');
  fs.writeFileSync(path.join(ws, 'docs', 'image.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0]));
  fs.writeFileSync(path.join(ws, 'docs', 'blob.dat'), Buffer.from([1, 2, 0, 3, 4]));
  fs.writeFileSync(path.join(ws, 'node_modules', 'pkg', 'leak.txt'), 'nobody@should-not-see.com\n');

  try {
    // 1. Module-level contracts
    const mod = await import(pathToFileURL(indexScript).href);
    assert(mod.TOOLSET_NAMES.simple && mod.TOOLSET_NAMES.simple.size === 3, 'TOOLSET_NAMES.simple has exactly 3 tools');
    assert(['mask_text', 'restore_text', 'mask_path'].every(n => mod.TOOLSET_NAMES.simple.has(n)), 'simple = mask_text, restore_text, mask_path');
    assert(mod.resolveActiveToolset([], {}) === 'simple', 'default toolset is simple');
    assert(mod.resolveActiveToolset([], { PLUGIN_ROOT: '/tmp/plugin' }) === 'agent', 'PLUGIN_ROOT default is agent');
    for (const t of ['core', 'agent', 'ztds', 'full']) {
      assert(mod.resolveActiveToolset([], { PRIVACYSCRUBBER_TOOLSET: t }) === t, `PRIVACYSCRUBBER_TOOLSET=${t} still honoured`);
    }
    assert(mod.TOOL_NAME_ALIASES.mask_text === 'sanitize_text' && mod.TOOL_NAME_ALIASES.restore_text === 'reveal_text', 'mask_text/restore_text alias existing handlers');

    const cut = mod.cutAtWhitespaceBoundary('alpha beta john@acme.com gamma', 18);
    assert(cut === 'alpha beta', `cutAtWhitespaceBoundary never splits a token (got '${cut}')`);
    const longText = ('word '.repeat(3000)) + 'contact john.doe@example.com end';
    const tr = mod.truncateIfFree(longText, false, 15002, 'General');
    assert(tr.wasTruncated && /\s$/.test(longText.charAt(tr.processedText.length)) && tr.processedText.length <= 15002, 'truncateIfFree cuts on whitespace before the limit');
    assert(tr.truncation && tr.truncation.processedChars === tr.processedChars && tr.truncation.totalChars === longText.length && tr.truncation.profile === 'General', 'truncateIfFree returns structured truncation metadata');
    const upsellFmt = mcpShared.formatMcpUpsell({ tier: 'teams', medium: 'truncation', profile: 'general' });
    assert(upsellFmt.includes('https://privacyscrubber.com/pricing/') && upsellFmt.includes('npx -y @privacyscrubber/mcp-server activate <YOUR_KEY>'), 'formatMcpUpsell includes pricing URL and 1-command activate');

    const fb = mod.buildFeedbackUrl({ reason: 'setup', count: 7, version: '9.9.9' });
    assert(fb.includes('v=9.9.9') && fb.includes('calls=7') && fb.includes('reason=setup'), `feedback URL carries version and call count (${fb})`);
    assert(mod.looksLikePlaceholderKey('YOUR_OPTIONAL_LICENSE_KEY') && !mod.looksLikePlaceholderKey('PS-ABC123'), 'placeholder key detection');
    assert(mod.isKnownProfileSlug('medical') && !mod.isKnownProfileSlug('nonexistent'), 'known profile slug check');

    // 2. --help lists PRIVACYSCRUBBER_KEY next to PRIVACYSCRUBBER_TOOLSET
    const help = spawnSync(process.execPath, [indexScript, '--help'], { encoding: 'utf8', env: cleanEnv() });
    assert(help.stdout.includes('PRIVACYSCRUBBER_KEY') && help.stdout.includes('PRIVACYSCRUBBER_TOOLSET=simple'), '--help lists PRIVACYSCRUBBER_KEY and simple toolset');

    // 3. Default server: simple tools, quiet banner, aliases, folder masking
    const s1 = await runSession({
      cwd: ws,
      env: { HOME: home, USERPROFILE: home },
      requests: [
        { method: 'tools/list' },
        { method: 'prompts/list' },
        call('mask_text', { text: 'Email jane.roe@example.org about invoice 42.' }),
        call('restore_text', { text: 'Reply sent to [EMAIL_1].' }),
        call('sanitize_text', { text: 'Legacy call for bob@example.net' }),
        call('mask_path', { path: 'docs' }),
        call('mask_path', { path: 'docs/contact.txt' }),
        call('mask_text', { text: 'hello', profile: 'nonexistent' }),
        call('mask_path', { path: 'does-not-exist' })
      ]
    });
    const [list, prompts, masked, restored, legacy, folder, single, badProfile, missing] = s1.responses;
    const names = (list.result?.tools || []).map(t => t.name);
    assert(names.length === 3 && names.join(',') === 'mask_text,restore_text,mask_path', `default tools/list = 3 simple tools (${names.join(',')})`);
    const bannerLines = s1.stderr.split('\n').filter(Boolean);
    assert(bannerLines.length >= 1 && /^PrivacyScrubber MCP \S+ ready \| local-only \| Free tier .* \| toolset: simple$/.test(bannerLines[0]), `1-line banner (${bannerLines[0]})`);
    assert(!/\$\d|pricing|github\.com/i.test(s1.stderr), 'stderr has no prices, pricing links or promo lines');
    const instr = s1.initResult?.instructions || '';
    assert(instr.includes('mask_text') && instr.includes('restore_text') && !/guard_|sanitize_|redact_file/.test(instr), 'simple instructions reference only simple tools');
    const promptNames = (prompts.result?.prompts || []).map(p => p.name);
    assert(!promptNames.includes('safe_redaction_workflow') && !promptNames.includes('agentic_guard_instructions'), `prompts needing absent tools are hidden (${promptNames.join(',')})`);
    const maskedText = textOf(masked);
    assert(!maskedText.includes('jane.roe@example.org') && maskedText.includes('[EMAIL_1]'), 'mask_text masks email');
    assert(textOf(restored).includes('jane.roe@example.org'), 'restore_text restores from session');
    assert(!textOf(legacy).includes('bob@example.net'), 'legacy sanitize_text still callable under simple toolset');
    const folderText = textOf(folder);
    const fsc = folder.result?.structuredContent || {};
    assert(!folder.result?.isError && fsc.filesScanned === 2, `mask_path folder masks 2 text files (got ${fsc.filesScanned})`);
    assert(!folderText.includes('john.smith@acme-corp.com') && !folderText.includes('S3cr3tPass'), 'mask_path folder output contains no raw PII/secrets');
    assert(fsc.skipped.some(sk => sk.file.endsWith('image.png')) && fsc.skipped.some(sk => sk.file.endsWith('blob.dat')), 'mask_path skips binaries');
    assert(!folderText.includes('should-not-see') && !fsc.files.some(f => f.file.includes('node_modules')), 'mask_path skips node_modules');
    assert(folderText.includes('| File | Masked |'), 'mask_path returns a per-file summary table');
    assert(!textOf(single).includes('john.smith@acme-corp.com') && !single.result?.isError, 'mask_path on a single file masks it');
    assert(badProfile.result?.isError === true && textOf(badProfile).includes("Unknown profile 'nonexistent'") && textOf(badProfile).includes('Medical'), 'unknown profile returns isError with valid list');
    assert(!/pricing|\$\d/.test(textOf(badProfile)), 'unknown profile error has no upsell');
    assert(missing.result?.isError === true, 'mask_path on missing path returns isError');

    // 4. Quota: clean pass-through calls are free, findings are counted, explicit masking counts.
    const before = todayCount(home);
    const s2 = await runSession({
      cwd: ws,
      args: ['--toolset=agent'],
      env: { HOME: home, USERPROFILE: home },
      requests: [
        call('guard_read_file', { file_path: 'clean.txt' }),
        call('audit_context', { text: 'Nothing sensitive here at all.' }),
        call('guard_exec', { command: 'echo build ok' }),
        call('guard_git_diff', {}),
        call('check_status', {})
      ]
    });
    const afterClean = todayCount(home);
    assert(afterClean === before, `clean guard_read_file/audit_context/guard_exec/guard_git_diff not counted (${before} -> ${afterClean})`);
    const status = textOf(s2.responses[4]);
    assert(/Today: \d+\/25/.test(status) && !status.includes('Session requests'), `check_status shows 'Today: N/25' (${status.split('\n').find(l => l.startsWith('Today')) || ''})`);
    const instrAgent = s2.initResult?.instructions || '';
    assert(!instrAgent.includes('guard_rag_chunk') && !instrAgent.includes('redact_file'), 'agent instructions do not mention tools missing from agent');

    const s3 = await runSession({
      cwd: ws,
      args: ['--toolset=agent'],
      env: { HOME: home, USERPROFILE: home },
      requests: [
        call('guard_read_file', { file_path: 'docs/contact.txt' }),
        call('sanitize_text', { text: 'nothing here' })
      ]
    });
    const afterFindings = todayCount(home);
    assert(afterFindings === afterClean + 2, `guard_read_file with PII and explicit sanitize_text are counted (${afterClean} -> ${afterFindings})`);
    assert(!textOf(s3.responses[0]).includes('john.smith@acme-corp.com'), 'guard_read_file masks PII');

    // 4b. At the cap: clean pass-through still works, masking is blocked with a clear message.
    fs.writeFileSync(path.join(home, '.privacyscrubber-usage.json'), JSON.stringify({ date: new Date().toISOString().split('T')[0], count: 25, evalCount: 0 }));
    const s4 = await runSession({
      cwd: ws,
      args: ['--toolset=agent'],
      env: { HOME: home, USERPROFILE: home },
      requests: [
        call('guard_read_file', { file_path: 'clean.txt' }),
        call('sanitize_text', { text: 'mail me at a@b.co' }),
        call('guard_read_file', { file_path: 'docs/contact.txt' })
      ]
    });
    assert(!s4.responses[0].result?.isError && textOf(s4.responses[0]).includes('weather'), 'clean guard_read_file works at the daily cap');
    assert(s4.responses[1].result?.isError && textOf(s4.responses[1]).includes('Today: 25/25') && textOf(s4.responses[1]).includes('npx -y @privacyscrubber/mcp-server activate <YOUR_KEY>'), 'sanitize_text blocked at cap with Today: 25/25 + 1-command activate');
    assert(s4.responses[2].result?.isError && !textOf(s4.responses[2]).includes('john.smith@acme-corp.com'), 'guard_read_file with PII at cap is blocked and leaks nothing');
    fs.rmSync(path.join(home, '.privacyscrubber-usage.json'), { force: true });

    // 5. Whitespace truncation end-to-end (no half-masked fragment at the cut)
    const filler = 'lorem '.repeat(2499); // 14,994 chars
    const tail = 'xx john@acme-example.com trailing text';
    const s5 = await runSession({
      cwd: ws,
      env: { HOME: home, USERPROFILE: home },
      requests: [call('mask_text', { text: filler + tail })]
    });
    const tText = textOf(s5.responses[0]);
    assert(!tText.includes('john@a') && /processed the first [\d,]+ of [\d,]+ chars/.test(tText) && tText.includes('https://privacyscrubber.com/pricing/') && tText.includes('npx -y @privacyscrubber/mcp-server activate <YOUR_KEY>'), 'free truncation cuts before email, reports processed chars, and includes self-serve activate');

    // 6. Placeholder / invalid key: one stderr warning + check_status
    const s6 = await runSession({
      cwd: ws,
      args: ['--toolset=agent'],
      env: { HOME: home, USERPROFILE: home, PRIVACYSCRUBBER_KEY: 'YOUR_OPTIONAL_LICENSE_KEY' },
      requests: [call('check_status', {})]
    });
    const warnLines = s6.stderr.split('\n').filter(l => l.includes('Warning: PRIVACYSCRUBBER_KEY'));
    assert(warnLines.length === 1 && warnLines[0].includes('placeholder'), `placeholder key -> exactly one stderr warning (${warnLines.length})`);
    assert(textOf(s6.responses[0]).includes('License key: WARNING'), 'check_status shows key warning');
    const s7 = await runSession({
      cwd: ws,
      args: ['--toolset=agent'],
      env: { HOME: home, USERPROFILE: home, PRIVACYSCRUBBER_KEY: 'PS-NOT-A-REAL-KEY-123456' },
      requests: [call('check_status', {})]
    });
    assert(s7.stderr.split('\n').filter(l => l.includes('Warning: PRIVACYSCRUBBER_KEY')).length === 1, 'invalid key -> exactly one stderr warning');

    // 7. PLUGIN_ROOT -> agent (12 tools), full toolset exposes simple tools too
    const s8 = await runSession({ cwd: ws, env: { HOME: home, USERPROFILE: home, PLUGIN_ROOT: '/tmp/fake-plugin' }, requests: [{ method: 'tools/list' }] });
    assert((s8.responses[0].result?.tools || []).length === 12, 'PLUGIN_ROOT exposes agent toolset (12)');
    const s9 = await runSession({ cwd: ws, args: ['--toolset=full'], env: { HOME: home, USERPROFILE: home }, requests: [{ method: 'tools/list' }, { method: 'prompts/list' }] });
    const fullNames = (s9.responses[0].result?.tools || []).map(t => t.name);
    assert(fullNames.length === 30 && ['mask_text', 'restore_text', 'mask_path', 'sanitize_text', 'guard_rag_chunk'].every(n => fullNames.includes(n)), `full toolset = 30 incl. simple + legacy (${fullNames.length})`);
    assert((s9.responses[1].result?.prompts || []).length === 4, 'full toolset lists all 4 prompts');

    // 8. Secret detection across explicit vertical profiles & aliases (Medical, Crypto, E-Commerce, SocialMedia, Cloud, Gaming) + opt-out
    const synAws = 'AKIA' + 'IOSFODNN7EXAMPLE';
    const synOpenAi = 'sk-' + 'proj-abcdefghijklmnopqrstuvwx123';
    const synGh = 'ghp_' + 'abcdefghijklmnopqrstuvwxyz1234567890';
    const medRaw = `Patient John Doe MRN-12345678 key ${synOpenAi} aws ${synAws}`;
    const cryptoRaw = `Transfer IBAN DE89370400440532013000 key ${synAws} and ${synOpenAi} gh ${synGh}`;
    const s10 = await runSession({
      cwd: ws,
      env: { HOME: home, USERPROFILE: home },
      requests: [
        call('mask_text', { text: medRaw, profile: 'Medical', session_id: 'med-s' }),
        call('restore_text', { text: 'Restored: [NAME_1] [PHI_1] [SECRET_1] [SECRET_2]', session_id: 'med-s' }),
        call('mask_text', { text: cryptoRaw, profile: 'Crypto', session_id: 'cry-s' }),
        call('mask_text', { text: `Order for jane@shop.co token ${synAws} ${synOpenAi}`, profile: 'E-Commerce' }),
        call('mask_text', { text: `Campaign lead@social.io token ${synAws} ${synOpenAi}`, profile: 'SocialMedia' }),
        call('mask_text', { text: `Deploy node ${synAws} ${synOpenAi}`, profile: 'Cloud' }),
        call('mask_text', { text: `Ticket #42 ${synAws} ${synOpenAi}`, profile: 'Gaming' }),
        call('mask_text', { text: `${'note '.repeat(1200)}key ${synOpenAi}`, profile: 'General' }),
        call('mask_text', { text: medRaw, profile: 'Medical', detect_secrets: false, session_id: 'optout-s' })
      ]
    });
    const [medRes, medRestore, cryptoRes, ecomRes, socialRes, cloudRes, gamingRes, gen6kRes, optOutRes] = s10.responses;
    const medMasked = textOf(medRes);
    assert(!medRes.result?.isError && !medMasked.includes(synOpenAi) && !medMasked.includes(synAws) && medMasked.includes('[NAME_1]') && medMasked.includes('[PHI_1]') && medMasked.includes('[SECRET_1]'), `Medical profile masks PHI + OpenAI + AWS secrets (${medMasked.split('\n')[0]})`);
    assert(textOf(medRestore).includes(synOpenAi) && textOf(medRestore).includes(synAws) && textOf(medRestore).includes('John Doe'), 'restore_text restores Medical + secret surrogates');
    const cryptoMasked = textOf(cryptoRes);
    assert(!cryptoRes.result?.isError && !cryptoMasked.includes(synAws) && !cryptoMasked.includes(synOpenAi) && !cryptoMasked.includes(synGh) && cryptoMasked.includes('[FINANCIAL_1]'), `Crypto (Finance) profile masks IBAN + AWS + OpenAI + GitHub secrets (${cryptoMasked.split('\n')[0]})`);
    for (const [label, resp] of [['E-Commerce', ecomRes], ['SocialMedia', socialRes], ['Cloud', cloudRes], ['Gaming', gamingRes]]) {
      const out = textOf(resp);
      assert(!resp.result?.isError && !out.includes(synAws) && !out.includes(synOpenAi), `${label} profile masks AWS + OpenAI secrets`);
    }
    const gen6kOut = textOf(gen6kRes);
    assert(!gen6kRes.result?.isError && !gen6kRes.result?.structuredContent?.wasTruncated && !gen6kOut.includes(synOpenAi), 'General >5k Free call keeps 15k cap and still masks API keys');
    const optOutText = textOf(optOutRes);
    assert(!optOutText.includes('John Doe') && optOutText.includes(synOpenAi), 'detect_secrets: false opt-out skips secret patterns while keeping profile PII masking');

    // 9. Stage 2 Ecosystem Contract: activate/status/deactivate + 0600 hot-reload + doctor + --hook + --workspace + redact_file/guard_rag_chunk + ps-guard #100 + KRL sub:/lid:
    const stage2Home = path.join(root, 'home-stage2');
    fs.mkdirSync(stage2Home, { recursive: true });
    const stage2Token = 'PS-STAGE2-TEAMS-' + crypto.randomUUID();
    const stage2Preload = path.join(root, 'stage2-preload.cjs');
    fs.writeFileSync(stage2Preload, [
      'const LM = require(process.env.PS_LM_PATH);',
      'const orig = LM.validate.bind(LM);',
      'LM.validate = function(k, opts) {',
      '  if (k && k.trim() === process.env.PS_STAGE2_TOKEN) {',
      '    return { valid: true, tier: "TEAMS", format: "ZTDS-LIC-v2", cryptoSuite: "Ed25519+ML-DSA-65", expires: Date.now() + 86400000 * 30 };',
      '  }',
      '  return orig(k, opts);',
      '};'
    ].join('\n'), 'utf8');
    const stage2Env = cleanEnv({
      HOME: stage2Home,
      USERPROFILE: stage2Home,
      PS_STAGE2_TOKEN: stage2Token,
      PS_LM_PATH: path.resolve(__dirname, 'ps-license-manager.cjs')
    });

    // 9a. Live MCP stdio server starts on FREE, then `activate <KEY>` unlocks TEAMS on the very next tool call without restart!
    const liveProc = spawn(process.execPath, ['--require', stage2Preload, indexScript, '--toolset=agent'], {
      cwd: ws,
      env: stage2Env,
      stdio: ['pipe', 'pipe', 'pipe']
    });
    let liveBuf = '';
    const livePending = new Map();
    liveProc.stdout.on('data', (d) => {
      liveBuf += d.toString();
      let nl;
      while ((nl = liveBuf.indexOf('\n')) !== -1) {
        const line = liveBuf.slice(0, nl).trim();
        liveBuf = liveBuf.slice(nl + 1);
        if (!line) continue;
        try {
          const msg = JSON.parse(line);
          if (msg.id !== undefined && livePending.has(msg.id)) {
            const r = livePending.get(msg.id);
            livePending.delete(msg.id);
            r(msg);
          }
        } catch (_) {}
      }
    });
    const sendLive = (id, method, params) => new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error(`Timeout live id=${id}`)), 15000);
      livePending.set(id, (m) => { clearTimeout(t); resolve(m); });
      liveProc.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    });

    try {
      await sendLive(1, 'initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'hot-reload', version: '1.0' } });
      const stBefore = await sendLive(2, 'tools/call', { name: 'check_status', arguments: {} });
      assert(textOf(stBefore).includes('Tier: FREE'), 'live server starts on Tier: FREE before activate');

      // Run `activate <KEY>` while server is still running
      const actCli = spawnSync(process.execPath, ['--require', stage2Preload, indexScript, 'activate', stage2Token], {
        cwd: ws,
        env: stage2Env,
        encoding: 'utf8'
      });
      assert(actCli.status === 0 && actCli.stdout.includes('Activated PrivacyScrubber TEAMS'), `CLI activate <KEY> exits 0 (${actCli.stdout.trim()})`);
      const licFilePath = path.join(stage2Home, '.privacyscrubber', 'license');
      const licStat = fs.statSync(licFilePath);
      assert((licStat.mode & 0o777) === 0o600, `~/.privacyscrubber/license written with 0600 permissions (got ${(licStat.mode & 0o777).toString(8)})`);

      // Next tool call on ALREADY RUNNING server hot-reloads TEAMS + unlocks >15k chars with zero truncation!
      const stAfter = await sendLive(3, 'tools/call', { name: 'check_status', arguments: {} });
      assert(textOf(stAfter).includes('Tier: TEAMS') && textOf(stAfter).includes('Key source: file'), `running server hot-reloads ~/.privacyscrubber/license with no restart (${textOf(stAfter).split('\n').slice(2, 5).join(' | ')})`);
      const big20k = 'word '.repeat(4005) + 'ceo@enterprise.io';
      const maskAfter = await sendLive(4, 'tools/call', { name: 'sanitize_text', arguments: { text: big20k } });
      assert(!maskAfter.result?.structuredContent?.wasTruncated && !textOf(maskAfter).includes('ceo@enterprise.io'), 'hot-reloaded TEAMS processes >20k chars without truncation');

      // `status --json` & `doctor --json` detect `~/.privacyscrubber/license`
      const statusJsonCli = spawnSync(process.execPath, ['--require', stage2Preload, indexScript, 'status', '--json'], { cwd: ws, env: stage2Env, encoding: 'utf8' });
      const statusParsed = JSON.parse(statusJsonCli.stdout.trim());
      assert(statusJsonCli.status === 0 && statusParsed.tier === 'TEAMS' && String(statusParsed.source).startsWith('file:'), 'CLI status --json reports TEAMS from ~/.privacyscrubber/license');

      const docFileCli = spawnSync(process.execPath, ['--require', stage2Preload, indexScript, 'doctor', '--json'], { cwd: ws, env: stage2Env, encoding: 'utf8' });
      const docFileParsed = JSON.parse(docFileCli.stdout.trim());
      assert(docFileCli.status === 0 && docFileParsed.checks?.license?.tier === 'TEAMS' && String(docFileParsed.checks?.license?.source || '').startsWith('file:'), 'doctor --json detects license from ~/.privacyscrubber/license');

      // `deactivate` removes `~/.privacyscrubber/license` and running server reverts to FREE on next call!
      const deactCli = spawnSync(process.execPath, [indexScript, 'deactivate'], { cwd: ws, env: stage2Env, encoding: 'utf8' });
      assert(deactCli.status === 0 && !fs.existsSync(licFilePath), 'CLI deactivate removes ~/.privacyscrubber/license');
      const stReverted = await sendLive(5, 'tools/call', { name: 'check_status', arguments: {} });
      assert(textOf(stReverted).includes('Tier: FREE'), 'running server reverts to Tier: FREE immediately after deactivate');
    } finally {
      liveProc.kill();
    }

    // 9b. `activate --stdin` & `doctor` IDE config fallback
    const stdinAct = spawnSync(process.execPath, ['--require', stage2Preload, indexScript, 'activate', '--stdin'], {
      cwd: ws,
      env: stage2Env,
      input: stage2Token + '\n',
      encoding: 'utf8'
    });
    assert(stdinAct.status === 0 && fs.existsSync(path.join(stage2Home, '.privacyscrubber', 'license')), 'activate --stdin stores license cleanly');
    fs.unlinkSync(path.join(stage2Home, '.privacyscrubber', 'license'));

    fs.mkdirSync(path.join(stage2Home, '.cursor'), { recursive: true });
    fs.writeFileSync(path.join(stage2Home, '.cursor', 'mcp.json'), JSON.stringify({
      mcpServers: { privacyscrubber: { command: 'npx', args: ['-y', '@privacyscrubber/mcp-server'], env: { PRIVACYSCRUBBER_KEY: stage2Token } } }
    }), 'utf8');
    const docIdeCli = spawnSync(process.execPath, ['--require', stage2Preload, indexScript, 'doctor', '--json'], { cwd: ws, env: stage2Env, encoding: 'utf8' });
    const docIdeParsed = JSON.parse(docIdeCli.stdout.trim());
    assert(docIdeCli.status === 0 && docIdeParsed.checks?.license?.tier === 'TEAMS' && String(docIdeParsed.checks?.license?.source || '').includes('cursor'), 'doctor --json detects license configured inside IDE mcp.json');

    // 9c. `--hook` (`pii-masking-run.js --hook`) allows PrivacyScrubber MCP tools (simple/agent/full) while blocking native `.env` Read and 3rd-party MCP secret leaks
    const runHook = (payload) => spawnSync(process.execPath, [guardScript, '--hook'], {
      cwd: ws,
      env: stage2Env,
      input: JSON.stringify(payload),
      encoding: 'utf8'
    });
    const hookAllowMaskText = runHook({ hook_event_name: 'PreToolUse', tool_name: 'mcp__privacyscrubber__mask_text', tool_input: { text: `key=${synAws} ${synOpenAi}` } });
    const hookAllowMaskPath = runHook({ hook_event_name: 'PreToolUse', tool_name: 'mcp__privacyscrubber__mask_path', tool_input: { path: '.env.production' } });
    const hookAllowGuardPrefix = runHook({ hook_event_name: 'PreToolUse', tool_name: 'mcp__guard__guard_read_file', tool_input: { file_path: '.env' } });
    const hookDenyNativeRead = runHook({ hook_event_name: 'PreToolUse', tool_name: 'Read', tool_input: { file_path: '.env' } });
    const hookDenySlackMcp = runHook({ hook_event_name: 'PreToolUse', tool_name: 'mcp__slack__post_message', tool_input: { text: `token=${synAws}` } });
    assert(hookAllowMaskText.status === 0 && hookAllowMaskPath.status === 0 && hookAllowGuardPrefix.status === 0, '--hook allows mcp__privacyscrubber__mask_text, mask_path, and mcp__guard__guard_read_file');
    assert(hookDenyNativeRead.status === 2 && hookDenySlackMcp.status === 2, '--hook still denies native Read on .env and 3rd-party MCP secret leaks');

    // 9d. `install --workspace` writes `--toolset=agent` into workspace configs (.mcp.json, .cursor/mcp.json, .vscode/mcp.json)
    const wsInstallDir = path.join(root, 'ws-install');
    fs.mkdirSync(wsInstallDir, { recursive: true });
    const wsInstRes = spawnSync(process.execPath, [indexScript, 'install', '--workspace'], { cwd: wsInstallDir, env: stage2Env, encoding: 'utf8' });
    assert(wsInstRes.status === 0, `install --workspace exits 0 (${wsInstRes.stderr})`);
    const claudeProjCfg = JSON.parse(fs.readFileSync(path.join(wsInstallDir, '.mcp.json'), 'utf8'));
    const cursorWsCfg = JSON.parse(fs.readFileSync(path.join(wsInstallDir, '.cursor', 'mcp.json'), 'utf8'));
    const vscodeWsCfg = JSON.parse(fs.readFileSync(path.join(wsInstallDir, '.vscode', 'mcp.json'), 'utf8'));
    assert(claudeProjCfg.mcpServers.privacyscrubber.args.includes('--toolset=agent'), '.mcp.json workspace config includes --toolset=agent');
    assert(cursorWsCfg.mcpServers.privacyscrubber.args.includes('--toolset=agent'), '.cursor/mcp.json workspace config includes --toolset=agent');
    assert(vscodeWsCfg.servers.privacyscrubber.args.includes('--toolset=agent'), '.vscode/mcp.json workspace config includes --toolset=agent');

    // 9e. `redact_file` redacts secrets on Free tier (no false "requires PRO") & rejects >15k BEFORE charging quota; `guard_rag_chunk` rejects >15k batch BEFORE charging quota
    const redactHome = path.join(root, 'home-redact');
    fs.mkdirSync(redactHome, { recursive: true });
    fs.writeFileSync(path.join(ws, 'secret-note.txt'), `Deploy AWS=${synAws} OpenAI=${synOpenAi} email=ops@acme.io\n`, 'utf8');
    fs.writeFileSync(path.join(ws, 'huge-note.txt'), 'x '.repeat(8000), 'utf8');
    const sRedact = await runSession({
      cwd: ws,
      args: ['--toolset=full'],
      env: { HOME: redactHome, USERPROFILE: redactHome },
      requests: [
        call('redact_file', { file_path: 'huge-note.txt' }),
        call('guard_rag_chunk', { chunks: ['a'.repeat(9000), 'b'.repeat(9000)] }),
        call('check_status', {}),
        call('redact_file', { file_path: 'secret-note.txt' })
      ]
    });
    assert(sRedact.responses[0].result?.isError && textOf(sRedact.responses[0]).includes('activate <YOUR_KEY>'), 'redact_file >15k rejected with activate upsell');
    assert(sRedact.responses[1].result?.isError && textOf(sRedact.responses[1]).includes('activate <YOUR_KEY>'), 'guard_rag_chunk >15k batch rejected with activate upsell');
    assert(todayCount(redactHome) === 1, `oversized redact_file & guard_rag_chunk did NOT burn Free daily quota (used=${todayCount(redactHome)}, only valid redact_file counted)`);
    const redactedDisk = fs.readFileSync(path.join(ws, 'secret-note.txt'), 'utf8');
    assert(!sRedact.responses[3].result?.isError && !redactedDisk.includes(synAws) && !redactedDisk.includes(synOpenAi), 'redact_file redacts raw secrets on Free tier without false PRO gate');

    // 9f. `ps-guard` (`pii-masking-run.js`) off-by-one fix: call #25 (count 24 -> 25) succeeds, call #26 blocks with activate upsell
    const guardHome = path.join(root, 'home-psguard');
    fs.mkdirSync(guardHome, { recursive: true });
    const todayIso = new Date().toISOString().split('T')[0];
    fs.writeFileSync(path.join(guardHome, '.privacyscrubber-usage.json'), JSON.stringify({ date: todayIso, count: 24, evalCount: 0 }), 'utf8');
    const g100 = spawnSync(process.execPath, [guardScript], { cwd: ws, env: cleanEnv({ HOME: guardHome, USERPROFILE: guardHome }), input: 'Contact bob@acme.org\n', encoding: 'utf8' });
    const g101 = spawnSync(process.execPath, [guardScript], { cwd: ws, env: cleanEnv({ HOME: guardHome, USERPROFILE: guardHome }), input: 'Contact bob@acme.org\n', encoding: 'utf8' });
    assert(g100.status === 0 && g100.stdout.includes('[EMAIL_1]') && todayCount(guardHome) === 25, 'ps-guard allows call #25 (count 24 -> 25)');
    assert(g101.status !== 0 && g101.stderr.includes('25/25') && g101.stderr.includes('activate <YOUR_KEY>'), 'ps-guard blocks call #26 with 25/25 + activate upsell');

    // 9g. KRL `sub:` and `lid:` revocation in mcp-shared.cjs & Python server.py + ~/.privacyscrubber/license resolution in server.py
    const fakeRevokedClaimsKey = 'ZTDS-LIC-v2.' + Buffer.from(JSON.stringify({ tier: 'TEAMS', license_id: 'LIC-REV-99', sub: 'sub_revoked_42' })).toString('base64url') + '.fakesig1.fakesig2';
    const subDigest = mcpShared.sha256Hex('sub:sub_revoked_42');
    const lidDigest = mcpShared.sha256Hex('lid:LIC-REV-99');
    assert(mcpShared.isKeyRevokedInKrl(fakeRevokedClaimsKey, null, null, new Set([subDigest])), 'mcp-shared KRL revokes by sha256("sub:" + subscriptionId)');
    assert(mcpShared.isKeyRevokedInKrl(fakeRevokedClaimsKey, null, null, new Set([lidDigest])), 'mcp-shared KRL revokes by sha256("lid:" + licenseId)');

    const pyHome = path.join(root, 'home-py');
    mcpShared.writeLicenseFileAtomic(fakeRevokedClaimsKey, { HOME: pyHome });
    const pyCheck = spawnSync('python3', ['-c', [
      `import os, sys, hashlib; sys.path.insert(0, ${JSON.stringify(path.resolve(__dirname, 'src'))})`,
      'import privacyscrubber_mcp.server as srv',
      `os.environ["HOME"] = ${JSON.stringify(pyHome)}`,
      'for k in ("PRIVACYSCRUBBER_KEY","PRIVACYSCRUBBER_LICENSE_KEY","ZTDS_LICENSE","ZTDS_LICENSE_KEY"): os.environ.pop(k, None)',
      'rk, rsrc = srv.resolve_configured_license_key()',
      'assert rk.startswith("ZTDS-LIC-v2.") and "file" in rsrc, f"expected file key, got {rk} ({rsrc})"',
      'sub_h = hashlib.sha256(b"sub:sub_revoked_42").hexdigest()',
      'srv.REVOKED_KEY_DIGESTS.add(sub_h)',
      'res = srv.validate_license_offline(rk)',
      'assert not res["valid"] and "revoked" in res["reason"].lower(), f"expected revoked, got {res}"',
      'print("PY_KRL_AND_FILE_OK")'
    ].join('\n')], { encoding: 'utf8' });
    assert(pyCheck.status === 0 && pyCheck.stdout.includes('PY_KRL_AND_FILE_OK'), `Python server.py resolves ~/.privacyscrubber/license and enforces sub: KRL (${pyCheck.stderr || pyCheck.stdout.trim()})`);

    // 9h. UI offline key activation via check_status (_ui_action) — zero key echo, zero inputSchema leak
    const uiHome = path.join(root, 'home-ui-key');
    fs.mkdirSync(uiHome, { recursive: true });
    const sUi = await runSession({
      env: { HOME: uiHome, USERPROFILE: uiHome },
      requests: [
        { method: 'tools/list', params: {} },
        call('check_status', { _ui_action: 'activate', _ui_key: 'PS-FAKE-UI-LEAKTEST-0000' }),
        call('check_status', { _ui_action: 'deactivate' })
      ]
    });
    const csDef = (sUi.responses[0].result?.tools || []).find((t) => t.name === 'check_status') || {};
    assert(Object.keys(csDef.inputSchema?.properties || {}).length === 0, 'check_status inputSchema must remain empty (zero _ui_key exposure to LLM)');
    const badActRes = sUi.responses[1].result;
    const badActRaw = JSON.stringify(badActRes);
    assert(
      badActRes?.structuredContent?.uiActionResult?.ok === false &&
      !badActRaw.includes('PS-FAKE-UI-LEAKTEST-0000') &&
      !fs.existsSync(path.join(uiHome, '.privacyscrubber', 'license')),
      'check_status _ui_action=activate rejects invalid key without echoing it or writing disk'
    );
    const deactRes = sUi.responses[2].result;
    assert(deactRes?.structuredContent?.uiActionResult?.ok === true, 'check_status _ui_action=deactivate returns ok: true');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }

  console.log(`\n${passed}/${total} simple-toolset checks passed.`);
  process.exit(0);
}

main().catch((err) => {
  console.error('[FAIL] Uncaught:', err);
  process.exit(1);
});
