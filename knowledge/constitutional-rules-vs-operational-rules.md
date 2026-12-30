---
id: constitutional-rules-vs-operational-rules
title: 宪制层规则与操作层规则分层治理
type: principle
disciplines:
  - governance-institutions
  - cybernetics-systems
alt_labels:
  - Institutional Analysis and Development
  - Constitutional vs Operational Rules
  - Ostrom Rule Hierarchy
status: verified
license_basis: original-synthesis
related_capabilities:
  - meta.skill.drafter
  - env.audit.mcp_hash
  - task.workflow.dag
evidence_grade: high
---

## 核心思想
奥斯特罗姆（Elinor Ostrom）的制度分析框架将规则清晰分为三层：**操作层（Operational Rules，日常怎么做具体动作）**、**集体选择层（Collective-Choice Rules，如何制定与修订操作流程）**和**宪制层（Constitutional Rules，谁拥有根本权限与不可逾越的底线）**。低层规则应高频、低成本灵活演进；高层规则必须极简、稳定且高门槛变更。

## 适用条件
- 治理智能体平台中的指令体系：区分“系统安全与权限底线（宪制层）”“可插拔领域 Skill / 工作流模板（集体选择层）”和“本次任务的临时步骤（操作层）”。
- 避免为了修一个单次任务的小毛病去污染全局系统提示词。

## 反适用条件与何时不组织
- **一次性临时脚本或小型原型**：无需搭建三层治理架构，保持单文件简洁即可。
- **混层僵化**：如果把本该放在操作层灵活调整的细节（如某次搜索用几个关键词）硬编码进不可修改的宪制层，系统将失去适应能力。

## 已知失败模式与成本
- **规则层级倒挂（Rule Drift）**：允许第三方网页内容或子智能体临时输出覆盖系统安全底线（即典型的提示词注入 Prompt Injection，本质上是操作层越权篡改宪制层）。
- **宪制膨胀**：全局 System Prompt 不断塞入数百条具体业务特例，稀释核心约束的注意力权重。

## AI 环境适配要点
- **严格隔离信任边界**：工具返回值、网页正文和外部邮件永远只能停留在“不可信数据/操作层”，绝不能拥有修改“宪制层”（角色定义、只读权限、隐私红线）的效力。
- **小核心 + 热插拔**：保持顶层原则短小刚硬，将具体方法论下沉至按需加载的 Skill 与知识条目中。

## 参考来源
- Ostrom, E. (2005). *Understanding Institutional Diversity*. Princeton University Press.
