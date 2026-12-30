# 项目、协议与标准 · 22 项

源自 `oss-harnesses.json`。以下设计解读保留原作者判断，证据范围见 [索引](INDEX.md)。

| 来源 | decision | rationale |
| --- | --- | --- |
| [DeepSeek Harness (dsh)](https://github.com/deepseek-ai/deepseek-harness) | BASE_PLATFORM | Target host ecosystem; reuse Cordis seams, subagent registry, agentTeams, skills, storage, tokenMeter, sandbox. |
| [Pi (pi-coding-agent)](https://github.com/earendil-works/pi) | ADOPT | Validates ultra-lean <1,000-token minimal bootstrap core and branching JSONL session trees. |
| [mini-SWE-agent](https://github.com/swe-agent/mini-swe-agent) | ADOPT | Validates 1-entry minimal bootstrap option and stateless linear trajectory transparency. |
| [OpenAI Codex CLI](https://github.com/openai/codex/blob/main/codex-rs/linux-sandbox/README.md) | ADAPT | Adopt read-only protected subpath guards and prefix allow-rules alongside DSH sandbox. |
| [Claude Code / Agent SDK](https://github.com/anthropics/claude-agent-sdk-python) | ADAPT | Adapt deferred ToolSearch lazy loading & isolated subagent windows; reject proprietary core & silent permission stalls. |
| [Google Gemini CLI](https://github.com/google-gemini/gemini-cli) | ADAPT | Adapt per-subagent policy scoping and bounded recursion guard. |
| [OpenCode](https://github.com/anomalyco/opencode) | ADAPT | Adapt checkpoint/rollback semantics and clean read-only vs write separation. |
| [Aider](https://github.com/Aider-AI/aider) | ADAPT | Offer code/symbol map as an optional pure-compute local capability, never forced into boot prompt. |
| [OpenHands](https://github.com/All-Hands-AI/OpenHands) | DEFER | Keep container runtime as optional execution backend rather than mandatory local dependency. |
| [Smolagents](https://github.com/huggingface/smolagents) | ADAPT | Confirms in-process code execution must never be treated as a security boundary; keep GIH declarative algebra default. |
| [Letta (MemGPT / Letta Code)](https://github.com/letta-ai/letta-code-sarah) | ADAPT | Adapt explicit agent-controlled memory paging & versioned working memory without forcing mandatory background loops. |
| [LangGraph](https://github.com/langchain-ai/langgraph) | REJECT | Hardcoded developer StateGraph workflows conflict with GIH-DSH's model cognitive and organizational freedom. |
| [MCP & Agent Skills Specs](https://github.com/modelcontextprotocol/modelcontextprotocol) | ADOPT | Primary open standards for GIH-DSH progressive skill disclosure and deferred MCP capability discovery. |
| [goose (AAIF / Linux Foundation)](https://github.com/block/goose) | ADOPT_PATTERN | Adopt pre-activation vetting for external extensions. |
| [Cline](https://github.com/cline/cline) | KNOWLEDGE_ONLY | Useful UX benchmark for IDE approvals. |
| [Roo Code (Archived)](https://github.com/roocodeinc/roo-code) | KNOWLEDGE_ONLY | Archived upstream; retain phase-scoped mode separation pattern. |
| [Agent2Agent (A2A) Protocol](https://github.com/a2aproject/a2a) | OPTIONAL_INTEGRATION | Candidate interoperability interface for cross-harness delegation. |
| [Agent Skills Specification](https://agentskills.io/specification) | ADOPT_PATTERN | Direct match for GIH-DSH progressive-disclosure skill packaging. |
| [Mem0](https://github.com/mem0ai/mem0) | OPTIONAL_INTEGRATION | Optional external memory backend outside core. |
| [Graphiti](https://github.com/getzep/graphiti) | OPTIONAL_INTEGRATION | Strong optional backend for time-aware memory. |
| [Langfuse](https://github.com/langfuse/langfuse) | OPTIONAL_INTEGRATION | Optional production observability backend. |
| [Temporal](https://github.com/temporalio/temporal) | OPTIONAL_INTEGRATION | Strong optional durable execution layer for long-running server workflows. |
