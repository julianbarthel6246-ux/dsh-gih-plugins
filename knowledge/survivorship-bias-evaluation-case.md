---
id: survivorship-bias-evaluation-case
title: 失败案例：幸存者偏差与沉默样本盲区
type: case-study
disciplines:
  - scientific-method
  - economics-operations-research
alt_labels:
  - Survivorship Bias
  - 缺失分母陷阱
  - Abraham Wald Armor Lesson
status: verified
license_basis: original-synthesis
related_capabilities:
  - data.stat.statsmodels
  - math.stat.bootstrap
  - agent.pattern.cross_verify
evidence_grade: high
---

## 核心思想
仅基于“成功存活下来/被系统记录下来/排名靠前”的样本进行归因与优化，而忽略了已经失败、流失、超时报错或从未进入视野的**沉默分母**，会得出系统性颠倒的因果结论。正如沃德（Abraham Wald）指出的那样，返航轰炸机上布满弹孔的部位反而是“中弹还能飞回来”的地方，真正致命的盲区恰恰在那些**看不见弹孔的返航样本缺失处**。

## 适用条件
- 复盘成功案例库、提示词模板、工具调用成功率或外部产品评测榜单时，主动追问“那些失败、被抛弃、404 或中途退出的样本在哪里？”。
- 评估 RAG/搜索召回结果时，警惕只看排在前 5 条且易抓取的公开 SEO 文章。

## 反适用条件与何时不组织
- **全量无删失确定性样本**：若已枚举并完整校验了全部对象（如对一个仓库里的全部 81 个文件逐一运行 `validate-assets.js`），则不存在抽样幸存者偏差。

## 已知失败模式与成本
- **抄错成功学**：模仿头部开源项目的重型微服务架构，忽略了大量同样尝试过重型架构却在早期夭折的中小项目。
- **报喜不报忧的经验库**：只把成功执行的 Trace 存入记忆库，从不记录失败死胡同与反例，导致后续任务反复踩同一个坑。

## AI 环境适配要点
- **同时沉淀正例与反例（Failures & Dead Ends）**：记录明确验证失败的路径与触发原因，防止新智能体盲目重走。
- 在做定量比较或基准评估前，强制核查**分母完整性**（总任务数、超时数、跳过数、被过滤数），禁止只报告“已成功完成子集的平均分”。

## 参考来源
- Wald, A. (1943). *A Method of Estimating Plane Vulnerability Based on Damage of Survivors*. Statistical Research Group, Columbia University.
