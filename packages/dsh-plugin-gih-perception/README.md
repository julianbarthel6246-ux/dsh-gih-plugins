# `dsh-plugin-gih-perception`

Independent DeepSeek Harness (`dsh 0.3.0-rc.4` / Cordis `4.2.1`) plugin providing model-controlled workspace structural watches (zero idle tokens) and optional untrusted-source provenance boundary tagging.

## What It Does

- Registers two lean native DSH tools:
  - `gih_watch({ source, kind?: 'file' | 'glob', mode?: 'changes' | 'off' })` — subscribes to workspace-contained files/globs (strictly rejects path traversal outside workspace root).
  - `gih_unwatch({ watchId?, source?, all? })` — unsubscribes at any time.
- **Zero Idle Tokens & Anti-IPI Design**: on `agent/pre-step`, unchanged watches inject **0 tokens**. When a watched file changes, emits one terse **content-free structural delta** (`[gih-watch] changed: src/auth.ts (sha:9f2a1c3d, lines:142->156, +14)`) — never inlines file contents.
- **Optional Untrusted Provenance Tagger** (`tagUntrustedTools: true` default): appends a concise boundary marker on `tools/post-execute` for external untrusted tools (`web_search`, `web_fetch`, `mcp_*`) while leaving verified local tools untouched.

## Install

```bash
dsh plugin --profile headless add dsh-plugin-gih-perception
```
