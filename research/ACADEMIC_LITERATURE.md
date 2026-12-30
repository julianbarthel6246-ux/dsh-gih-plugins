# 论文与工程资料 · 44 项

源自 `academic-literature.json`。以下设计解读保留原作者判断，证据范围见 [索引](INDEX.md)。

| 来源 | year | area | gih_transfer |
| --- | --- | --- | --- |
| [Building effective agents](https://www.anthropic.com/research/building-effective-agents) | 2024 | harness_engineering | Default to minimal primitives; never hardcode rigid state machines. |
| [Effective context engineering for AI agents](https://www.anthropic.com/research/effective-context-engineering-for-ai-agents) | 2025 | harness_engineering | Layered working memory + lazy catalog loading + compaction observation. |
| [Harness engineering: leveraging Codex in an agent-first world](https://openai.com/index/harness-engineering/) | 2026 | harness_engineering | Discoverable index-first capability & knowledge map. |
| [Context Engineering for AI Agents: Lessons from Building Manus](https://manus.im/blog/Context-Engineering-for-AI-Agents-Lessons-from-Building-Manus) | 2025 | harness_engineering | Keep bootstrap declarations stable; append discovered specs rather than mutating system prompt. |
| [SWE-agent: Agent-Computer Interfaces Enable Automated Software Engineering](https://arxiv.org/html/2405.15793v2) | 2024 | harness_engineering | Structured, informative diagnostics and bounded views as non-coercive affordances. |
| [mini-SWE-agent](https://github.com/swe-agent/mini-swe-agent) | 2025 | harness_engineering | Supports ultra-minimal 1-entry/2-entry bootstrap presets. |
| [Toolformer: Language Models Can Teach Themselves to Use Tools](https://arxiv.org/abs/2302.04761) | 2023 | tool_learning | Treat tool calls as optional model-driven information-gain decisions. |
| [Gorilla: Large Language Model Connected with Massive APIs](https://arxiv.org/abs/2305.15334) | 2023 | tool_learning | Live contract inspection (L2) and contract version-drift detection. |
| [ToolLLM: Facilitating Large Language Models to Master 16000+ Real-world APIs](https://arxiv.org/abs/2307.16789) | 2023 | tool_learning | BM25/semantic deferred discovery over large capability catalogs. |
| [Executable Code Actions Elicit Better LLM Agents](https://arxiv.org/html/2402.01030v4) | 2024 | tool_learning | Declarative Typed Capability Algebra gives loops/branches/map/reduce safely without arbitrary eval. |
| [Introducing advanced tool use for Claude (MCP Tool Search Tool)](https://www.anthropic.com/research/advanced-tool-use) | 2025 | tool_learning | Core design proof for GIH-DSH minimal bootstrap + deferred discovery. |
| [RAG-MCP: Mitigating Prompt Bloat in LLM Tool Selection via Retrieval-Augmented Generation](https://arxiv.org/abs/2505.03275) | 2025 | tool_learning | Enforce active-tool schema budget and on-demand inspection. |
| [Automated Design of Agentic Systems](https://arxiv.org/abs/2408.08435) | 2024 | self_organizing_mas | Store reusable org topologies and composites as inspectable, editable archive artifacts. |
| [AFlow: Automating Agentic Workflow Generation](https://arxiv.org/abs/2410.10762) | 2024 | self_organizing_mas | Offer composable operators (verify, branch, fallback, ensemble) as optional primitives. |
| [Dynamic LLM-Agent Network (DyLAN)](https://openreview.net/forum?id=XII0Wp1XA9) | 2023 | self_organizing_mas | Support lean dynamic team sizing and explicit early-stopping / shedding. |
| [GPTSwarm: Language Agents as Optimizable Graphs](https://arxiv.org/abs/2402.16823) | 2024 | self_organizing_mas | General node/edge/channel organizational primitives in TopologyEngine. |
| [AgentNet: Decentralized Evolutionary Coordination for LLM-based Multi-Agent Systems](https://arxiv.org/pdf/2504.00587) | 2025 | self_organizing_mas | Support peer-to-peer and blackboard org topologies alongside hierarchical ones. |
| [Generative Agents: Interactive Simulacra of Human Behavior](https://arxiv.org/abs/2304.03442) | 2023 | memory_experience | Optional episodic-to-semantic experience synthesis. |
| [Reflexion: Language Agents with Verbal Reinforcement Learning](https://arxiv.org/abs/2303.11366) | 2023 | memory_experience | Allow reflection ONLY when backed by external tool/verifier feedback. |
| [Voyager: An Open-Ended Embodied Agent with Large Language Models](https://arxiv.org/abs/2305.16291) | 2023 | memory_experience | Promote verified composites and experience into reusable skills/recipes. |
| [MemGPT: Towards LLMs as Operating Systems](https://arxiv.org/abs/2310.08560) | 2023 | memory_experience | Explicit versioned working-memory read/write/conflict primitives. |
| [ExpeL: LLM Agents Are Experiential Learners](https://arxiv.org/abs/2308.10144) | 2023 | memory_experience | ExperienceStore hypothesis lifecycle with counterexample refutation and staleness decay. |
| [A-MEM: Agentic Memory for LLM Agents](https://arxiv.org/abs/2502.12110) | 2025 | memory_experience | Atomic, cross-linked experience & knowledge notes without rigid pre-committed ontologies. |
| [Mem0: Building Production-Ready AI Agents with Scalable Long-Term Memory](https://arxiv.org/abs/2504.19413) | 2025 | memory_experience | Compact provenance-tracked memory projections. |
| [Scaling LLM Test-Time Compute Optimally can be More Effective than Scaling Model Parameters](https://arxiv.org/abs/2408.03314) | 2024 | test_time_compute | Adaptive effort & dynamic resource downscaling rather than uniform heavy scaffolding. |
| [s1: Simple test-time scaling](https://arxiv.org/abs/2501.19393) | 2025 | test_time_compute | Steerable soft budget controls rather than brittle hard turn loops. |
| [DeepSeek-R1: Incentivizing Reasoning Capability in LLMs via Reinforcement Learning](https://arxiv.org/abs/2501.12948) | 2025 | test_time_compute | Keep DSH scaffolding ultra-light so it never duplicates or fights native reasoning. |
| [Harness Engineering: Anatomy, Architecture, and Evolution of Coding Agents -- A Source-Code Study of Eleven Systems](https://arxiv.org/abs/2609.00006) | 2026 | harness_engineering | Keep GIH-DSH core as a minimal code-owned runtime kernel rather than prompt prose. |
| [From Prompts to Contracts: Harness Engineering for Auditable Enterprise LLM Agents](https://arxiv.org/abs/2607.08028) | 2026 | harness_engineering | Keep hard guarantees in deterministic code contracts rather than system prompt text. |
| [Context Engineering for Agents](https://www.langchain.com/blog/context-engineering-for-agents) | 2025 | harness_engineering | Explicitly partition context operations and budget for multi-agent token multipliers. |
| [MCP-Zero: Active Tool Discovery for Autonomous LLM Agents](https://arxiv.org/abs/2506.01056) | 2025 | tool_learning | Expose lightweight server-then-tool discovery meta-tool. |
| [Model Context Protocol (MCP) Tool Descriptions Are Smelly! Towards Improving AI Agent Efficiency with Augmented MCP Tool Descriptions](https://arxiv.org/abs/2602.14878) | 2026 | tool_learning | Lint and trim verbose tool descriptions as versioned artifacts. |
| [Agent Skills for Large Language Models: Architecture, Acquisition, Security, and the Path Forward](https://arxiv.org/abs/2602.12430) | 2026 | tool_learning | Gate third-party skills behind provenance checks and least-privilege execution. |
| [Multi-agent Architecture Search via Agentic Supernet](https://arxiv.org/abs/2502.04180) | 2025 | self_organization | Dynamic per-query topology allocation (including early exit) beats one universal graph. |
| [Assemble Your Crew: Automatic Multi-agent Communication Topology Design via Autoregressive Graph Generation](https://arxiv.org/abs/2507.18224) | 2025 | self_organization | Prefer sparse query-conditioned topology over dense templates. |
| [Memp: Exploring Agent Procedural Memory](https://arxiv.org/abs/2508.06433) | 2025 | experience_learning | Curate procedural memory from verified winning traces without weight updates. |
| [ReasoningBank: Scaling Agent Self-Evolving with Reasoning Memory](https://arxiv.org/abs/2509.25140) | 2025 | experience_learning | Persist distilled failure lessons alongside successes. |
| [Experiential Reflective Learning for Self-Improving LLM Agents](https://arxiv.org/abs/2603.24639) | 2026 | experience_learning | Store concise heuristics and prioritize precision retrieval. |
| [CONTRAMEM: Learning Self-Evolving Procedural Memory from Contrasting Multi-Model Trajectories](https://arxiv.org/abs/2608.22533) | 2026 | experience_learning | Use add/patch/merge/narrow curation rather than append-only memory growth. |
| [A Survey of Context Engineering for Large Language Models](https://arxiv.org/abs/2507.13334) | 2025 | context_memory | Design context pipeline as an integrated retrieval-processing-management subsystem. |
| [Hierarchical Memory for High-Efficiency Long-Term Reasoning in LLM Agents](https://arxiv.org/abs/2507.22925) | 2025 | context_memory | Use tiered hot working memory + indexed archive instead of flat history. |
| [Scaling Long-Horizon LLM Agent via Context-Folding](https://arxiv.org/abs/2510.11967) | 2025 | context_memory | Fold noisy subtask tool logs back into compact summaries on return. |
| [EverMemOS: A Self-Organizing Memory Operating System for Structured Long-Horizon Reasoning](https://aclanthology.org/2026.acl-long.2125.pdf) | 2026 | context_memory | Persist exact raw records alongside vector/lexical indexes. |
| [Not All Turns Are Equally Hard: Adaptive Thinking Budgets For Efficient Multi-Turn Reasoning in Agents](https://arxiv.org/abs/2604.05164) | 2026 | dynamic_compute | Allocate low budgets to routine tool dispatch and higher budgets to hard planning/debugging turns. |
