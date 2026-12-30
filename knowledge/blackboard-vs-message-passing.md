---
id: blackboard-vs-message-passing
title: 黑板共享状态 vs 消息传递协作权衡
type: pattern
disciplines:
  - ai-computer-science
alt_labels:
  - Blackboard Architecture
  - Message Passing
status: verified
license_basis: original-synthesis
related_capabilities:
  - agent.pattern.blackboard
  - agent.team.board
evidence_grade: high
---

## 核心思想
多智能体协作有两条主路线：黑板模式通过读写共享结构化状态解耦参与者，适合异步接力与共享产物；消息传递通过显式点对点/广播通信适合紧密协商与流水线交接。

## 适用条件
- 选择多智能体协作通信机制，避免把冗长聊天记录四处转发。

## 反适用条件与何时不组织
- 单智能体可直接完成的任务无需引入任何协作总线。

## 已知失败模式与成本
- 黑板缺少版本锁导致写覆盖；消息传递在多对多场景下引发上下文爆炸。

## AI 环境适配要点
共享任务进度与中间产物优先写带 CAS 版本锁的黑板（org_manage blackboard_*），定向派单与验收回传使用精炼结构化消息。

## 参考来源
- Nii, H. P. (1986). Blackboard Systems (AI Magazine).
- Hewitt, C. et al. (1973). Actor Formalism.