---
id: psychological-safety-error-reporting
title: 心理安全与无责备错误上报机制
type: principle
disciplines:
  - organization-management
  - cognitive-science
alt_labels:
  - Psychological Safety
  - Blameless Postmortem
  - 错误透明化
status: verified
license_basis: original-synthesis
related_capabilities:
  - agent.pattern.cross_verify
  - mem.experience.dual_layer
  - swe.test.pytest
evidence_grade: high
---

## 核心思想
高绩效团队并不一定“犯错更少”，而是**更早、更诚实地暴露错误**。当系统对报错、质疑和不确定性施加惩罚（显性或隐性）时，个体会倾向于掩盖缺陷、粉饰报告或盲目迎合权威；只有当“承认不知道/报告失败”本身受到制度保护和激励时，系统才能捕获早期弱信号并完成纠错学习。

## 适用条件
- 高不确定性探索、复杂系统故障排查及需要独立红队质疑的评审流程。
- 多智能体协作中，防止子智能体为了“讨好协调者”而隐藏工具报错、编造缺失数据或强行给出虚假确定性结论。

## 反适用条件与何时不组织
- **无客观责任与验证边界的“滥好人氛围”**：心理安全不等于降低质量标准或放弃纠错；缺少严格验收标准的“安全”会退化为平庸与相互包庇。
- **确定性低风险小任务**：无需专门构建冗长的“无责备复盘会议”或红队安抚提示词，直接跑校验即可。

## 已知失败模式与成本
- **模型谄媚与掩盖（Sycophancy & Silent Failure）**：当提示词强调“必须给出完整答案、不允许失败”时，LLM 会倾向于伪造引用、吞掉异常输出或过度自信地掩盖缺口。
- **狼来了噪声**：若缺乏严重度分级，上报通道可能被大量无关紧要的自我怀疑淹没，干扰主流程推进。

## AI 环境适配要点
- 在子智能体系统契约中显式奖励诚实缺口报告（如单独设立 `UNVERIFIED / GAPS:` 栏位），明确“标注无法验证优于编造结论”。
- 严禁在提示词中使用“不惜一切代价完成”等诱发越权或掩盖错误的表述；使用自动化日志与工具退出码作为无情绪的客观反馈源。

## 参考来源
- Edmondson, A. (1999). Psychological Safety and Learning Behavior in Work Teams. *Administrative Science Quarterly*, 44(2), 350–383.
- Dekker, S. (2012). *Just Culture: Balancing Safety and Accountability*. Ashgate.
