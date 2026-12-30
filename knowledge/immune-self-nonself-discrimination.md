---
id: immune-self-nonself-discrimination
title: 免疫系统自我/非我识别与异常隔离
type: pattern
disciplines:
  - biology-complex-systems
alt_labels:
  - Self-Nonself Discrimination
  - 信任边界与异常隔离
status: verified
license_basis: original-synthesis
related_capabilities:
  - env.audit.mcp_hash
  - core.container.docker
evidence_grade: medium
---

## 核心思想
生物免疫系统通过区分“自我（可信指令/核心）”与“非我（外部不可信输入）”定向隔离异常，同时维持免疫耐受避免误伤正常活动。

## 适用条件
- 处理第三方网页、外部工具描述、社区插件与模型生成临时代码。

## 反适用条件与何时不组织
- 封闭纯本地可信计算中过度拦截会引发“自身免疫式”效率瘫痪。

## 已知失败模式与成本
- 身份混淆导致外部文本劫持控制流，或规则过于严苛频频误拦正常探索。

## AI 环境适配要点
保持清晰的信任分级（T0-T3）与数据/指令边界，在低风险探索中保持宽松，在跨越持久化/外发边界时保持清醒。

## 参考来源
- Burnet, F. M. (1959). The Clonal Selection Theory of Acquired Immunity.