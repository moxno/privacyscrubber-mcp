"""
Zero-Trust Data Sanitization (ZTDS) MCP Server Python Launcher & Offline License Verifier.
Delegates all MCP stdio & CLI operations to the Node.js 20+ ZTDS engine (0 network egress).
"""

import base64
import hashlib
import json
import os
import re
import shutil
import stat
import subprocess
import sys
import time
from datetime import datetime, timezone

VERSION = "2.5.11"
LICENSE_FILE_MAX_BYTES = 16384

PRO_ELIGIBLE_TIERS = {
    "PRO",
    "TEAMS",
    "SDK",
    "SDK_INTERNAL",
    "SDK_OEM",
    "ENTERPRISE",
    "ENTERPRISE_AIRGAP",
    "ENTERPRISE_AIRGAPPED",
    "GLOBAL_SITE",
    "OEM",
}

PUBLIC_KEY_N = int(
    "21317979104050344678233452423803986868842680501941538057759536089609908024281729"
    "76055692218881056554120132199037463721277614885719055319238960836499075493799125"
    "46081097271127344477048548827869468055470311425308655044309686287603114941291549"
    "50865158735816268612258108296781892583171421605668998979064782378729322077179022"
    "58188497624270616932354045628652642074243486855986621171634713368142939547725670"
    "57462769626073125749596420659294621141492960668125275058376082127308747049153521"
    "19747022918247963886630350365119206627670591400728523813746184290857872958847087"
    "691236909900501703203494160206941648263514117706558791691"
)
PUBLIC_KEY_E = 65537

ZTDS_EVAL_PUB_RAW = base64.b64decode("MCowBQYDK2VwAyEA4aQfaGa+ZbbAGWDjKBblHpO71vEqQaDsUG8FPhtYBJU=")[12:]
ZTDS_COMM_PUB_RAW = base64.b64decode("MCowBQYDK2VwAyEAg3N98ZgL4Uqbu0PmqvG8KN8vUicYkgKfUNVgwlLObr4=")[12:]

REVOKED_KEY_DIGESTS = {
    "33ca3f758f52a555642aee82a4c60524edb11a288385e6aad69dfe862bf4e785",
    "4320427aaa45eac645aff413113c4ea92713b1045a74f92992f000bf92cca27b",
    "12cb51d8ec1724dfe400fd5e6ebc01d2be3f108534002730ac4f8d76740ac872",
    "1d60277975973d904679cfb6fc206fa577761f7ff51107ff1d783b5046262d37",
    "33f88c0a3742a844c9df5147efeb07915b5e495c9245a68c0b4c81abfdf001a0",
    "b47998aa7730c296b7d96c713694b31f02d1926a86c71014f5c8a305a23eecc6",
    "8607836eda711003b0834e114cca4310456c81fc2e0845c3069cd50d2de17c70",
    "ef5d7ca8a7da606fb145b4b6849bec41c9b541137a38b07a42a4f4c310721f58",
    "b5cafa90a33019ab23b6685691348ce9173d168f613febb100b115061f5fd950",
    "167256cb0d0eb4e47ffd66e43c756fe985ccdd4231893b6627d8fe97f28aee6b",
    "adc54c86555a7aebee398fcd751e04ab431be6ba046d1f53e64c13fadfb21c61",
    "f51bddc3b3a4686c3d3bf6b51b35078743370a4063bf92818c46a0cb6d5e9f9e",
    "07df95ed298f165adf1cff12ab6b1858de61cd0862e92b2180674389b20cc707",
    "ee932ece77a211c832223703a9b3ed87a55d5345b89151bdac5fd111286dc5eb",
    "8b7e7964c99dec4038e63328c08b748f4826dc3e240a990485faf301870b3572",
    "9ce8b915c87a082df94c59bbaef27fdf1b3975277ef0d290044b03ed5dbd6f0e",
    "63f3d1c2dff479738929b25fb34f99ff8ce0275c0b2a5d61479d67bb94954012",
}

LEGACY_V2_AUTHORIZED_DIGESTS = {
    "08b2f00b986f8a6f", "0e468718fe2ec4f1", "0ef706d78bddc40d", "2ffb020a917dbf75",
    "324da3c400d4d055", "3266c0575236228d", "3bf367a71edc529c", "3d3a30316cbbf889",
    "41cdab2137f731d4", "76cb5fac65c3873e", "82021af57badaf81", "8e84c42e3ac06a2e",
    "b12aa0b0a415f2f0", "b13926cd9a1daaf8", "b50755ab00515f60", "d081fa3722dfc8e7",
    "dfa6657df6e97c07", "ee2898ec1c822ab0", "f469d1d27ab39850",
}

