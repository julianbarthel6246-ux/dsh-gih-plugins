# 反方材料与局限 · 23 项

源自 `contrarian-evidence.json`。以下设计解读保留原作者判断，证据范围见 [索引](INDEX.md)。

| 来源 | category | constraint |
| --- | --- | --- |
| [Why Do Multi-Agent LLM Systems Fail?](https://arxiv.org/abs/2503.13657) | multi_agent_failure | Default to single-agent; require explicit role/contract schemas and external verifiers; log traces against FC1-FC3. |
| [Towards a Science of Scaling Agent Systems](https://arxiv.org/abs/2512.08296) | coordination_tax | Never default to multi-agent on sequential/stateful reasoning; gate fan-out on parallelizability. |
| [Single-Agent LLMs Outperform Multi-Agent Systems on Multi-Hop Reasoning Under Equal Thinking Token Budgets](https://arxiv.org/abs/2604.02460) | equal_budget_sas | Benchmark MAS against equal-budget SAS; keep direct single-agent solve frictionless. |
| [Beyond the Strongest LLM: Multi-Turn Multi-Agent Orchestration vs. Single LLMs on Benchmarks](https://arxiv.org/abs/2509.23537) | herding_consensus | Support blinded independent verification (blind authorship & intermediate votes) in org mechanisms. |
| [RAG-MCP: Mitigating Prompt Bloat in LLM Tool Selection](https://arxiv.org/abs/2505.03275) | tool_overload | Never eagerly inject full catalogs; keep hot-path bootstrap to 1-3 tools with deferred discovery. |
| [How Many MCP Servers Is Too Many? The Tool Overload Problem](https://getunblocked.com/blog/mcp-tool-overload/) | schema_bloat | Monitor active tool schema token budget in RuntimeObserver and warn before exceeding 40 active tools. |
| [Lost in the Middle: How Language Models Use Long Contexts](https://arxiv.org/abs/2307.03172) | position_bias | Prune stale tool payloads; place high-priority state at context boundaries. |
| [Context Rot: How Increasing Input Tokens Impacts LLM Performance](https://www.trychroma.com/research/context-rot) | context_rot | Separate compact Agent Experience (AX) from verbose UX logs; support context branching & compaction. |
| [Large Language Models Cannot Self-Correct Reasoning Yet](https://arxiv.org/abs/2310.01798) | reflection_failure | Disable mandatory reflect-and-revise loops by default; require grounded external verifier signals. |
| [When Can LLMs Actually Correct Their Own Mistakes? A Critical Survey](https://arxiv.org/abs/2406.01297) | reflection_conditions | Typed Algebra `verify` and `retry` steps must bind to deterministic/external checks. |
| [Building effective AI agents](https://www.anthropic.com/research/building-effective-agents) | over_engineering | Keep GIH-DSH transparent, thin, and completely sheddable (`shed()`). |
| [Fitting a Minimal Agent to a Self-Hostable LLM (CLEO)](https://arxiv.org/html/2611.03434v1) | minimal_vs_heavy | Enforce monotonic harness minimalism: every added capability must justify its token/complexity cost. |
| [The Interaction Tax: When Communication Erases Diversity in Multi-Agent Teams](https://arxiv.org/abs/2608.23541) | multi_agent_failure | Default cross-model sampling to independent generation before verifier selection. |
| [Is Bash All You Need? An Empirical Study of Tool Interfaces for Enterprise Digital Worker Agents](https://arxiv.org/abs/2609.11999) | complexity_tax | Keep typed catalogs minimal when sandboxed shell access is available. |
| [How Many Tools Should an LLM Agent See? A Chance-Corrected Answer](https://arxiv.org/abs/2605.24660) | tool_overload | Use adaptive confidence-gated tool shortlist sizes. |
| [The Over-Tooled Agent Problem: Why More Tools Make Your LLM Worse](https://tianpan.co/blog/2026/04/19/over-tooled-agent-problem) | tool_overload | Soft-cap visible tools per step at 10-20 and avoid overlapping names. |
| [Context Compaction Theory](https://arxiv.org/abs/2608.01326) | context_degradation | Keep exact IDs, symbols, and error codes outside compacted summaries. |
| [The Self-Correction Illusion: LLMs Correct Others but Not Themselves](https://arxiv.org/abs/2606.05976) | self_correction_limit | Pair verification with external graders or strip self-authorship tags. |
| [Auditing Multi-Agent LLM Reasoning Trees Outperforms Majority Vote and LLM-as-Judge](https://arxiv.org/abs/2602.09341) | correlated_errors | Audit divergence points against external evidence instead of trusting majority vote. |
| [Not All Flips Are Conformity: Decomposing Stance Convergence in Multi-Agent LLM Debate](https://arxiv.org/abs/2606.00820) | correlated_errors | Disable free-form multi-round debate by default; require correctness feedback. |
| [Too Polite to Disagree: Understanding Sycophancy Propagation in Multi-Agent Systems](https://arxiv.org/abs/2604.02668) | correlated_errors | Suppress user-leading priors inside reviewer sub-calls. |
| [When More Thinking Hurts: Overthinking in LLM Test-Time Compute Scaling](https://arxiv.org/abs/2604.10739) | overthinking | Cap long-reasoning thinking budgets empirically around 7K-12K tokens. |
| [Do NOT Think That Much for 2+3=? On the Overthinking of o1-Like LLMs](https://arxiv.org/abs/2412.21187) | overthinking | Route trivial/deterministic steps away from unbounded reasoning. |
