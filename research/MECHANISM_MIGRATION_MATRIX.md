# 机制迁移建议 · 12 项

源自 `mechanism-migration-matrix.json`。以下设计解读保留原作者判断，证据范围见 [索引](INDEX.md)。

| 来源 | mechanism | disposition_code | rationale |
| --- | --- | --- | --- |
| [Agent Skills](https://agentskills.io/specification) | 3-stage progressive disclosure (metadata -> SKILL.md -> scripts/references/assets) | A | Reuse DSH native skill loader and enforce frontmatter validation and <500-line SKILL.md budgets. |
| [Pi Coding Agent](https://github.com/earendil-works/pi) | Minimal 4-tool startup surface + opt-in codemode / tool-search | C | Default to minimal startup tools and defer specialized/MCP tools behind search or PTC. |
| [OpenCode](https://github.com/anomalyco/opencode) | Per-agent / per-workspace MCP server & tool scoping | C | Scope stateful MCP servers by workspace/session and inject only task-relevant schemas. |
| [DSH Community (#6701)](https://github.com/deepseek-ai/deepseek-harness/discussions/6701) | Per-request tool schema pruning by effective sandbox mode | C | Evaluate escalation schema visibility per session/request so dead fields never appear. |
| [DSH Community (#3877)](https://github.com/deepseek-ai/deepseek-harness/discussions/3877) | No-op acceptance of non-widening sandbox_permissions | C | Allow equal/narrower sandbox_permissions as a safe no-op while enforcing strict-wider checks. |
| [DSH Community (#9635, #10340)](https://github.com/deepseek-ai/deepseek-harness/discussions/9635) | Two-pass context reduction (free deterministic pass + bounded LLM summary + --force stub) | C | Add provider-usage token calibration, free pruning, chunked summaries, and /compact --force. |
| [goose](https://github.com/block/goose) | External extension malware check before activation | E | Offer pre-activation vetting as an optional security plugin for untrusted MCP servers/plugins. |
| [Letta Code](https://github.com/letta-ai/letta-code) | Explicit workspace trust gate (even under yolo modes) | C | Gate project-level plugin/hook execution on explicit persisted workspace trust approval. |
| [mini-SWE-agent](https://github.com/swe-agent/mini-swe-agent) | Stateless per-command subprocess sandboxing & linear trajectory | G | Retain as benchmark/knowledge for evaluation harnesses and reproducible replay tests. |
| [Letta Code / Graphiti](https://github.com/getzep/graphiti) | Git-tracked MemFS memory blocks + temporal graph recall | E | Offer optional workspace-scoped memory plugins (MemFS/Graphiti/Mem0) outside core. |
| [DSH Community (#15382)](https://github.com/deepseek-ai/deepseek-harness/discussions/15382) | Subagent provider-owned model routes (SubagentOwnedRoutes) | A | Reuse the native DSH ownedRoutes extension point once shipped upstream. |
| [DSH Community (#16852)](https://github.com/deepseek-ai/deepseek-harness/discussions/16852) | Read-only crash journal & native-crash environment watchdog | I | Defer behind higher-priority isolation, compaction, and v4 session reliability work. |
