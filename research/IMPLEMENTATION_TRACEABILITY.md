> rc.1 原始调研笔记，涉及宿主能力的设想请与 [当前架构](../docs/ARCHITECTURE.md) 对照。

# 已实施功能与研究来源追踪表

| GIH-DSH 实现模块 | 对应核心机制 | 主要研究/社区来源 |
| --- | --- | --- |
| `src/dsh-plugin.js` (`bootstrapMode`, `lazyBootstrap`) | 5 档极简启动核心、按需发现、零强制路由 | Pi Coding Agent、mini-SWE-agent、Agent Skills、[arXiv:2609.00006](https://arxiv.org/abs/2609.00006)、[arXiv:2505.03275](https://arxiv.org/abs/2505.03275) |
| `src/capability-registry.js` + `src/capability-learning.js` | 十态生命周期、L0–L7 开放访问、MCP 按需检索 | [arXiv:2506.01056](https://arxiv.org/abs/2506.01056)、[arXiv:2602.14878](https://arxiv.org/abs/2602.14878)、[arXiv:2605.24660](https://arxiv.org/abs/2605.24660) |
| `src/capability-algebra.js` | 声明式类型化组合、权限交集、禁用任意代码执行 | [arXiv:2607.08028](https://arxiv.org/abs/2607.08028)、[arXiv:2609.11999](https://arxiv.org/abs/2609.11999) |
| `src/organization-interface.js` | 草图/运行分离、预算缩容、`shed()` 自主卸载 | [arXiv:2512.08296](https://arxiv.org/abs/2512.08296)、[arXiv:2604.02460](https://arxiv.org/abs/2604.02460)、[arXiv:2503.13657](https://arxiv.org/abs/2503.13657) |
| `src/context-memory-bridge.js` | 版本化、作用域、TTL、显式冲突检测 | [arXiv:2507.13334](https://arxiv.org/abs/2507.13334)、[arXiv:2510.11967](https://arxiv.org/abs/2510.11967)、[arXiv:2608.01326](https://arxiv.org/abs/2608.01326)、Chroma Context Rot |
| `src/experience-store.js` | 反例推翻、可溯源经验、待审 `SKILL.md` 晋升 | [arXiv:2508.06433](https://arxiv.org/abs/2508.06433)、[arXiv:2509.25140](https://arxiv.org/abs/2509.25140)、[arXiv:2603.24639](https://arxiv.org/abs/2603.24639)、[arXiv:2608.22533](https://arxiv.org/abs/2608.22533) |
| `src/org-knowledge.js` + `knowledge/layers/` | 三层知识图谱与反模式库（前/反向查询） | 跨学科经典理论 + [arXiv:2606.05976](https://arxiv.org/abs/2606.05976)、[arXiv:2602.09341](https://arxiv.org/abs/2602.09341)、[arXiv:2606.00820](https://arxiv.org/abs/2606.00820) |
| `src/light-guard.js` + `src/sdk.js` | 安全边界、宿主版本校验、插件脚手架 | [arXiv:2602.12430](https://arxiv.org/abs/2602.12430)、goose、DSH [#17005](https://github.com/deepseek-ai/deepseek-harness/discussions/17005) |
