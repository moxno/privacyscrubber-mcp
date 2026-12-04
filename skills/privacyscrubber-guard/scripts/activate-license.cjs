#!/usr/bin/env node
"use strict";

const fs = require("fs");
const os = require("os");
const path = require("path");

const REPO_ROOT = path.resolve(__dirname, "..", "..", "..");
const MAX_KEY_LENGTH = 16384;

function loadLicenseManager() {
  const candidates = [
    path.join(REPO_ROOT, "ps-license-manager.cjs"),
    path.join(REPO_ROOT, "ps-license-manager.js"),
  ];
  for (const p of candidates) {
    if (fs.existsSync(p)) {
      const st = fs.lstatSync(p);
      if (st.isSymbolicLink() || !st.isFile()) {
        throw new Error(`Refusing to load non-regular license verifier at ${p}`);
      }
      return require(p);
    }
  }
  return null;
}

function assertNoSymlinkPath(targetPath) {
  const parentDir = path.dirname(targetPath);
  fs.mkdirSync(parentDir, { recursive: true, mode: 0o700 });
  const parentStat = fs.lstatSync(parentDir);
  if (parentStat.isSymbolicLink() || !parentStat.isDirectory()) {
    throw new Error(`Security block: parent directory '${parentDir}' must not be a symlink.`);
  }
  if (fs.existsSync(targetPath)) {
    const fileStat = fs.lstatSync(targetPath);
    if (fileStat.isSymbolicLink() || !fileStat.isFile()) {
      throw new Error(`Security block: destination '${targetPath}' must not be a symlink.`);
    }
  }
}

function writeKeyFile(targetPath, key) {
  assertNoSymlinkPath(targetPath);
  const tmpPath = `${targetPath}.tmp.${process.pid}.${Date.now()}`;
  fs.writeFileSync(tmpPath, key + "\n", { encoding: "utf8", mode: 0o600, flag: "wx" });
  try {
    fs.chmodSync(tmpPath, 0o600);
  } catch (_e) {}
  fs.renameSync(tmpPath, targetPath);
  try {
    fs.chmodSync(targetPath, 0o600);
  } catch (_e) {}
}

function main() {
  const rawArg = (process.argv[2] || process.env.PRIVACYSCRUBBER_KEY || "").trim();
  if (!rawArg || rawArg === "-h" || rawArg === "--help") {
    console.error("Usage: node skills/privacyscrubber-guard/scripts/activate-license.cjs <PRIVACYSCRUBBER_LICENSE_KEY>");
    process.exit(rawArg ? 0 : 1);
  }

  if (rawArg.length > MAX_KEY_LENGTH || /[\r\n\0]/.test(rawArg)) {
    console.error(`[PrivacyScrubber] Invalid license key: exceeds ${MAX_KEY_LENGTH} chars or contains control characters.`);
    process.exit(1);
  }

  let LicenseManager;
  try {
    LicenseManager = loadLicenseManager();
  } catch (err) {
    console.error(`[PrivacyScrubber] ${err.message}`);
    process.exit(1);
  }
  if (!LicenseManager || typeof LicenseManager.validate !== "function") {
    console.error("[PrivacyScrubber] Offline cryptographic verifier unavailable; refusing unverified key write.");
    process.exit(1);
  }

  const check = LicenseManager.validate(rawArg);
  if (!check || !check.valid) {
    console.error(`[PrivacyScrubber] Invalid license key: ${(check && check.reason) || "signature check failed"}`);
    process.exit(1);
  }
  const sigSuite = rawArg.startsWith("ZTDS-LIC-v2.")
    ? "Hybrid Ed25519 + ML-DSA-87 (FIPS 204)"
    : (rawArg.startsWith("ZTDS-LIC-v1.") ? "Ed25519" : (rawArg.startsWith("PS-JWT1.") ? "RS256 JWT" : "HMAC-SHA256 V2"));
  console.log(`[PrivacyScrubber] Verified ${sigSuite} license offline (tier: ${check.tier || "PRO"}).`);

  const homeDir = (process.env.HOME && process.env.HOME.trim()) ? process.env.HOME.trim() : os.homedir();
  const canonicalPath = path.join(homeDir, ".privacyscrubber", "license");
  const legacyPath = path.join(homeDir, ".privacyscrubber", "license.key");
  const targets = [canonicalPath];
  if (process.env.PLUGIN_DATA) {
    targets.unshift(path.join(process.env.PLUGIN_DATA, "license.key"));
  }

  for (const target of targets) {
    try {
      writeKeyFile(target, rawArg);
    } catch (err) {
      console.error(`[PrivacyScrubber] ${err.message}`);
      process.exit(1);
    }
  }
  if (fs.existsSync(legacyPath)) {
    try {
      const lst = fs.lstatSync(legacyPath);
      if (!lst.isSymbolicLink() && lst.isFile()) fs.unlinkSync(legacyPath);
    } catch (_e) {}
  }

  console.log(`[PrivacyScrubber] Saved license locally (${targets.length} location(s), mode 0600: ${canonicalPath}).`);
  console.log("[PrivacyScrubber] Zero external verification calls were made. Running MCP & SDK processes hot-reload automatically.");
}

main();
