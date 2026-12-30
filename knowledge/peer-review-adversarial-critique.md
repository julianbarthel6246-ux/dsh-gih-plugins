---
id: peer-review-adversarial-critique
title: 同行评议与对抗性批判
type: pattern
disciplines:
  - scientific-method
alt_labels:
  - 红队评审与建设性反驳
  - Peer Review & Red-Teaming
status: verified
license_basis: original-synthesis
related_capabilities:
  - agent.pattern.cross_verify
  - llm.route.pi_ai
evidence_grade: high
---

## 核心思想
借助独立视角与明确的反驳任务（寻找反例、边界条件与隐含假设漏洞），打破创作者的确认偏差，在成果发布前暴露系统性缺陷。

## 适用条件
- 复杂架构评审、关键代码审查或重要论证。
- 生成者已投入大量沉没成本、存在自我辩护倾向。

## 反适用条件与何时不组织
- 探索早期创意发散阶段，或可通过确定性测试直接验证的场景。

## 已知失败模式与成本
- 无休止挑刺拖垮交付；或礼貌性橡皮图章沦为形式主义。

## AI 环境适配要点
为审查者提供冷启动独立会话与逆向目标（“假设方案会失败，找出最致命三点”），并要求给出可验证的缺陷证据。

## 参考来源
- Popper, K. (1959). The Logic of Scientific Discovery.
- Klein, G. (2007). Performing a Project Premortem (HBR).