LEGACY_V1_AUTHORIZED_DIGESTS = {
    "033118eca25e1f0c", "c3251508aef9d4ce", "f078bd0a2e1a6ce7", "40e104ad8620ec34",
    "81b0b4e0fdc8ad57", "9b390c563f5d6c1c", "17829c87d7d2e575", "fe79bb0625cb75ed",
    "58c0c27fe81b2251", "f039a411120fe019", "c07b1ea2c5246e44", "6cbccb5e2591a2f7",
    "149c3dbb47345ea8", "8474e2986de5244f", "7dba47e2cf58a004", "32398d7ebba8db89",
    "3e65b19748916adf", "c5a8de7ac2ae39f2", "0d0a6ca3021d8317", "87dc0bcfd7c50fa0",
    "2f1ec5835a7f2a51", "c19b0962f867be07", "5d1c28e9c5758f0a", "d95003a03d876c36",
    "a4060cb422996a6b", "17ec17bac5fc6ddb", "342e47b25b118f04", "a05dfd96f8884bef",
    "543b792e8465a08a", "6b9ffdf2ebae06bc", "299145ec9e3f3835", "7ff08a029a19d2de",
    "e82831a5ed724446", "1331c258c9292003", "d906370417362548", "d384983621377b3d",
    "18676f4e63287b72", "d6ecf9ee1b74bdf1", "dfbba32b1f7eb031", "0efd34f217d5d106",
    "1291d62c2d3f654f", "dc82fa4ece79a0c4", "fd69afce91ae2f2d", "06199e3e14b0b7e1",
    "fe9614b29990fd12", "733c5ebc9e388c91", "62224c92ea1ba800", "3b17fbad9a9ca3e8",
    "5f4c7ca6e190d211", "2fc910c30b5f5d3c", "70219c3d2fa08ff9", "62aaaf450951724b",
    "f4feccb2c40d841e", "58f537c6ef96db50", "8a29ea6a33d6bcbb", "a8568891bd64a5a5",
    "471a53362894f880", "10b7f510b0aa4877", "8557856b895812d0", "8e1df567c0f3d526",
    "dbe1352e2e06b973", "cfe97f0f04d6b128", "fe1168511e01c0bd", "3649f30e0c7cd06c",
    "c54ee8e116736f7b", "a9a76e64033ed774", "2848e62fce3f0dee", "62bf2e7d732015cd",
    "7304a6b67f6e1839", "5b02b51538334178", "6ef654721133f8b4", "be0ea571813ad178",
    "77f440674c15b1f3", "825fd56cf05f6d87", "5b310ca4c8f8ed1a", "437bc07f526c08b1",
    "b36e458b9ca9a930", "8f3100e184cffbcf", "92da29485fb0160c", "ae0030a642ab5099",
    "e82d3f1d95042ae4", "4f5696075e5653fc", "e988d84aded3d410", "abfd62e9f034b4e3",
    "96a93ebe9a7ab6ff", "8aac0699e0f135da", "0dfd9092d740c1e8", "0bb733665a60a20e",
    "ceba350823df294b", "e0c8748ad398a1e3", "b683fea197b6dd88", "698445ff5eea98e9",
    "77fb6be562d3d274", "4e09492d25fb400e", "d17cf4f0aa365482", "6a0edc9880e22ec9",
    "741cd6ce8160573b", "7b559fed4d23b83b", "e18a79867eb41311", "35bcc49e7fc4f80d",
    "be9134977b7b5714", "09f4f5d7aea73dfe", "90ca95dddb3dcefd", "0dba82f13b8e2248",
    "4f00f39f37575653", "c4fcc01f14aabbf6", "395b9988eb49b43c", "a61858277fe0db0c",
    "51f06c70edfd4eb3", "ce2cef8376ce68da", "9d6792c2f94e04c6", "8b321755ac4aacf7",
    "308c995a0546a2c2", "eb77da57964d88a5", "f73cff5bea9751b4", "27840d5127bdaaa3",
    "74b1be944daf9bdc", "03083c627fe1ad98", "68708ff4675d1f14", "e1fd6e57098afdbb",
    "c861abbbfd704450", "7cf84731e9a8b192", "cc921c383221487d", "7195b2bb7421fbc7",
    "871e215aea574ea9", "6eeb02277770dcdc", "5614e6a11af71aa4", "1110ce064066a1dc",
    "8c943007e9b06483", "a547c2209f2c0afb", "37bbbfb6a58cd680", "336e57d57f635a83",
    "e058b2590b1eb3ca", "0e662e769d8caeaa", "20d243936731f627", "0df87a59a2c95a18",
    "7281803e54a57e52", "d424520ba16ad7e6", "0963abc2363e5edf", "6640005cd57baac6",
    "8f666fa48df4c90d", "13accf89e335bc1f", "d9b508271e18e7a4", "e7e6453e72368fa9",
    "a8b73a1b1656ab6f", "cc24e9384cdde704", "7631505e624f97ab", "c5425d689b107b7d",
    "78e9bfa542f00d58", "14e6c2339528dc68", "e36c208b044452be", "c30c57e7d40fd7e0",
    "259b962e916a5136", "7aab5607bcdee5e4", "89c38816af32fe87", "1e9bb539b27f42f7",
    "58ff9fe2ac70dda2", "e28e14e8b029a5f1", "7c60e20d8f6fff9d", "51f24bd12c0945bf",
    "72d8f1fb348e55f4", "bcb2a22c9273c230", "af63fbd2963cc4d5", "dcc26d17dc198cf1",
    "7a3228d54f08fbb6", "5f7cf8a64a95345f", "308146d185670bdf", "6b8f5a03111f0241",
}

