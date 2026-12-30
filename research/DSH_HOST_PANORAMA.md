> rc.1 原始调研笔记，涉及宿主能力的设想请与 [当前架构](../docs/ARCHITECTURE.md) 对照。

# DeepSeek Harness (0.4.0-rc.2) Official Host Panorama

- **Audited Host Version**: `@deepseek-ai/dsh@0.4.0-rc.2` (392 official `@deepseek-ai/*` packages installed locally)

## Host Seam Reuse Matrix

| DSH Seam | Official Packages | Strategy | Integration Notes |
|---|---|---|---|
| `ctx.tools` | `dsh-tools`, `dsh-tool-registry-native`, `dsh-tool-registry-ptc` | **REUSE_AND_EXTEND** | Register minimal bootstrap tools via defineTool; enforce outputSchema at runtime since dsh-tools DSL rejects schema.required on objects. |
| `ctx.agent / ctx.agentLoop` | `dsh-agent`, `dsh-agent-loop`, `dsh-agent-preset` | **REUSE_STRICTLY** | Never replace or wrap the agent loop; attach cleanly via Cordis plugin lifecycle and preserve native direct-solve path. |
| `ctx.subagents` | `dsh-subagent`, `dsh-subagent-spawn-in-process`, `dsh-subagent-fork-in-process` | **REUSE_AND_ORCHESTRATE** | Map GIH dynamic org nodes to real ctx.subagents providers when available; never fake independent subagents via single-model roleplay. |
| `ctx.agentTeams` | `dsh-agent-team`, `dsh-tool-agent-team` | **REUSE_NATIVE_DAG** | Expose as Layer-3 DSH operation for multi-agent task coordination instead of reimplementing a parallel task DAG daemon. |
| `ctx.skills` | `dsh-skill`, `dsh-skill-filesystem`, `dsh-tool-skill` | **REUSE_AND_SUPPLY** | Ship GIH skills in standard SKILL.md format; rely on DSH skill provider rather than injecting skill bodies into system prompt. |
| `ctx.mcp` | `dsh-mcp-client`, `dsh-mcp-manager`, `dsh-mcp-resources` | **REUSE_WITH_DEFERRED_DISCOVERY** | Avoid eager MCP schema dumping (context bloat); wrap discovery behind GIH deferred catalog & contract inspection. |
| `ctx.compaction / ctx.spill` | `dsh-compaction`, `dsh-compaction-basic`, `dsh-compaction-tool-result-pruner` | **REUSE_AND_OBSERVE** | Track compaction/spill events in GIH runtime-observer; warn about dsh-base preset shadow overrides (Discussion #8088). |
| `ctx.storage / session-sqlite` | `dsh-storage`, `dsh-storage-domain`, `dsh-storage-json` | **REUSE_STORAGE_SEAM** | Bind GIH storage-adapter and event-ledger to DSH storage-domain when mounted, with clean local JSONL fallback. |
| `ctx.tokenMeter / auxiliaryModel` | `dsh-token-meter`, `dsh-auxiliary-model` | **REUSE_FOR_HONEST_METRICS** | Read host tokenMeter as 'host_provided' metrics; never conflate with 'estimated' heuristic token counts. |
| `ctx.authorization / sandbox` | `dsh-authorization`, `dsh-permission-presets`, `dsh-user-approval` | **REUSE_AND_ENFORCE_LEAST_PRIVILEGE** | Never claim in-process JS/Python workers are security boundaries (CVE-2026-101102); enforce permission intersection on composites. |
| `ctx.clientUiSlots / inspector` | `dsh-client-ui-slots`, `dsh-client-ui-slot-inspector`, `dsh-client-ui-trajectory` | **EXTEND_REAL_DATA_UI** | Feed real structured EventLedger & RuntimeObserver projections into GIH Inspector without exposing private CoT. |
| `ctx.ptc` | `dsh-ptc-runtime`, `dsh-ptc-runtime-node` | **OPT_IN_ONLY** | Keep arbitrary model-generated code execution disabled by default in GIH; prefer declarative typed Capability Algebra. |

## Verified Runtime Constraints

- @deepseek-ai/dsh-tools defineTool output schema DSL rejects schema.required on objects (keep output.schema = { type: 'json' } and validate outputSchema in local-tools.js).
- Cordis 4.3.0 proxies ctx and throws on uninjected property access (resolve root fiber via Object.hasOwn(f, 'parent')).
- DSH tools/result event exposes call ID on exec.callId rather than exec.id.
- DSH has no plugin capability sandbox; plugins run with host permissions (enforce least-privilege inside GIH).
- DSH token-meter counts tool schemas (~18K tokens on plugin-heavy setups) toward context; minimal bootstrap avoids premature compaction.
