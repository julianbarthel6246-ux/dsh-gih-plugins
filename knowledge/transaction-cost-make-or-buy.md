---
id: transaction-cost-make-or-buy
title: 交易成本理论：复用现成能力 vs 自建能力
type: principle
disciplines:
  - economics-operations-research
alt_labels:
  - Make-or-Buy Decision
  - Transaction Cost Economics
status: verified
license_basis: original-synthesis
related_capabilities:
  - meta.creator.plugin
  - mcp.client.core
evidence_grade: high
---

## 核心思想
组织边界取决于内部构建/协调成本与外部搜寻、适配及验证成本的比较：接口标准、复用度高时优先复用现成能力；高度专用、低摩擦时适合自建临时能力。

## 适用条件
- 权衡“安装/调用外部 MCP 与插件”还是“用 cap_create 编写轻量临时脚本”。

## 反适用条件与何时不组织
- 极简一次性操作，直接完成远快于反复权衡。

## 已知失败模式与成本
- NIH 综合征重复造轮子，或过度依赖不透明外部服务导致脆弱锁定。

## AI 环境适配要点
标准通用能力优先复用目录中的成熟 MCP/插件；高度定制的轻量数据转换或计算优先在沙箱中即时生成临时脚本。

## 参考来源
- Coase, R. H. (1937). The Nature of the Firm.
- Williamson, O. E. (1975). Markets and Hierarchies.