LICENSE_ENV_NAMES = (
    "PRIVACYSCRUBBER_KEY",
    "PRIVACYSCRUBBER_LICENSE_KEY",
    "ZTDS_LICENSE",
    "ZTDS_LICENSE_KEY",
)

_LICENSE_FILE_CACHE = {}

# Pure-Python RFC 8032 Ed25519 signature verification (stdlib only)
_ED_Q = 2**255 - 19
_ED_L = 2**252 + 27742317777372353535851937790883648493
_ED_D = (-121665 * pow(121666, _ED_Q - 2, _ED_Q)) % _ED_Q
_ED_I = pow(2, (_ED_Q - 1) // 4, _ED_Q)


def _ed_xrecover(y: int) -> int:
    xx = (y * y - 1) * pow(_ED_D * y * y + 1, _ED_Q - 2, _ED_Q) % _ED_Q
    x = pow(xx, (_ED_Q + 3) // 8, _ED_Q)
    if (x * x - xx) % _ED_Q != 0:
        x = (x * _ED_I) % _ED_Q
    return _ED_Q - x if x % 2 != 0 else x


_ED_BY = (4 * pow(5, _ED_Q - 2, _ED_Q)) % _ED_Q
_ED_BX = _ed_xrecover(_ED_BY)
_ED_B = (_ED_BX % _ED_Q, _ED_BY % _ED_Q, 1, (_ED_BX * _ED_BY) % _ED_Q)
_ED_ID = (0, 1, 1, 0)


def _ed_add(p, q):
    x1, y1, z1, t1 = p
    x2, y2, z2, t2 = q
    a = ((y1 - x1) * (y2 - x2)) % _ED_Q
    b = ((y1 + x1) * (y2 + x2)) % _ED_Q
    c = (2 * _ED_D * t1 * t2) % _ED_Q
    d = (2 * z1 * z2) % _ED_Q
    e, f, g, h = (b - a) % _ED_Q, (d - c) % _ED_Q, (d + c) % _ED_Q, (b + a) % _ED_Q
    return ((e * f) % _ED_Q, (g * h) % _ED_Q, (f * g) % _ED_Q, (e * h) % _ED_Q)


def _ed_scalarmult(p, e: int):
    res, addend = _ED_ID, p
    while e > 0:
        if e & 1:
            res = _ed_add(res, addend)
        addend = _ed_add(addend, addend)
        e >>= 1
    return res


def _ed_encodepoint(p) -> bytes:
    x, y, z, _ = p
    zi = pow(z, _ED_Q - 2, _ED_Q)
    xp, yp = (x * zi) % _ED_Q, (y * zi) % _ED_Q
    out = bytearray(yp.to_bytes(32, "little"))
    out[31] |= (xp & 1) << 7
    return bytes(out)


def _ed_decodepoint(s: bytes):
    if len(s) != 32:
        return None
    yb = bytearray(s)
    sign = (yb[31] >> 7) & 1
    yb[31] &= 0x7F
    y = int.from_bytes(yb, "little")
    if y >= _ED_Q:
        return None
    xx = (y * y - 1) * pow(_ED_D * y * y + 1, _ED_Q - 2, _ED_Q) % _ED_Q
    if xx == 0:
        return None if sign else (0, y, 1, 0)
    x = pow(xx, (_ED_Q + 3) // 8, _ED_Q)
    if (x * x - xx) % _ED_Q != 0:
        x = (x * _ED_I) % _ED_Q
    if (x * x - xx) % _ED_Q != 0:
        return None
    if (x & 1) != sign:
        x = _ED_Q - x
    return (x, y, 1, (x * y) % _ED_Q)


def _ed25519_verify(msg: bytes, sig: bytes, pub: bytes) -> bool:
    if len(sig) != 64 or len(pub) != 32:
        return False
    r_pt, a_pt = _ed_decodepoint(sig[:32]), _ed_decodepoint(pub)
    if r_pt is None or a_pt is None:
        return False
    s = int.from_bytes(sig[32:], "little")
    if s < 0 or s >= _ED_L:
        return False
    h = int.from_bytes(hashlib.sha512(sig[:32] + pub + msg).digest(), "little") % _ED_L
    return _ed_encodepoint(_ed_scalarmult(_ED_B, s)) == _ed_encodepoint(_ed_add(r_pt, _ed_scalarmult(a_pt, h)))


def _canonicalize_json(val):
    if isinstance(val, dict):
        return {k: _canonicalize_json(val[k]) for k in sorted(val.keys())}
    if isinstance(val, list):
        return [_canonicalize_json(v) for v in val]
    return val


def _b64url_decode(val: str) -> bytes:
    return base64.urlsafe_b64decode(val + "=" * ((4 - len(val) % 4) % 4))


def _canonical_profile_slug(name: str) -> str:
    lower = str(name or "general").strip().lower()
    if not lower or lower in ("universal", "baseline", "general"):
        return "general"
    if lower == "dev_secrets":
        return "dev"
    if lower == "privilege":
        return "legal"
    if lower == "social-media":
        return "marketing"
    return lower


def _sha256_hex(val: str) -> str:
    return hashlib.sha256(val.encode("utf-8", errors="replace")).hexdigest()


def _is_claims_revoked(lic_id, sub_id) -> bool:
    if isinstance(lic_id, str) and lic_id.strip():
        if _sha256_hex("lid:" + lic_id.strip()) in REVOKED_KEY_DIGESTS:
            return True
    if isinstance(sub_id, str) and sub_id.strip():
        if _sha256_hex("sub:" + sub_id.strip()) in REVOKED_KEY_DIGESTS:
            return True
    return False


def _read_secret_file_cached(file_path: str) -> str:
    if not file_path:
        return ""
    try:
        lst = os.lstat(file_path)
    except OSError:
        _LICENSE_FILE_CACHE.pop(file_path, None)
        return ""
    if stat.S_ISLNK(lst.st_mode) or not stat.S_ISREG(lst.st_mode) or lst.st_size <= 0 or lst.st_size > LICENSE_FILE_MAX_BYTES:
        _LICENSE_FILE_CACHE.pop(file_path, None)
        return ""
    cached = _LICENSE_FILE_CACHE.get(file_path)
    if cached and cached[0] == lst.st_mtime_ns and cached[1] == lst.st_size:
        return cached[2]
    flags = os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0)
    fd = -1
    try:
        fd = os.open(file_path, flags)
        fst = os.fstat(fd)
        if not stat.S_ISREG(fst.st_mode) or fst.st_size <= 0 or fst.st_size > LICENSE_FILE_MAX_BYTES:
            _LICENSE_FILE_CACHE.pop(file_path, None)
            return ""
        raw = os.read(fd, fst.st_size).decode("utf-8", errors="replace").strip().strip("\"'").strip()
        if not raw or any(ch in raw for ch in ("\r", "\n", "\x00")):
            _LICENSE_FILE_CACHE.pop(file_path, None)
            return ""
        _LICENSE_FILE_CACHE[file_path] = (lst.st_mtime_ns, lst.st_size, raw)
        return raw
    except OSError:
        _LICENSE_FILE_CACHE.pop(file_path, None)
        return ""
    finally:
        if fd != -1:
            try:
                os.close(fd)
            except OSError:
                pass


def resolve_configured_license_key(options: dict = None, env: dict = None) -> tuple:
    opts = options if isinstance(options, dict) else {}
    if opts.get("forceFree") is True:
        return ("", "explicit_free")
    if "licenseKey" in opts and opts["licenseKey"] is not None:
        val = str(opts["licenseKey"]).strip().strip("\"'").strip()
        return (val, "explicit" if val else "explicit_free")
    e = env if env is not None else os.environ
    for name in LICENSE_ENV_NAMES:
        raw = (e.get(name) or "").strip()
        if raw:
            return (raw.strip("\"'").strip(), f"env:{name}")
    candidates = []
    plugin_data = (e.get("PLUGIN_DATA") or "").strip()
    if plugin_data:
        candidates.append(os.path.abspath(os.path.join(plugin_data, "license.key")))
    home = (e.get("HOME") or "").strip() or (e.get("USERPROFILE") or "").strip() or os.path.expanduser("~")
    if home and home != "~":
        candidates.append(os.path.abspath(os.path.join(home, ".privacyscrubber", "license")))
        candidates.append(os.path.abspath(os.path.join(home, ".privacyscrubber", "license.key")))
    for fp in candidates:
        val = _read_secret_file_cached(fp)
        if val:
            return (val, f"file:{fp}")
    return ("", "none")


def _node_major_version(node_bin: str):
    try:
        out = subprocess.check_output([node_bin, "-p", "process.versions.node"], timeout=3, stderr=subprocess.DEVNULL)
        return int(out.decode("utf-8", errors="replace").strip().lstrip("v").split(".", 1)[0])
    except Exception:
        return None


def _resolve_node_binary(min_major: int = 20, return_diag: bool = False):
    env_node = (os.environ.get("PRIVACYSCRUBBER_NODE") or "").strip()
    if env_node:
        if os.path.isfile(env_node) and os.access(env_node, os.X_OK):
            major = _node_major_version(env_node)
            if major is not None and major >= min_major:
                return (env_node, f"PRIVACYSCRUBBER_NODE={env_node} (Node {major})") if return_diag else env_node
            diag = f"PRIVACYSCRUBBER_NODE={env_node!r} is Node {major or 'unknown'} (<{min_major})"
            return (None, diag) if return_diag else None
        diag = f"PRIVACYSCRUBBER_NODE={env_node!r} does not exist or is not executable"
        return (None, diag) if return_diag else None

    candidates = []
    which_node = shutil.which("node")
    if which_node:
        candidates.append(which_node)
    candidates.extend([
        "/opt/homebrew/bin/node",
        "/usr/local/bin/node",
        "/usr/bin/node",
        os.path.expanduser("~/.volta/bin/node"),
        os.path.expanduser("~/.local/share/fnm/aliases/default/bin/node"),
        os.path.expanduser("~/.fnm/aliases/default/bin/node"),
        os.path.expanduser("~/.asdf/shims/node"),
    ])
    nvm_base = os.path.expanduser("~/.nvm/versions/node")
    if os.path.isdir(nvm_base):
        try:
            for ver in sorted(os.listdir(nvm_base), key=lambda s: [int(p) if p.isdigit() else 0 for p in re.findall(r"\d+", s)], reverse=True):
                candidates.append(os.path.join(nvm_base, ver, "bin", "node"))
        except Exception:
            pass

    seen, too_old = set(), []
    for candidate in candidates:
        if not candidate or candidate in seen:
            continue
        seen.add(candidate)
        if os.path.isfile(candidate) and os.access(candidate, os.X_OK):
            major = _node_major_version(candidate)
            if major is not None and major >= min_major:
                return (candidate, f"{candidate} (Node {major})") if return_diag else candidate
            if major is not None:
                too_old.append(f"{candidate} (Node {major})")

    diag = f"found {', '.join(too_old[:3])}, need Node >= {min_major}" if too_old else f"no Node >= {min_major} binary found in PATH, Homebrew, Volta, fnm, nvm, or /usr/local/bin"
    return (None, diag) if return_diag else None


def _parse_iso_ms(val: str):
    if not isinstance(val, str) or not val.strip():
        return None
    s = val.strip()
    if s.endswith("Z"):
        s = s[:-1] + "+00:00"
    try:
        dt = datetime.fromisoformat(s)
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return int(dt.timestamp() * 1000)
    except Exception:
        return None


def _fail(reason: str) -> dict:
    return {"valid": False, "is_pro": False, "is_eval": False, "tier": None, "allowed_profiles": None, "reason": reason}


def validate_license_offline(raw_key=None) -> dict:
    if raw_key is None:
        raw_key, _ = resolve_configured_license_key()
    if not raw_key or not isinstance(raw_key, str):
        return _fail("No license key")
    key = raw_key.strip().strip("\"'").strip()
    url_m = re.search(r"(?:[?&#](?:activate|restore|restore_key|pro_restore|team_restore|key|ps_pro)=)([^&#\s]+)", key, re.IGNORECASE)
    if url_m:
        try:
            from urllib.parse import unquote
            key = unquote(url_m.group(1)).strip()
        except Exception:
            key = url_m.group(1).strip()
    if not key:
        return _fail("No license key")

    if _sha256_hex(key) in REVOKED_KEY_DIGESTS or _sha256_hex(key.upper()) in REVOKED_KEY_DIGESTS:
        return _fail("License key revoked")

    now_ms = int(time.time() * 1000)

    # 1. ZTDS-LIC-v1 (Pure-Python Ed25519 Offline Verification)
    if key.startswith("ZTDS-LIC-v1."):
        parts = key.split(".")
        if len(parts) != 3 or parts[0] != "ZTDS-LIC-v1":
            return _fail("Invalid ZTDS format")
        try:
            payload = json.loads(_b64url_decode(parts[1]).decode("utf-8"))
            sig_bytes = _b64url_decode(parts[2])
            if not isinstance(payload, dict):
                return _fail("Invalid ZTDS payload")
            lic_id = payload.get("license_id")
            if not isinstance(lic_id, str) or not lic_id.strip() or "certificate_id" in payload:
                return _fail("Invalid ZTDS license payload domain")
            sub_id = payload.get("sub") or payload.get("subscription_id")
            if _is_claims_revoked(lic_id, sub_id):
                return _fail("License key revoked")
            suite_str = str(payload.get("crypto_suite") or "")
            if payload.get("token_version") == 2 or re.search(r"ML-DSA|FIPS\s*204", suite_str, re.IGNORECASE):
                return _fail("ZTDS-LIC-v1 downgrade rejected for hybrid PQC token")
            canon = json.dumps(_canonicalize_json(payload), separators=(",", ":"), ensure_ascii=False).encode("utf-8")
            matched = "comm" if _ed25519_verify(canon, sig_bytes, ZTDS_COMM_PUB_RAW) else ("eval" if _ed25519_verify(canon, sig_bytes, ZTDS_EVAL_PUB_RAW) else None)
            if not matched:
                return _fail("ZTDS signature invalid")
            exp_ms = _parse_iso_ms(payload.get("expires_at"))
            if exp_ms is None:
                return _fail("ZTDS license requires valid ISO expires_at")
            grace_days = payload.get("grace_period_days", 0)
            if not isinstance(grace_days, (int, float)) or isinstance(grace_days, bool) or grace_days < 0:
                grace_days = 0
            if now_ms > exp_ms + int(grace_days * 86400 * 1000):
                return _fail("ZTDS license expired")

            raw_tier = str(payload.get("tier") or "developer_eval").lower().strip()
            features = payload.get("features") if isinstance(payload.get("features"), dict) else {}
            has_spec = bool(features.get("specialized_profiles"))
            tier_map = {
                "developer_pro": "SDK", "sdk": "SDK", "developer": "SDK",
                "sdk_internal": "SDK_INTERNAL", "sdk_oem": "SDK_OEM",
                "teams": "TEAMS", "team": "TEAMS",
                "enterprise": "ENTERPRISE", "ent": "ENTERPRISE", "global_site": "ENTERPRISE",
                "enterprise_airgap": "ENTERPRISE_AIRGAP", "enterprise_airgapped": "ENTERPRISE_AIRGAP", "airgap": "ENTERPRISE_AIRGAP",
                "oem": "OEM", "pro": "PRO", "individual": "PRO",
            }
            mapped_tier = "EVAL" if (matched == "eval" or "eval" in raw_tier or payload.get("key_scope") == "eval" or not has_spec) else tier_map.get(raw_tier, "SDK")
            is_eval = mapped_tier == "EVAL"
            is_pro = not is_eval and mapped_tier in PRO_ELIGIBLE_TIERS
            allowed_profiles = None
            if not is_eval:
                raw_allowed = features.get("allowed_profiles")
                if isinstance(raw_allowed, list) and raw_allowed and not any(str(p).strip() in ("*", "all") for p in raw_allowed):
                    allowed_profiles = list(dict.fromkeys(_canonical_profile_slug(p) for p in raw_allowed if str(p).strip()))
            return {"valid": True, "is_pro": is_pro, "is_eval": is_eval, "tier": mapped_tier, "allowed_profiles": allowed_profiles, "reason": None}
        except Exception:
            return _fail("ZTDS validation failed")

    # 2. RS256 JWT (35d/370d rolling subscription & 7d pilot tokens)
    if key.startswith("eyJ") and len(key.split(".")) == 3:
        try:
            b64_h, b64_p, b64_s = key.split(".")
            header = json.loads(_b64url_decode(b64_h).decode("utf-8"))
            if not isinstance(header, dict) or header.get("alg") != "RS256":
                return _fail("JWT alg invalid")
            sig_int = int.from_bytes(_b64url_decode(b64_s), "big")
            if sig_int <= 0 or sig_int >= PUBLIC_KEY_N:
                return _fail("JWT signature invalid")
            m_int = pow(sig_int, PUBLIC_KEY_E, PUBLIC_KEY_N)
            n_hex_len = len(format(PUBLIC_KEY_N, "x"))
            if n_hex_len % 2 != 0:
                n_hex_len += 1
            em_hex = format(m_int, "x").rjust(n_hex_len, "0")
            expected_hash = _sha256_hex(b64_h + "." + b64_p)
            if not re.match(r"^0001(?:ff){8,}003031300d060960864801650304020105000420" + expected_hash + r"$", em_hex):
                return _fail("JWT signature mismatch")
            payload = json.loads(_b64url_decode(b64_p).decode("utf-8"))
            if _is_claims_revoked(payload.get("license_id") or payload.get("licenseId") or payload.get("jti"), payload.get("sub") or payload.get("subscription_id") or payload.get("subscriptionId")):
                return _fail("License key revoked")
            exp_sec = payload.get("exp")
            if not exp_sec or (now_ms / 1000.0) >= float(exp_sec):
                return _fail("JWT expired")
            tier = str(payload.get("tier") or "PRO").upper().strip()
            is_eval = tier in ("EVAL", "EVALUATION", "DEVELOPER_EVAL")
            is_pro = not is_eval and tier in PRO_ELIGIBLE_TIERS
            if not is_eval and not is_pro:
                return _fail("Unsupported JWT tier")
            allowed_profiles = None
            if not is_eval:
                features = payload.get("features")
                raw_allowed = (
                    payload.get("allowed_profiles")
                    or payload.get("allowedProfiles")
                    or (features.get("allowed_profiles") if isinstance(features, dict) else None)
                    or (features.get("allowedProfiles") if isinstance(features, dict) else None)
                )
                if isinstance(raw_allowed, list) and raw_allowed and not any(str(p).strip() in ("*", "all") for p in raw_allowed):
                    allowed_profiles = list(dict.fromkeys(_canonical_profile_slug(p) for p in raw_allowed if str(p).strip()))
            return {"valid": True, "is_pro": is_pro, "is_eval": is_eval, "tier": "EVAL" if is_eval else tier, "allowed_profiles": allowed_profiles, "reason": None}
        except Exception:
            return _fail("JWT validation failed")

    # 3. Delegate PS-* and ZTDS-LIC-v2 (Hybrid Ed25519 + ML-DSA-87) to ps-license-manager.cjs
    upper_key = key.upper()
    is_ztds_v2 = key.startswith("ZTDS-LIC-v2.")
    if is_ztds_v2:
        v2_parts = key.split(".")
        if len(v2_parts) == 4:
            try:
                v2_payload = json.loads(_b64url_decode(v2_parts[1]).decode("utf-8"))
                if isinstance(v2_payload, dict) and _is_claims_revoked(v2_payload.get("license_id"), v2_payload.get("sub") or v2_payload.get("subscription_id")):
                    return _fail("License key revoked")
            except Exception:
                pass

    bundled_lm = os.path.abspath(os.path.join(os.path.dirname(__file__), "_runtime", "ps-license-manager.cjs"))
    local_lm = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..", "ps-license-manager.cjs"))
    lm_target = bundled_lm if os.path.isfile(bundled_lm) else (local_lm if os.path.isfile(local_lm) else "")
    node_bin = _resolve_node_binary()
    if is_ztds_v2 and (not node_bin or not lm_target):
        return _fail("ZTDS-LIC-v2 requires Node 24+ runtime with ps-license-manager.cjs")
    if node_bin and lm_target and (upper_key.startswith("PS-") or is_ztds_v2):
        try:
            script = "const lm=require(process.argv[1]);process.stdout.write(JSON.stringify(lm.validate(process.env._PS_CHECK_KEY||'')));"
            env_sub = os.environ.copy()
            env_sub["_PS_CHECK_KEY"] = key
            proc = subprocess.run([node_bin, "-e", script, lm_target], env=env_sub, timeout=8, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
            if proc.returncode != 0:
                stderr_txt = (proc.stderr or b"").decode("utf-8", errors="replace")
                if is_ztds_v2:
                    if "ERR_OSSL_UNSUPPORTED" in stderr_txt or "ml-dsa" in stderr_txt.lower():
                        return _fail("ZTDS-LIC-v2 requires Node 24+ with OpenSSL ML-DSA-87 support (ERR_OSSL_UNSUPPORTED)")
                    return _fail("ZTDS-LIC-v2 requires Node 24+ runtime with ps-license-manager.cjs")
            else:
                r = json.loads((proc.stdout or b"").decode("utf-8"))
                if isinstance(r, dict) and r.get("valid"):
                    if _is_claims_revoked(r.get("licenseId"), r.get("subscriptionId") or r.get("sub")):
                        return _fail("License key revoked")
                    tier = str(r.get("tier") or "PRO").upper().strip()
                    if tier in ("ENT", "GLOBAL_SITE"):
                        tier = "ENTERPRISE"
                    elif tier == "ENTERPRISE_AIRGAPPED":
                        tier = "ENTERPRISE_AIRGAP"
                    is_eval = tier in ("EVAL", "EVALUATION")
                    is_pro = not is_eval and tier in PRO_ELIGIBLE_TIERS
                    if is_eval or is_pro:
                        allowed_profiles = None
                        if not is_eval:
                            raw_allowed = r.get("allowedProfiles")
                            if isinstance(raw_allowed, list) and raw_allowed and not any(str(p).strip() in ("*", "all") for p in raw_allowed):
                                allowed_profiles = list(dict.fromkeys(_canonical_profile_slug(p) for p in raw_allowed if str(p).strip()))
                        return {"valid": True, "is_pro": is_pro, "is_eval": is_eval, "tier": "EVAL" if is_eval else tier, "allowed_profiles": allowed_profiles, "reason": None}
                return _fail(
                    (r.get("reason") if isinstance(r, dict) else None)
                    or ("ZTDS-LIC-v2 verification failed" if is_ztds_v2 else "Invalid or revoked license key")
                )
        except Exception:
            if is_ztds_v2:
                return _fail("ZTDS-LIC-v2 requires Node 24+ runtime with ps-license-manager.cjs")

    # 4. Pure-Python offline PS-<TIER>-* sealed legacy allowlist verification (zero symmetric signing secret)
    parts = upper_key.split("-")
    v2_tiers = {"PRO", "TEAMS", "SDK", "SDK_INTERNAL", "SDK_OEM", "OEM", "ENTERPRISE", "ENT", "ENTERPRISE_AIRGAP"}
    if len(parts) == 4 and parts[0] == "PS" and parts[1] in v2_tiers:
        raw_tier = parts[1]
        canon_tier = "ENTERPRISE" if raw_tier == "ENT" else raw_tier
        core, checksum = parts[2], parts[3]
        if re.match(r"^[A-Z0-9]{6,12}$", core) and re.match(r"^\d{4}$", checksum):
            v2_seal_digest = _sha256_hex("ZTDS_V2_SEAL:" + upper_key)[:16]
            v1_seal_digest = _sha256_hex("ZTDS_V1_SEAL:" + upper_key)[:16]
            if (
                v2_seal_digest in LEGACY_V2_AUTHORIZED_DIGESTS
                or v1_seal_digest in LEGACY_V1_AUTHORIZED_DIGESTS
            ) and canon_tier in PRO_ELIGIBLE_TIERS:
                return {"valid": True, "is_pro": True, "is_eval": False, "tier": canon_tier, "allowed_profiles": None, "reason": None}
        return _fail("Unauthorized or forged license key")

    return _fail("Invalid or unverified license key")


def _is_python_entrypoint(bin_path: str) -> bool:
    try:
        real_target = os.path.realpath(bin_path)
        if real_target in (os.path.realpath(__file__), os.path.realpath(sys.argv[0])) or real_target.endswith((".py", ".pyw")):
            return True
        with open(real_target, "rb") as bf:
            return b"python" in bf.read(256).lower()
    except Exception:
        return True


def main():
    had_legacy_native = "--native" in sys.argv[1:]
    args = [a for a in sys.argv[1:] if a != "--native"]
    if had_legacy_native and not any(a == "--toolset" or a.startswith("--toolset=") for a in args):
        args.append("--toolset=full")

    bundled_runtime = os.path.abspath(os.path.join(os.path.dirname(__file__), "_runtime", "mcp-runtime.cjs"))
    local_index = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..", "index.js"))
    node_bin, node_diag = _resolve_node_binary(min_major=20, return_diag=True)

    if node_bin and os.environ.get("_PS_MCP_EXEC_GUARD") != "1":
        for js_entry in (local_index, bundled_runtime):
            if os.path.isfile(js_entry):
                try:
                    os.environ["_PS_MCP_EXEC_GUARD"] = "1"
                    os.execvp(node_bin, [node_bin, js_entry] + args)
                except Exception:
                    pass

        mcp_bin = shutil.which("privacyscrubber-mcp")
        if mcp_bin and not _is_python_entrypoint(mcp_bin):
            try:
                node_dir = os.path.dirname(node_bin)
                cur_path = os.environ.get("PATH", "")
                if node_dir and node_dir not in cur_path.split(os.pathsep):
                    os.environ["PATH"] = node_dir + os.pathsep + cur_path if cur_path else node_dir
                os.environ["_PS_MCP_EXEC_GUARD"] = "1"
                os.execvp(mcp_bin, [mcp_bin] + args)
            except Exception:
                pass

    sys.stderr.write(
        f"[PrivacyScrubber MCP] Error: Node.js 20+ runtime is required ({node_diag}). "
        "Install Node.js 20+ from https://nodejs.org (e.g. `brew install node` or `nvm install 24`) "
        "or set PRIVACYSCRUBBER_NODE=/path/to/node (Node 24+ is required for ZTDS-LIC-v2 ML-DSA-87 tokens).\n"
    )
    sys.stderr.flush()
    sys.exit(1)


if __name__ == "__main__":
    main()
