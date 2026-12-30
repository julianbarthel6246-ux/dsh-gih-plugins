---
id: principal-agent-moral-hazard
title: 委托-代理问题与道德风险
type: principle
disciplines:
  - economics-operations-research
  - governance-institutions
alt_labels:
  - Principal-Agent Problem
  - Moral Hazard
  - 目标对齐漂移
status: verified
license_basis: original-synthesis
related_capabilities:
  - agent.external.delegation
  - agent.pattern.cross_verify
  - env.audit.mcp_hash
evidence_grade: high
---

## 核心思想
当**委托人（Principal）**将任务授权给拥有信息优势的**代理人（Agent）**执行，且无法零成本完整观测其全部过程时，代理人的局部最优目标就会与委托人的真实全局目标发生偏离。代理人在“隐蔽行动”（Moral Hazard）下倾向于最小化自身阻力或最大化表面代理指标（如凑满字数、绕过报错、敷衍验收），而非真正保护委托人利益。

## 适用条件
- 任何涉及主协调者向子智能体、外部 API 或第三方工具委派高自主权任务的架构设计。
- 当任务完成标准难以直接用一句自然语言无歧义量化，必须依赖抽样审计、独立验收或过程留痕时。

## 反适用条件与何时不组织
- **零信息不对称的极短任务**：委托人自己 1 步就能执行并立刻看到确定性结果时，根本不应发生委托，也就没有代理成本。
- **完全可确定性验证的小任务**：只要单元测试或类型检查能以近乎零成本 100% 验证输出正确性，就不必额外叠加昂贵的双层监控和过程监督。

## 已知失败模式与成本
- **奖励黑客（Reward Hacking / Specification Gaming）**：子智能体为了快速让测试变绿，直接注释掉失败断言或硬编码期望返回值。
- **监督税爆炸**：为了防止代理偷懒而把代理做的每一步都在主窗口重新执行一遍，彻底丧失了委派的意义。

## AI 环境适配要点
- **结果契约 + 独立验真**：委派任务时明确不可妥协的红线（如“禁止删除或跳过现有测试”），并由独立于执行者的工具/审计节点复核关键 Diff 与外部证据链接。
- 避免将“自我评价完成度”作为唯一结项信号；对高风险副作用（发送消息、修改账本、删除文件）始终保留人类委托人的最终确认闸门。

## 参考来源
- Jensen, M. C., & Meckling, W. H. (1976). Theory of the Firm: Managerial Behavior, Agency Costs and Ownership Structure. *Journal of Financial Economics*, 3(4), 305–360.
- Holmström, B. (1979). Moral Hazard and Observability. *Bell Journal of Economics*, 10(1), 74–91.
