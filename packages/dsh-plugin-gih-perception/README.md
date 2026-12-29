# `dsh-plugin-gih-perception`

Independent runtime plugin for **DeepSeek Harness (`dsh >=0.3.0-rc.4 <0.5.0`)** providing model-controlled workspace structural watches (`gih_watch` / `gih_unwatch`) with **0 idle tokens** and optional untrusted-source provenance boundary tagging.

## Behavior

- **Model-controlled workspace watches**:
  - `gih_watch({ source, kind?: 'file' | 'glob', mode?: 'changes' | 'off' })` subscribes to workspace-contained files or globs.
  - `gih_unwatch({ watchId?, source?, all? })` cancels one or all active watches.
- **Zero idle tokens & anti-prompt-injection design**:
  - When watched targets have not changed, `agent/pre-step` injects **0 tokens**.
  - When a file is created, changed, or deleted, emits one terse **content-free structural delta** — e.g. `[gih-watch] changed: src/auth.ts (sha:9f2a1c3d, lines:142->156, +14)` — and **never inlines file body text**.
- **Strict workspace containment & bounded traversal**:
  - Rejects `..` path traversal, drive escapes, dangling symlinks, and non-existent targets beneath symlinked/junctioned ancestor directories outside the workspace root (while allowing valid dot-prefixed files such as `..env`).
  - Caps glob pattern length (`<= 256`), globstar segments (`<= 4`), traversal depth (`<= 16`), and visited entries (`<= 4096`), skipping `.git`, `node_modules`, `.venv`, `dist`, and `target`.
- **Optional untrusted-source provenance tagger** (`tagUntrustedTools: true`): appends one concise boundary notice on `tools/post-execute` for external tools (`web_search`, `web_fetch`, `mcp_*`) while leaving local workspace tools untouched.

## Configuration

| Option | Type | Default | Description |
| --- | --- | --- | --- |
| `enabled` | `boolean` | `true` | Master toggle for clean A/B ablation |
| `maxWatchesPerAgent` | `number` | `16` | Maximum simultaneous active watches per agent |
| `maxGlobMatches` | `number` | `64` | Maximum files tracked per glob subscription |
| `fallbackWorkspaceRoot` | `string` | `process.cwd()` | Fallback root when `agent.session.header.cwd` is unset |
| `tagUntrustedTools` | `boolean` | `true` | Attach an untrusted-data provenance boundary marker to external tool results |
| `untrustedTools` | `string[]` | `['web_search', 'web_fetch', 'mcp_*']` | Tool names or `*`-wildcards classified as untrusted external sources |
| `persistPluginRecords` | `boolean` | `true` | Record `plugin:gih-perception/delta` (`ignorable: true`) in the session log |

## Install & Uninstall

```bash
dsh plugin --profile headless add /abs/path/to/dsh-gih-plugins/packages/dsh-plugin-gih-perception
dsh plugin --profile headless remove dsh-plugin-gih-perception
```

## Limitations

- Polling runs synchronously at `agent/pre-step` boundaries rather than holding OS-level `fs.watch` file descriptors; very large monorepos should watch targeted subpaths or narrow globs rather than `**/*`.
- Structural deltas notify *that* a file changed; the agent still calls `read` when it decides the updated contents are needed.
