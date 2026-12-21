# PrivacyScrubber MCP Configuration Templates

Ready-to-use configuration files for integrating PrivacyScrubber Zero-Trust Data Sanitization into your AI IDE or agent runtime.

## Client Configuration Paths

| Client / Environment | Configuration File Path | Template File |
| :--- | :--- | :--- |
| **Cursor (Workspace)** | `<project-root>/.cursor/mcp.json` | [`cursor-mcp.json`](./cursor-mcp.json) |
| **Cursor (Global)** | `~/.cursor/mcp.json` | [`cursor-mcp.json`](./cursor-mcp.json) |
| **Claude Desktop (macOS)** | `~/Library/Application Support/Claude/claude_desktop_config.json` | [`claude_desktop_config.json`](./claude_desktop_config.json) |
| **Claude Desktop (Windows)** | `%APPDATA%\Claude\claude_desktop_config.json` | [`claude_desktop_config.json`](./claude_desktop_config.json) |
| **Claude Desktop (Linux)** | `~/.config/Claude/claude_desktop_config.json` | [`claude_desktop_config.json`](./claude_desktop_config.json) |
| **Windsurf (Codeium)** | `~/.codeium/windsurf/mcp_config.json` | [`windsurf_mcp_config.json`](./windsurf_mcp_config.json) |
| **Cline / Roo Code** | `~/Library/Application Support/Code/User/globalStorage/saoudrizwan.claude-dev/settings/cline_mcp_settings.json` | [`cline_mcp_settings.json`](./cline_mcp_settings.json) |
| **VS Code Native MCP** | `<project-root>/.vscode/mcp.json` | [`vscode_mcp.json`](./vscode_mcp.json) |

---

## 1-Click Auto-Installer (recommended)

The installer detects the AI clients installed on this machine and writes the absolute `npx` path, so desktop apps (Claude Desktop, Cursor, Windsurf) can start the server even when Node comes from nvm, Volta or Homebrew:

```bash
npx -y @privacyscrubber/mcp-server install

# Or target a specific client:
npx -y @privacyscrubber/mcp-server install --cursor
npx -y @privacyscrubber/mcp-server install --claude
npx -y @privacyscrubber/mcp-server install --windsurf
npx -y @privacyscrubber/mcp-server install --vscode
```

If you copy a template by hand and a desktop app cannot start `npx`, replace `"npx"` with the output of `which npx`, or run the installer.

---

## License Key (optional)

The templates run on the Free tier with no key: 100 masking calls per day, up to 15,000 characters per call (5,000 for industry profiles). Calls that find nothing to mask are not counted.

To activate a PRO, TEAMS or SDK license, add an `env` block to the entry:

```json
"env": {
  "PRIVACYSCRUBBER_KEY": "YOUR_OPTIONAL_LICENSE_KEY"
}
```

Plans: [privacyscrubber.com/pricing](https://privacyscrubber.com/pricing/?utm_source=mcp_examples)

---

## Specialized Profiles & Sector Aliases

When calling `mask_text` (or the older names `sanitize_text` / `scrub_text`), you can specify any of the 29 specialized industry profiles (30 total including `General`) or sector aliases via the `profile` or `sector` argument without manual server reconfiguration:

- **Medical & Healthcare (HIPAA):** `{ "sector": "medical" }` or `{ "profile": "medical" }` (masks MRNs, NPIs, PHI)
- **Finance & Banking (PCI DSS / SOX):** `{ "sector": "finance" }` or `{ "sector": "fintech" }`
- **Legal & Contracts:** `{ "sector": "legal" }` or `{ "sector": "law" }` (masks matter numbers, privilege notices)
- **Software & DevOps:** `{ "sector": "dev" }` or `{ "sector": "code" }` (masks AWS keys, database URIs, JWTs)
- **HR & Recruiting:** `{ "sector": "hr" }` (masks employee IDs, resumes)
- **Accounting & Tax:** `{ "sector": "accounting" }` or `{ "sector": "taxes" }`
- **Loan Underwriting & Mortgages:** `{ "sector": "underwriting" }` or `{ "sector": "mortgage" }`
