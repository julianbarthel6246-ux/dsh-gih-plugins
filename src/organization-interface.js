/**
 * Autonomous Organization Interface (GIH-DSH v3.1 — Mainlines 1-5).
 * Exposes 9 lean, optional meta-tools to the model with zero coercive workflow tags,
 * single-source `ORG_ACTION_DESCRIPTORS` + `describe_action`, full experience
 * challenge/refute/forget lifecycle, modular `view:"practice"` org knowledge,
 * v2 multi-agent plans, and real DSH collaboration receipt binding.
 */

import { readFileSync } from 'node:fs';
import { runGraph } from './native-graph.js';
import { inputContract } from './local-tools.js';
import { WORK_MODE_COPY } from './work-mode.js';
import { OrganizationPlanManager } from './organization-plan.js';
import { DshCollaborationBridge, probeHostCollaborationCapabilities } from './dsh-collaboration.js';
import { ReviewSessionManager } from './review-session.js';
import { ExternalSourceLedger } from './resource-sources.js';
import { WorkBatchManager } from './work-batch.js';
import { SessionReportBuffer } from './session-report.js';
import { allocateDshChildName } from './runtime/correlation.js';

const BUNDLE_VERSION = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;

/**
 * Single authoritative action descriptor table for `org_manage`.
 * Drives `describe_action`, parameter hints, and regression tests.
 */
export const ORG_ACTION_DESCRIPTORS = Object.freeze({
  describe_action: {
    category: 'meta',
    summary: '查看 org_manage 某个动作的必填字段、最小示例、副作用与错误码，或分页列出动作索引。',
    required: [],
    optional: ['name', 'category', 'offset', 'limit'],
    mutatesState: false,
    nextStepVisibility: 'immediate',
    errorCodes: ['ACTION_NOT_FOUND'],
    example: { action: 'describe_action', params: { name: 'activate_tools' } },
  },
  activate_tools: {
    category: 'tools',
    summary: '申请启用一个或多个已安装的 optional 本地工具，下一次 ToolStep 才可能出现在宿主声明中。',
    required: ['ids'],
    optional: [],
    mutatesState: true,
    nextStepVisibility: 'next_tool_step',
    errorCodes: ['not_found', 'not_installed', 'unbound', 'managed_by_host', 'disabled', 'not_authorized', 'max_active_tools_reached'],
    example: { action: 'activate_tools', params: { ids: ['gih_tokenize'] } },
  },
  deactivate_tools: {
    category: 'tools',
    summary: '撤回当前代理已激活的可选工具，下一步生效。',
    required: ['ids'],
    optional: [],
    mutatesState: true,
    nextStepVisibility: 'next_tool_step',
    errorCodes: [],
    example: { action: 'deactivate_tools', params: { ids: ['gih_tokenize'] } },
  },
  check_graph: {
    category: 'compute',
    summary: '静态检查本地计算图结构与成员可用性，不执行任何工具（executed=false）。',
    required: ['graph'],
    optional: ['input'],
    mutatesState: false,
    nextStepVisibility: 'immediate',
    errorCodes: ['INVALID_GRAPH', 'TOOL_NOT_VISIBLE'],
    example: { action: 'check_graph', params: { input: { text: 'a b' }, graph: { op: 'call', capability: 'gih_tokenize' } } },
  },
  run_graph: {
    category: 'compute',
    summary: '执行由本代理当前已激活且可见的本地计算工具组成的计算图，不启动宿主子代理。',
    required: ['graph'],
    optional: ['input'],
    mutatesState: false,
    nextStepVisibility: 'immediate',
    errorCodes: ['INVALID_GRAPH', 'TOOL_NOT_VISIBLE', 'OUTPUT_LIMIT_EXCEEDED'],
    example: { action: 'run_graph', params: { input: { text: 'a b' }, graph: { op: 'call', capability: 'gih_tokenize' } } },
  },
  sketch_org: {
    category: 'org_plan',
    summary: '创建组织方案草图（支持 v2 方案 `params.plan` 或旧版 `nodes/edges`）。不启动任何代理。',
    required: [],
    optional: ['plan', 'opKey', 'id', 'nodes', 'edges'],
    mutatesState: true,
    nextStepVisibility: 'immediate',
    errorCodes: ['INVALID_PLAN', 'PLAN_ALREADY_EXISTS', 'INVALID_TASK_DEPENDENCY', 'HARD_DEPENDENCY_CYCLE', 'DANGLING_TASK_OWNER', 'INVALID_LIMIT', 'DEPTH_LIMIT_EXCEEDED', 'OP_KEY_CONFLICT'],
    example: { action: 'sketch_org', params: { plan: { schemaVersion: 2, planId: 'pair-check', goal: { objective: '只读核对总额' }, roles: [{ id: 'lead', duty: '整合', binding: 'self' }], relations: [], tasks: [{ id: 't1', owner: 'lead', output: '汇总', dependsOn: [] }] } } },
  },
  check_org: {
    category: 'org_plan',
    summary: '检查 v2 组织方案的引用完整性、强依赖环、角色覆盖、目标版本与当前宿主协作能力。',
    required: ['planId'],
    optional: ['revision'],
    mutatesState: false,
    nextStepVisibility: 'immediate',
    errorCodes: ['PLAN_NOT_FOUND', 'REVISION_MISMATCH', 'HARD_DEPENDENCY_CYCLE'],
    example: { action: 'check_org', params: { planId: 'pair-check', revision: 1 } },
  },
  activate_org: {
    category: 'org_plan',
    summary: '原子应用已校验组织方案（支持 v2 `planId` 或旧版 `draftId`）。返回 plan_applied / executed=false / agentsStarted=0。',
    required: [],
    optional: ['planId', 'revision', 'opKey', 'draftId'],
    mutatesState: true,
    nextStepVisibility: 'immediate',
    errorCodes: ['PLAN_NOT_FOUND', 'PLAN_CLOSED', 'REVISION_CONFLICT', 'OP_KEY_CONFLICT', 'INVALID_OR_DUPLICATE_NODE'],
    example: { action: 'activate_org', params: { planId: 'pair-check', revision: 1 } },
  },
  prepare_assignment: {
    category: 'collaboration',
    summary: '为方案中的指定任务生成可编辑职责摘要、候选原生工具与不可硬保证约束。独立核验时请在派工前用 inputMaterial 绑定材料，异构字段用 outputContract 约定来源路径和运算。projections 为兼容别名。此动作不启动代理，不替用户授权。',
    required: ['planId', 'taskId'],
    optional: ['revision', 'requestedIsolation', 'readOnlyRequired', 'outputContract', 'projections', 'inputMaterial'],
    mutatesState: true,
    nextStepVisibility: 'immediate',
    errorCodes: ['PLAN_NOT_FOUND', 'PLAN_CLOSED', 'TASK_NOT_FOUND', 'REVISION_MISMATCH'],
    example: { action: 'prepare_assignment', params: { planId: 'pair-check', revision: 1, taskId: 'ta', outputContract: { total: { sourcePath: 'amounts', op: 'sum_values' } } } },
  },
  bind_assignment: {
    category: 'collaboration',
    summary: '将本上下文真实观测到的 DSH 宿主回执引用（receiptRef）关联到任务分配。拒绝伪造 started=true。',
    required: ['assignmentId', 'receiptRef'],
    optional: ['childSessionId', 'runId', 'planId', 'planRevision'],
    mutatesState: true,
    nextStepVisibility: 'immediate',
    errorCodes: ['ASSIGNMENT_NOT_FOUND', 'PLAN_MISMATCH', 'PLAN_REVISION_MISMATCH', 'UNVERIFIED_RECEIPT_REF', 'RECEIPT_IS_ERROR', 'PARENT_SESSION_MISMATCH', 'RECEIPT_ALREADY_BOUND', 'INVALID_CHILD_SESSION', 'UNOBSERVED_CHILD_SESSION', 'IDENTITY_MISMATCH', 'IDENTITY_UNRESOLVED', 'UNOBSERVED_RUN_ID', 'CHILD_SESSION_CONFLICT'],
    example: { action: 'bind_assignment', params: { assignmentId: 'asgn_xxx', receiptRef: 'rcpt_subagent_1' } },
  },
  org_status: {
    category: 'collaboration',
    summary: '查看方案的计划角色、已关联真实身份、唯一参与者数、运行次数、产物、未决异议与降级原因。',
    required: ['planId'],
    optional: [],
    mutatesState: false,
    nextStepVisibility: 'immediate',
    errorCodes: ['PLAN_NOT_FOUND'],
    example: { action: 'org_status', params: { planId: 'pair-check' } },
  },
  revise_org: {
    category: 'org_plan',
    summary: '按 expectedRevision 在副本上校验并原子修订 v2 方案（增删角色/关系/任务、换负责人、升级 goal.version、记录异议或缩编）。',
    required: ['planId', 'expectedRevision', 'changes'],
    optional: ['reason', 'opKey'],
    mutatesState: true,
    nextStepVisibility: 'immediate',
    errorCodes: ['PLAN_NOT_FOUND', 'PLAN_CLOSED', 'REVISION_CONFLICT', 'ROLE_NOT_FOUND', 'TASK_NOT_FOUND', 'INVALID_GOAL_VERSION', 'GOAL_VERSION_REGRESSION', 'HARD_DEPENDENCY_CYCLE', 'TOO_MANY_DISSENTS', 'DUPLICATE_DISSENT_ID', 'OP_KEY_CONFLICT'],
    example: { action: 'revise_org', params: { planId: 'pair-check', expectedRevision: 1, changes: { downscaleToSingle: 'lead' }, reason: '单人收尾' } },
  },
  close_org: {
    category: 'org_plan',
    summary: '关闭本地组织安排，列出仍在途的宿主任务和未核对结果；不宣称宿主任务已停止。',
    required: ['planId'],
    optional: ['expectedRevision'],
    mutatesState: true,
    nextStepVisibility: 'immediate',
    errorCodes: ['PLAN_NOT_FOUND', 'REVISION_CONFLICT'],
    example: { action: 'close_org', params: { planId: 'pair-check', expectedRevision: 2 } },
  },
  record_deliverable: {
    category: 'collaboration',
    summary: '登记参与者提交的结果摘要、可选结构化输出与 inputRef，生成绑定内容的 contentHash。事后给出的映射可复算，单独不能通过独立验收。旧版 goalVersion 自动归入历史。',
    required: ['assignmentId', 'summary'],
    optional: ['goalVersion', 'planRevision', 'structuredOutput', 'projections', 'inputRef', 'inputMaterial', 'inputTransform', 'artifactRef', 'producerChildSessionId', 'producerRunId', 'evidenceSource'],
    mutatesState: true,
    nextStepVisibility: 'immediate',
    errorCodes: ['ASSIGNMENT_NOT_FOUND', 'PLAN_CLOSED', 'INVALID_GOAL_VERSION', 'FUTURE_GOAL_VERSION', 'INVALID_PRODUCER_RUN'],
    example: { action: 'record_deliverable', params: { assignmentId: 'asgn_xxx', goalVersion: 1, inputRef: 'orders_csv_v1', structuredOutput: { total: 250, count: 3 }, summary: '逐行合计 250，共 3 条记录' } },
  },
  record_verification: {
    category: 'collaboration',
    summary: '路径 A：为当前交付物登记绑定 resultId、contentHash、taskId 与 goalVersion 的独立核验证明（来自已观测独立运行或回执）。',
    required: ['assignmentId', 'resultId', 'checks', 'passed'],
    optional: ['verifierRunId', 'verifierReceiptRef', 'verifierRole', 'summary'],
    mutatesState: true,
    nextStepVisibility: 'immediate',
    errorCodes: ['ASSIGNMENT_NOT_FOUND', 'PLAN_CLOSED', 'DELIVERABLE_NOT_FOUND', 'STALE_GOAL_VERSION', 'MISSING_PRODUCER_EVIDENCE', 'INVALID_VERIFICATION_RESULT', 'MISSING_VERIFICATION_CHECKS', 'INVALID_VERIFICATION_CHECKS', 'INCONSISTENT_VERIFICATION_CHECKS', 'UNOBSERVED_VERIFIER_RUN', 'UNOBSERVED_VERIFIER_RECEIPT', 'VERIFIER_RUN_INTERRUPTED', 'NON_INDEPENDENT_VERIFIER', 'VERIFIER_IDENTITY_MISMATCH', 'MISSING_VERIFIER_PROVENANCE', 'UNRELATED_VERIFIER_SCOPE', 'STALE_VERIFIER_GOAL_VERSION'],
    example: { action: 'record_verification', params: { assignmentId: 'asgn_xxx', resultId: 'res_xxx', verifierRunId: 'run_check_1', checks: [{ name: 'total', passed: true, expected: 250, actual: 250 }], passed: true, summary: '独立核验一致' } },
  },
  compare_deliverables: {
    category: 'collaboration',
    summary: '路径 B：由可信结构化比对器比对同一计划、同一 goalVersion 与同一 inputRef 下两个独立会话交付物的字段并生成不可变比对记录。',
    required: ['primaryAssignmentId', 'primaryResultId', 'peerAssignmentId', 'peerResultId'],
    optional: ['fields', 'assertions'],
    mutatesState: true,
    nextStepVisibility: 'immediate',
    errorCodes: ['ASSIGNMENT_NOT_FOUND', 'PLAN_CLOSED', 'UNRELATED_VERIFIER_SCOPE', 'DELIVERABLE_NOT_FOUND', 'GOAL_VERSION_MISMATCH', 'STALE_GOAL_VERSION', 'MISSING_INPUT_REF', 'INPUT_REF_MISMATCH', 'MISSING_PRODUCER_EVIDENCE', 'NON_INDEPENDENT_PRODUCERS', 'UNOBSERVED_CHILD_SESSION', 'VERIFIER_RUN_INTERRUPTED', 'STALE_VERIFIER_GOAL_VERSION', 'MISSING_STRUCTURED_OUTPUT'],
    example: { action: 'compare_deliverables', params: { primaryAssignmentId: 'asgn_a', primaryResultId: 'res_a', peerAssignmentId: 'asgn_b', peerResultId: 'res_b', fields: ['sumAll', 'dup001'] } },
  },
  accept_deliverable: {
    category: 'collaboration',
    summary: '基于唯一 resultId、显式 passed:true 与绑定当前交付物内容的核验证明将单条产物标记为 accepted（independent_verification 仅接受路径 A/B 绑定记录）。',
    required: ['assignmentId', 'resultId', 'passed', 'checkSummary'],
    optional: ['taskId', 'verifiedBy', 'goalVersion', 'planRevision', 'verificationType', 'verificationRef'],
    mutatesState: true,
    nextStepVisibility: 'immediate',
    errorCodes: ['ASSIGNMENT_NOT_FOUND', 'PLAN_CLOSED', 'ACCEPTANCE_REQUIRES_EXPLICIT_PASS', 'ACCEPTANCE_REQUIRES_CHECK', 'RESULT_ID_REQUIRED', 'TASK_MISMATCH', 'INVALID_VERIFICATION_TYPE', 'DELIVERABLE_NOT_FOUND', 'GOAL_VERSION_MISMATCH', 'STALE_GOAL_VERSION', 'PLAN_REVISION_MISMATCH', 'ALREADY_ACCEPTED', 'MISSING_VERIFICATION_EVIDENCE', 'UNRELATED_VERIFIER_SCOPE', 'STALE_VERIFIER_GOAL_VERSION', 'VERIFICATION_FAILED', 'VERIFICATION_CONTENT_MISMATCH'],
    example: { action: 'accept_deliverable', params: { assignmentId: 'asgn_xxx', resultId: 'res_xxx', passed: true, verifiedBy: 'group_exec', verificationType: 'independent_verification', verificationRef: 'cmp_xxx', checkSummary: '与独立复算结构化比对 250 一致' } },
  },
  prepare_review: {
    category: 'review',
    summary: '确定待评议对象（deliverable/experience/plan）及当前冻结版本，返回 reviewId、可编辑说明与宿主能力限制；不启动会话、不修改目标。',
    required: ['target'],
    optional: ['focus', 'scope', 'independenceDisclosure', 'externalBackend', 'includeJudgmentPrinciple', 'channelAlreadyHasPrinciple', 'promptsDisabled', 'opKey'],
    mutatesState: true,
    nextStepVisibility: 'immediate',
    errorCodes: ['SESSION_RESTARTED_UNAVAILABLE', 'MAX_OPEN_REVIEWS_EXCEEDED', 'INVALID_REVIEW_TARGET', 'TARGET_FORGOTTEN', 'TARGET_STORE_UNAVAILABLE', 'TARGET_NOT_FOUND', 'REVISION_MISMATCH', 'OP_KEY_CONFLICT', 'SESSION_BYTE_BUDGET_EXCEEDED'],
    example: { action: 'prepare_review', params: { target: { kind: 'deliverable', assignmentId: 'asgn_xxx', resultId: 'res_xxx' }, focus: '核对 001 编号是否重复' } },
  },
  record_judgment: {
    category: 'review',
    summary: '登记本调用者的评议意见、转述或显式采纳决策（允许 replyTo 与 dissentRef）；拒绝调用方自填宿主作者、运行、权限或通过标记。',
    required: ['reviewId'],
    optional: ['sourceType', 'stance', 'summary', 'reasoning', 'checkedScope', 'evidenceRefs', 'dissentRef', 'replyTo', 'suggestedAction', 'decision', 'structured', 'opKey'],
    mutatesState: true,
    nextStepVisibility: 'immediate',
    errorCodes: ['SESSION_RESTARTED_UNAVAILABLE', 'FORBIDDEN_SELF_ATTESTATION', 'INVALID_SOURCE_TYPE', 'REVIEW_NOT_FOUND', 'REVIEW_CLOSED', 'INVALID_STANCE', 'MAX_JUDGMENTS_EXCEEDED', 'INVALID_REPLY_TO', 'INVALID_STRUCTURED_JUDGMENT', 'STRUCTURED_JUDGMENT_TOO_LARGE', 'INVALID_DECISION_ACTOR', 'INVALID_DISSENT_ACK', 'OP_KEY_CONFLICT', 'SESSION_BYTE_BUDGET_EXCEEDED'],
    example: { action: 'record_judgment', params: { reviewId: 'rev_xxx', stance: 'disagree', summary: '存在重复条目，未去重总额与初稿不一致', reasoning: '按原始数据逐行核对' } },
  },
  review_status: {
    category: 'review',
    summary: '按 reviewId（或省略以列出全部）查看当前冻结目标、实时过期状态、来源分层的意见列表、未决异议与宿主可验证范围；不自动继续或代替认可。',
    required: [],
    optional: ['reviewId'],
    mutatesState: false,
    nextStepVisibility: 'immediate',
    errorCodes: ['REVIEW_NOT_FOUND'],
    example: { action: 'review_status', params: { reviewId: 'rev_xxx' } },
  },
  close_review: {
    category: 'review',
    summary: '幂等关闭本次评议，保留必要历史与异议并释放临时映射；不自动裁定、不升级经验、不停止宿主子会话。',
    required: ['reviewId'],
    optional: ['reason', 'expectedRevision', 'opKey'],
    mutatesState: true,
    nextStepVisibility: 'immediate',
    errorCodes: ['SESSION_RESTARTED_UNAVAILABLE', 'REVIEW_NOT_FOUND', 'REVIEW_REVISION_CONFLICT', 'OP_KEY_CONFLICT'],
    example: { action: 'close_review', params: { reviewId: 'rev_xxx', reason: '已完成复核并记录分歧' } },
  },
  challenge_experience: {
    category: 'experience',
    summary: '对已有经验提出质疑（无需先有反例轨迹），标为有争议但不覆写原结论。',
    required: ['id', 'reason'],
    optional: ['expectedRevision', 'checkToRun', 'challenger'],
    mutatesState: true,
    nextStepVisibility: 'immediate',
    errorCodes: ['EXPERIENCE_NOT_FOUND', 'REVISION_CONFLICT', 'MISSING_REASON'],
    example: { action: 'challenge_experience', params: { id: 'exp_xxx', reason: '未覆盖无空格中文短语' } },
  },
  refute_experience: {
    category: 'experience',
    summary: '使用同契约独立反例轨迹按登记时的原命题（claimSpec）反驳经验；禁止反驳时偷换指标或期望值，无结构化原命题的纯文本经验安全降级为待复核争议。',
    required: ['id', 'counterexampleTraceId', 'conflictBasis'],
    optional: ['expectedRevision', 'claim', 'independentCheck', 'applicability'],
    mutatesState: true,
    nextStepVisibility: 'immediate',
    errorCodes: ['EXPERIENCE_NOT_FOUND', 'UNKNOWN_COUNTEREXAMPLE_TRACE', 'CONTRACT_MISMATCH', 'NON_INDEPENDENT_TRACE', 'CLAIM_SPEC_MISMATCH', 'APPLICABILITY_MISMATCH', 'UNSTRUCTURED_EXPERIENCE_REQUIRES_REVIEW', 'CONTRADICTION_NOT_VERIFIED'],
    example: { action: 'refute_experience', params: { id: 'exp_xxx', counterexampleTraceId: 'tr_yyy', conflictBasis: '同指标同适用条件反例违背原命题' } },
  },
  forget_experience: {
    category: 'experience',
    summary: '按 ID 遗忘单条经验（支持 dryRun 预览），清理正文、索引、学习缓存与无其他引用的本地证据，重复调用幂等。',
    required: ['id'],
    optional: ['expectedRevision', 'dryRun'],
    mutatesState: true,
    nextStepVisibility: 'immediate',
    errorCodes: ['INVALID_ID', 'REVISION_CONFLICT'],
    example: { action: 'forget_experience', params: { id: 'exp_xxx', dryRun: true } },
  },
  shed: {
    category: 'lifecycle',
    summary: '撤回当前代理选用的工具、清空本地组织图与方案草稿；自主档同时收回管理入口。返回在途宿主任务摘要。',
    required: [],
    optional: [],
    mutatesState: true,
    nextStepVisibility: 'next_tool_step',
    errorCodes: [],
    example: { action: 'shed' },
  },
  downscale_budget: {
    category: 'lifecycle',
    summary: '调低本代理的 maxActiveTools 或 maxContextTokens 预算上限。',
    required: [],
    optional: ['maxActiveTools', 'maxContextTokens'],
    mutatesState: true,
    nextStepVisibility: 'next_tool_step',
    errorCodes: ['INVALID_DOWNSCALE'],
    example: { action: 'downscale_budget', params: { maxActiveTools: 4 } },
  },
  status: {
    category: 'lifecycle',
    summary: '查看当前代理的已激活工具、冻结声明、拓扑节点数、v2 方案列表与观测快照。',
    required: [],
    optional: [],
    mutatesState: false,
    nextStepVisibility: 'immediate',
    errorCodes: [],
    example: { action: 'status' },
  },
  add_node: {
    category: 'topology_legacy',
    summary: '兼容动作：向旧版内部拓扑添加节点（仅记录草图，不启动代理）。',
    required: [],
    optional: ['id', 'kind', 'role', 'parentId', 'depth'],
    mutatesState: true,
    nextStepVisibility: 'immediate',
    errorCodes: [],
    example: { action: 'add_node', params: { id: 'worker_1', kind: 'capability', role: 'calc' } },
  },
  connect: {
    category: 'topology_legacy',
    summary: '兼容动作：连接旧版内部拓扑的两个节点。',
    required: ['from', 'to'],
    optional: ['relation', 'weight'],
    mutatesState: true,
    nextStepVisibility: 'immediate',
    errorCodes: [],
    example: { action: 'connect', params: { from: 'main', to: 'worker_1', relation: 'depends_on' } },
  },
  snapshot: {
    category: 'topology_legacy',
    summary: '保存当前工具、旧拓扑与 v2 组织方案的只读快照。',
    required: [],
    optional: [],
    mutatesState: true,
    nextStepVisibility: 'immediate',
    errorCodes: [],
    example: { action: 'snapshot' },
  },
  diff: {
    category: 'topology_legacy',
    summary: '比较当前状态与指定快照的差异。',
    required: ['snapshot_id'],
    optional: [],
    mutatesState: false,
    nextStepVisibility: 'immediate',
    errorCodes: [],
    example: { action: 'diff', params: { snapshot_id: 'snap_1' } },
  },
  rollback_topology: {
    category: 'topology_legacy',
    summary: '回滚内部工具、拓扑与 v2 组织方案到指定快照（无法撤销已发生的现实副作用）。',
    required: ['snapshot_id'],
    optional: [],
    mutatesState: true,
    nextStepVisibility: 'next_tool_step',
    errorCodes: [],
    example: { action: 'rollback_topology', params: { snapshot_id: 'snap_1' } },
  },
  topology_analyze: {
    category: 'topology_legacy',
    summary: '分析旧版内部拓扑的环路、关键路径并输出 Mermaid/DOT。',
    required: [],
    optional: [],
    mutatesState: false,
    nextStepVisibility: 'immediate',
    errorCodes: [],
    example: { action: 'topology_analyze' },
  },
  blackboard_write: {
    category: 'blackboard',
    summary: '向本代理本地黑板写入键值（不默认跨代理共享）。',
    required: ['key', 'value'],
    optional: ['owner', 'status', 'expectedVersion'],
    mutatesState: true,
    nextStepVisibility: 'immediate',
    errorCodes: [],
    example: { action: 'blackboard_write', params: { key: 'draft', value: 'v1' } },
  },
  blackboard_claim: {
    category: 'blackboard',
    summary: '在本代理本地黑板上声明条目认领。',
    required: ['key', 'owner'],
    optional: [],
    mutatesState: true,
    nextStepVisibility: 'immediate',
    errorCodes: [],
    example: { action: 'blackboard_claim', params: { key: 'draft', owner: 'a' } },
  },
  blackboard_read: {
    category: 'blackboard',
    summary: '读取本代理本地黑板条目。',
    required: [],
    optional: ['key', 'status'],
    mutatesState: false,
    nextStepVisibility: 'immediate',
    errorCodes: [],
    example: { action: 'blackboard_read' },
  },
  trace_form: {
    category: 'knowledge',
    summary: '正向追踪组织形态 -> 机制 -> DSH 操作映射。',
    required: ['formId'],
    optional: [],
    mutatesState: false,
    nextStepVisibility: 'immediate',
    errorCodes: [],
    example: { action: 'trace_form', params: { formId: 'form_blinded_peer_review' } },
  },
  trace_dsh_op: {
    category: 'knowledge',
    summary: '反向追踪 DSH 操作 -> 机制 -> 组织形态。',
    required: ['dshOpId'],
    optional: ['offset', 'limit'],
    mutatesState: false,
    nextStepVisibility: 'immediate',
    errorCodes: [],
    example: { action: 'trace_dsh_op', params: { dshOpId: 'dsh_op_direct_solve' } },
  },
  diagnose_antipattern: {
    category: 'knowledge',
    summary: '按症状检索组织反模式及对应的缓解机制。',
    required: [],
    optional: ['query', 'limit'],
    mutatesState: false,
    nextStepVisibility: 'immediate',
    errorCodes: [],
    example: { action: 'diagnose_antipattern', params: { query: '过早收敛' } },
  },
  filter_forms: {
    category: 'knowledge',
    summary: '按学科、集中度、并行度等维度筛选组织形态。',
    required: [],
    optional: ['discipline', 'centralization', 'autonomy', 'parallelism', 'context_cost', 'reversibility', 'offset', 'limit'],
    mutatesState: false,
    nextStepVisibility: 'immediate',
    errorCodes: [],
    example: { action: 'filter_forms', params: { discipline: 'scientific-method' } },
  },
  plan_activation: {
    category: 'tools',
    summary: '按注册元数据生成依赖激活建议（以运行时权限为准）。',
    required: ['ids'],
    optional: ['context'],
    mutatesState: false,
    nextStepVisibility: 'immediate',
    errorCodes: [],
    example: { action: 'plan_activation', params: { ids: ['gih_csv_parse'] } },
  },
  suggest_alternatives: {
    category: 'tools',
    summary: '查询指定能力的替代候选。',
    required: ['id'],
    optional: ['context'],
    mutatesState: false,
    nextStepVisibility: 'immediate',
    errorCodes: [],
    example: { action: 'suggest_alternatives', params: { id: 'gih_tokenize' } },
  },
  model_route: {
    category: 'advisory',
    summary: '按模型目录给出只读路由建议（executed=false）。',
    required: [],
    optional: ['taskType', 'constraints'],
    mutatesState: false,
    nextStepVisibility: 'immediate',
    errorCodes: [],
    example: { action: 'model_route', params: { taskType: 'coding' } },
  },
  model_verify_pair: {
    category: 'advisory',
    summary: '按模型目录推荐交叉复核配对（executed=false）。',
    required: ['primaryModelId'],
    optional: ['constraints'],
    mutatesState: false,
    nextStepVisibility: 'immediate',
    errorCodes: [],
    example: { action: 'model_verify_pair', params: { primaryModelId: 'deepseek-r1' } },
  },
  ledger_verify: {
    category: 'advisory',
    summary: '校验内部事件账本哈希链完整性。',
    required: [],
    optional: [],
    mutatesState: false,
    nextStepVisibility: 'immediate',
    errorCodes: [],
    example: { action: 'ledger_verify' },
  },
  preview_batch: {
    category: 'batch',
    summary: '只读预览一批任务的并行可行性、并发余量、写集合冲突与 time_quality 双目标分层（executed=false, agentsStarted=0）。',
    required: ['planId'],
    optional: ['revision', 'goalVersion', 'taskIds', 'taskPreference', 'timeEstimates', 'deadlineMs', 'readOnlyRequired', 'advisorTaskIds'],
    mutatesState: false,
    nextStepVisibility: 'immediate',
    errorCodes: ['PLAN_NOT_FOUND', 'REVISION_MISMATCH', 'GOAL_VERSION_MISMATCH', 'INVALID_TASK_PREFERENCE'],
    example: { action: 'preview_batch', params: { planId: 'pair-check', taskIds: ['t1', 't2'], taskPreference: 'time_quality' } },
  },
  reserve_batch: {
    category: 'batch',
    summary: '原子预留并发槽位、写集合锁与防护代际（支持 opKey 幂等与 60s TTL），不隐式启动子代理（executed=false, agentsStarted=0）。',
    required: ['planId', 'taskIds'],
    optional: ['revision', 'goalVersion', 'opKey', 'writeSets', 'ttlMs', 'readOnlyRequired', 'advisorTaskIds'],
    mutatesState: true,
    nextStepVisibility: 'immediate',
    errorCodes: ['PLAN_NOT_FOUND', 'PLAN_CLOSED', 'REVISION_MISMATCH', 'GOAL_VERSION_MISMATCH', 'INVALID_TASK_IDS', 'DUPLICATE_TASK_IDS', 'TASK_NOT_IN_PLAN', 'UNMET_DEPENDENCIES', 'ADVISOR_CANNOT_SPAWN', 'ADVISOR_WRITE_FORBIDDEN', 'READONLY_ISOLATION_UNAVAILABLE', 'BUDGET_UNVERIFIABLE', 'CONCURRENCY_LIMIT_EXCEEDED', 'TASK_ALREADY_RESERVED', 'WRITE_SET_CONFLICT', 'UNRESOLVABLE_WRITE_TARGET', 'OPKEY_CONFLICT'],
    example: { action: 'reserve_batch', params: { planId: 'pair-check', opKey: 'batch_1', taskIds: ['t1', 't2'], writeSets: { t1: ['a.txt'], t2: ['b.txt'] } } },
  },
  release_batch: {
    category: 'batch',
    summary: '释放已预留批次的未派发槽位；已在途运行单元标为 cancelRequested，等待宿主终态确认。',
    required: ['batchId'],
    optional: ['taskIds', 'opKey', 'reason', 'planId'],
    mutatesState: true,
    nextStepVisibility: 'immediate',
    errorCodes: ['BATCH_NOT_FOUND', 'PLAN_MISMATCH', 'OPKEY_CONFLICT'],
    example: { action: 'release_batch', params: { batchId: 'batch_xxx', reason: '单人收尾' } },
  },
  prepare_native_batch: {
    category: 'batch',
    summary: '为已预留或待派发任务生成合规 DSH 短名（1-32 位小写字母/数字/连字符，避开 lead）与一次性绑定票据（executed=false, agentsStarted=0）。strict/readOnlyRequired 在宿主无法排除写入/shell 通道时 fail-closed 返回 GIH_ISOLATION_UNAVAILABLE。',
    required: ['planId'],
    optional: ['batchId', 'taskIds', 'revision', 'goalVersion', 'writeSets', 'readOnlyRequired', 'boundaryNotes', 'baseDir'],
    mutatesState: true,
    nextStepVisibility: 'immediate',
    errorCodes: ['PLAN_NOT_FOUND', 'PLAN_CLOSED', 'REVISION_MISMATCH', 'GOAL_VERSION_MISMATCH', 'GIH_ISOLATION_UNAVAILABLE', 'GIH_WRITE_CONFLICT', 'INVALID_CHILD_NAME'],
    example: { action: 'prepare_native_batch', params: { planId: 'pair-check', taskIds: ['t1', 't2'] } },
  },
  session_report: {
    category: 'observability',
    summary: '查看当前根会话的脱敏摘要报告（引导、发现、外源与受管并行计数、达标交付耗时；只读不自增事件计数，不含原始文本/路径/URL）。',
    required: [],
    optional: ['planId', 'afterSeq', 'limit', 'includeQualificationWindow'],
    mutatesState: false,
    nextStepVisibility: 'immediate',
    errorCodes: [],
    example: { action: 'session_report', params: { afterSeq: 0, limit: 20 } },
  },
  source_status: {
    category: 'external',
    summary: '查看或遗忘（forget=true）当前代理会话的临时外部网页来源摘要（默认仅域与脱敏路径；外源不等于执行轨迹）。',
    required: [],
    optional: ['sourceId', 'forget', 'includeStale', 'includeExpired', 'limit'],
    mutatesState: true,
    nextStepVisibility: 'immediate',
    errorCodes: ['SOURCE_NOT_FOUND', 'AGENT_MISMATCH'],
    example: { action: 'source_status', params: { limit: 10 } },
  },
});

export class OrganizationInterface {
  constructor({
    adapter,
    registry,
    awareness,
    learning,
    factory,
    orchestrator,
    contextBridge,
    knowledge,
    experience,
    guard,
    observer = null,
    topologyEngine = null,
    dependencyResolver = null,
    modelRouter = null,
    eventLedger = null,
    hostExecutor,
    planManager = null,
    collaboration = null,
    reviewSession = null,
    hostCapabilityProvider = null,
    webCapabilityProvider = null,
    sourceLedger = null,
    workBatch = null,
    sessionReport = null,
    effectiveSettings = null,
    gihSkillsRegistered = [],
  }) {
    this.adapter = adapter;
    this.registry = registry;
    this.awareness = awareness;
    this.learning = learning;
    this.factory = factory;
    this.orchestrator = orchestrator;
    this.contextBridge = contextBridge;
    this.knowledge = knowledge;
    this.experience = experience;
    this.guard = guard;
    this.observer = observer;
    this.topologyEngine = topologyEngine;
    this.dependencyResolver = dependencyResolver;
    this.modelRouter = modelRouter;
    this.eventLedger = eventLedger;
    this.hostExecutor = hostExecutor;
    this.planManager = planManager ?? new OrganizationPlanManager({ maxSubagentDepth: guard?.maxSubagentDepth ?? 3 });
    this.collaboration = collaboration ?? new DshCollaborationBridge();
    this.reviewSession =
      reviewSession ??
      new ReviewSessionManager({
        planManager: this.planManager,
        collaboration: this.collaboration,
        experienceStore: this.experience,
      });
    this.collaboration.attachReviewSession(this.reviewSession);
    this.hostCapabilityProvider = hostCapabilityProvider;
    this.webCapabilityProvider = webCapabilityProvider;
    this.gihSkillsRegistered = Array.isArray(gihSkillsRegistered) ? [...gihSkillsRegistered] : [];
    this.effectiveSettings = effectiveSettings ?? {
      workMode: 'guided',
      resourcePreference: 'balanced',
      orientation: 'on',
      externalSuggestions: 'onDemand',
      advisorSuggestions: 'onDemand',
      diagnostics: 'summary',
      maxManagedConcurrent: 10,
    };
    this.sourceLedger = sourceLedger ?? new ExternalSourceLedger();
    this.workBatch = workBatch ?? new WorkBatchManager({
      maxManagedConcurrent: this.effectiveSettings.maxManagedConcurrent ?? 3,
      defaultPreference: this.effectiveSettings.resourcePreference ?? 'balanced',
      advisorSuggestions: this.effectiveSettings.advisorSuggestions ?? 'onDemand',
    });
    this.sessionReport = sessionReport ?? new SessionReportBuffer({
      diagnostics: this.effectiveSettings.diagnostics ?? 'summary',
    });

    this.topology = {
      activeTools: new Set(),
      nodes: new Map(),
      edges: [],
      drafts: new Map(),
      snapshots: [],
      history: [],
    };
    this._draftSeq = 0;

    this._orgActions = this._buildOrgActions();
  }

  _getHostCapabilities(exec = null) {
    if (typeof this.hostCapabilityProvider === 'function') {
      return this.hostCapabilityProvider(exec);
    }
    const declared = exec?.declaredInCurrentStep instanceof Set
      ? exec.declaredInCurrentStep
      : new Set(this.registry.list({ installedOnly: true }).map((c) => c.id));
    return probeHostCollaborationCapabilities(declared);
  }

  _getRuntimeKnowledgeContext(exec = null) {
    return {
      declaredInCurrentStep: exec?.declaredInCurrentStep instanceof Set ? exec.declaredInCurrentStep : new Set(),
      registeredIds: new Set(this.registry.list({ installedOnly: true }).map((c) => c.id)),
    };
  }

  _recordOrgEvent(action, detail) {
    this.topology.history.push({ ts: new Date().toISOString(), action, detail });
    if (this.observer) this.observer.recordEvent(`org/${action}`, detail);
  }

  _requireEngine(key, label, fn) {
    if (!this[key]) return { ok: false, error: `${label} not attached.` };
    try {
      return { ok: true, ...fn(this[key]) };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }

  _activationIssue(id) {
    const cap = this.registry.get(id);
    if (!cap) return 'not_found';
    if (cap.binding === 'reference' || !cap.state.installed) return 'not_installed';
    if (cap.binding === 'native' || cap.binding === 'meta') return 'managed_by_host';
    if (!cap.state.enabled) return 'disabled';
    if (cap.state.authorized !== true) return 'not_authorized';
    if (!this.adapter.dynamicTools.has(id)) return 'unbound';
    return null;
  }

  _buildOrgActions() {
    return {
      describe_action: (params) => {
        if (params.name) {
          const desc = Object.hasOwn(ORG_ACTION_DESCRIPTORS, params.name)
            ? ORG_ACTION_DESCRIPTORS[params.name]
            : null;
          if (!desc) {
            return {
              ok: false,
              code: 'ACTION_NOT_FOUND',
              name: params.name,
              error: `Unknown org_manage action '${params.name}'.`,
            };
          }
          return { ok: true, name: params.name, ...structuredClone(desc) };
        }
        const category = typeof params.category === 'string' && params.category.trim() ? params.category.trim() : null;
        const all = Object.entries(ORG_ACTION_DESCRIPTORS)
          .filter(([, d]) => !category || d.category === category)
          .map(([name, d]) => ({
            name,
            category: d.category,
            summary: d.summary,
            mutatesState: d.mutatesState,
            required: d.required,
          }));
        const offset = Number.isInteger(params.offset) && params.offset >= 0 ? params.offset : 0;
        const limit = Number.isInteger(params.limit) ? Math.max(1, Math.min(30, params.limit)) : 12;
        const page = all.slice(offset, offset + limit);
        const categories = [...new Set(Object.values(ORG_ACTION_DESCRIPTORS).map((d) => d.category))];
        return {
          ok: true,
          totalActions: all.length,
          categories,
          offset,
          returned: page.length,
          hasMore: offset + page.length < all.length,
          nextOffset: offset + page.length < all.length ? offset + page.length : null,
          actions: page,
        };
      },

      activate_tools: (params) => {
        const ids = params.ids ?? [];
        if (!Array.isArray(ids) || !ids.length || ids.some((id) => typeof id !== 'string')) {
          return { ok: false, error: 'params.ids must be a non-empty string array' };
        }
        const activated = [];
        const skipped = [];
        for (const id of ids) {
          const reason = this._activationIssue(id);
          if (reason) {
            skipped.push({ id, reason });
            continue;
          }
          if (!this.topology.activeTools.has(id) && this.topology.activeTools.size >= this.guard.maxActiveTools) {
            skipped.push({ id, reason: `max_active_tools(${this.guard.maxActiveTools})_reached` });
            continue;
          }
          this.topology.activeTools.add(id);
          this.registry.setState(id, { visible: true });
          activated.push(id);
        }
        const schedule = this.adapter.setActiveTools([...this.topology.activeTools]);
        this._recordOrgEvent('activate_tools', { activated, skipped });
        return {
          ok: skipped.length === 0,
          activated,
          skipped,
          note: '仅 activated 中的项已加入本代理的候选工具。下一步以宿主可见声明为准，目录资料不会自动安装。',
          ...schedule,
        };
      },

      deactivate_tools: (params) => {
        const ids = params.ids ?? [];
        if (!Array.isArray(ids)) return { ok: false, error: 'Expected params.ids array' };
        const deactivated = [];
        for (const id of ids) {
          if (!this.topology.activeTools.delete(id)) continue;
          if (this.registry.get(id)) {
            this.registry.setState(id, { visible: false });
            deactivated.push(id);
          }
        }
        const schedule = this.adapter.setActiveTools([...this.topology.activeTools]);
        this._recordOrgEvent('deactivate_tools', { ids: deactivated });
        return { ok: true, deactivated, ...schedule };
      },

      add_node: (params) => {
        const depth = Number(params.depth ?? 0);
        if (params.kind === 'subagent') {
          const check = this.guard.checkSubagentSpawn(Math.max(0, depth - 1));
          if (!check.allowed) return { ok: false, error: check.reason };
        }
        if (!Number.isSafeInteger(depth) || depth < 0) return { ok: false, error: 'Invalid depth' };
        const node = {
          id: params.id || `node_${this.topology.nodes.size + 1}`,
          kind: params.kind || 'capability',
          role: params.role || '',
          status: 'planned',
          parentId: params.parentId || null,
          depth,
        };
        if (node.id === 'main' || this.topology.nodes.has(node.id)) return { ok: false, error: 'Duplicate or reserved node id' };
        this.topology.nodes.set(node.id, node);
        this._recordOrgEvent('add_node', node);
        return { ok: true, node: { ...node }, executed: false, note: '仅记录拓扑，未启动代理。' };
      },

      connect: (params) => {
        const { from, to, relation = 'depends_on', weight = 1 } = params;
        if (!from || !to) return { ok: false, error: 'connect requires both from and to node IDs.' };
        const hasNode = (id) => id === 'main' || this.topology.nodes.has(id);
        if (!hasNode(from) || !hasNode(to)) {
          return { ok: false, error: `connect references unknown node(s): '${from}' -> '${to}'.` };
        }
        if (this.topology.edges.some((e) => e.from === from && e.to === to)) {
          return { ok: false, error: `Duplicate edge '${from}' -> '${to}' already exists.` };
        }
        const edge = { from, to, relation, weight };
        this.topology.edges.push(edge);
        this._recordOrgEvent('connect', edge);
        return { ok: true, edge };
      },

      snapshot: () => {
        const snap = {
          snapshot_id: `snap_${this.topology.snapshots.length + 1}`,
          ts: new Date().toISOString(),
          activeTools: [...this.topology.activeTools],
          nodes: [...this.topology.nodes.values()].map((n) => ({ ...n })),
          edges: this.topology.edges.map((e) => ({ ...e })),
          plansV2: this.planManager.snapshot(),
        };
        this.topology.snapshots.push(snap);
        return { ok: true, snapshot: structuredClone(snap) };
      },

      diff: (params) => {
        const snap = this.topology.snapshots.find((s) => s.snapshot_id === params.snapshot_id);
        if (!snap) return { ok: false, error: `Snapshot '${params.snapshot_id}' not found.` };
        const cur = this.topology.activeTools;
        const old = new Set(snap.activeTools);
        return {
          ok: true,
          snapshot_id: params.snapshot_id,
          tools_added: [...cur].filter((t) => !old.has(t)),
          tools_removed: [...old].filter((t) => !cur.has(t)),
          node_count_delta: this.topology.nodes.size - snap.nodes.length,
          edge_count_delta: this.topology.edges.length - snap.edges.length,
          plan_count_delta: this.planManager.plans.size - (snap.plansV2?.plans?.length ?? 0),
        };
      },

      rollback_topology: (params) => {
        const snap = this.topology.snapshots.find((s) => s.snapshot_id === params.snapshot_id);
        if (!snap) return { ok: false, error: `Snapshot '${params.snapshot_id}' not found.` };
        const prevTools = this.topology.activeTools;
        if (snap.activeTools.some((id) => this._activationIssue(id)) || snap.activeTools.length > this.guard.maxActiveTools) {
          return { ok: false, error: 'Snapshot refers to withdrawn or unavailable tools' };
        }
        const nextTools = new Set(snap.activeTools);
        for (const id of prevTools) {
          if (!nextTools.has(id) && this.registry.get(id)) this.registry.setState(id, { visible: false });
        }
        for (const id of nextTools) {
          if (!prevTools.has(id) && this.registry.get(id)) this.registry.setState(id, { visible: true });
        }
        this.topology.activeTools = nextTools;
        this.topology.nodes = new Map(snap.nodes.map((n) => [n.id, { ...n }]));
        this.topology.edges = snap.edges.map((e) => ({ ...e }));
        if (snap.plansV2) this.planManager.restore(snap.plansV2);
        const schedule = this.adapter.setActiveTools([...nextTools]);
        this._recordOrgEvent('rollback_topology', { snapshot_id: params.snapshot_id });
        return {
          ok: true,
          restored: params.snapshot_id,
          warning: '仅回滚内部组织拓扑与方案状态，无法撤销已发生的现实世界副作用或宿主已启动任务。',
          ...schedule,
        };
      },

      topology_analyze: () =>
        this._requireEngine('topologyEngine', 'TopologyEngine', (engine) => {
          const scratch = new engine.constructor();
          const nodes = [...this.topology.nodes.values()].map((n) => ({
            id: n.id,
            kind: n.kind,
            role: n.role,
            metadata: { parentId: n.parentId, depth: n.depth, status: n.status },
          }));
          if (!this.topology.nodes.has('main') && this.topology.edges.some((e) => e.from === 'main' || e.to === 'main')) {
            nodes.unshift({ id: 'main', kind: 'orchestrator', role: 'root', metadata: { parentId: null, depth: 0, status: 'active' } });
          }
          scratch.restore({
            nodes,
            edges: this.topology.edges.map((e) => ({
              from: e.from,
              to: e.to,
              relation: e.relation,
              weight: e.weight,
            })),
          });
          const cycles = scratch.detectCycles();
          return {
            cycles,
            topologicalOrder: cycles.hasCycles ? [] : scratch.topologicalSort(),
            criticalPath: cycles.hasCycles ? null : scratch.getCriticalPath(),
            metrics: scratch.getMetrics(),
            mermaid: scratch.toMermaid(),
            dot: scratch.toDot(),
          };
        }),

      plan_activation: (params) =>
        this._requireEngine('dependencyResolver', 'DependencyResolver', (resolver) => ({
          plan: resolver.planActivation(params.ids ?? [], params.context ?? {}),
          note: '仅按注册元数据给出建议。外部依赖未探测，实际可见性、激活额度与执行权限以运行时为准。',
        })),

      suggest_alternatives: (params) =>
        this._requireEngine('dependencyResolver', 'DependencyResolver', (resolver) => ({
          alternatives: resolver.suggestAlternatives(params.id, params.context ?? {}),
        })),

      model_route: (params) =>
        this._requireEngine('modelRouter', 'MultiModelRouter', (router) => ({
          executed: false,
          route: router.route(params),
        })),

      model_verify_pair: (params) =>
        this._requireEngine('modelRouter', 'MultiModelRouter', (router) => ({
          executed: false,
          pair: router.selectCrossVerificationPair(params.primaryModelId, params.constraints ?? {}),
        })),

      ledger_verify: () =>
        this._requireEngine('eventLedger', 'EventLedger', (ledger) => {
          const chain = ledger.verifyChain();
          return {
            chain,
            stats: {
              totalEvents: ledger._events.length,
              lastSeq: ledger._lastSeq,
              lastHash: ledger._lastHash,
              chainValid: chain.valid,
            },
          };
        }),

      blackboard_write: (params) => this.orchestrator.blackboardWrite(params),
      blackboard_claim: (params) => this.orchestrator.blackboardClaim(params),
      blackboard_read: (params) => this.orchestrator.blackboardRead(params),

      check_graph: (params, exec) => runGraph(this, params, exec, true),
      run_graph: (params, exec) => runGraph(this, params, exec),

      // v2 + legacy compatible sketch_org
      sketch_org: (params, exec) => {
        const v2Plan = (params.plan && typeof params.plan === 'object') ? params.plan : (params.schemaVersion === 2 ? params : null);
        if (v2Plan) {
          const res = this.planManager.sketchPlan(v2Plan, {
            opKey: params.opKey ?? null,
            hostCapabilities: this._getHostCapabilities(exec),
          });
          this._recordOrgEvent('sketch_org_v2', { planId: res.planId, ok: res.ok });
          return res;
        }
        const draftId = params.id || `draft_${++this._draftSeq}`;
        const nodes = Array.isArray(params.nodes) ? structuredClone(params.nodes) : [];
        const edges = Array.isArray(params.edges) ? structuredClone(params.edges) : [];
        const draft = { id: draftId, state: 'sketched', nodes, edges, createdAt: new Date().toISOString() };
        this.topology.drafts.set(draftId, draft);
        this._recordOrgEvent('sketch_org', { draftId, nodeCount: nodes.length, edgeCount: edges.length });
        return { ok: true, state: 'sketched', executed: false, agentsStarted: 0, draft };
      },

      check_org: (params, exec) =>
        this.planManager.checkPlan({
          planId: params.planId,
          revision: params.revision ?? null,
          hostCapabilities: this._getHostCapabilities(exec),
        }),

      // v2 + legacy compatible activate_org
      activate_org: (params, exec) => {
        if (params.planId && !params.draftId) {
          const res = this.planManager.activatePlan({
            planId: params.planId,
            revision: params.revision ?? null,
            opKey: params.opKey ?? null,
            hostCapabilities: this._getHostCapabilities(exec),
          });
          if (res.ok) {
            const rec = this.planManager.getPlan(params.planId);
            const acceptance = rec?.plan?.goal?.acceptance;
            if (Array.isArray(acceptance) && acceptance.length > 0) {
              this.workBatch.initQualificationWindow({
                goal: String(rec.plan.goal?.version ?? 1),
                contract: rec.plan.planId,
                required: acceptance,
              });
            }
          }
          this._recordOrgEvent('activate_org_v2', { planId: params.planId, ok: res.ok });
          return res;
        }
        const draft = this.topology.drafts.get(params.draftId);
        if (!draft) return { ok: false, error: `Draft organization '${params.draftId}' not found.` };
        const candidateIds = new Set(this.topology.nodes.keys());
        for (const n of draft.nodes) {
          if (!n || typeof n.id !== 'string' || !n.id.trim() || n.id === 'main' || candidateIds.has(n.id)) {
            return { ok: false, code: 'INVALID_OR_DUPLICATE_NODE', executed: false, agentsStarted: 0 };
          }
          if (n.kind === 'subagent') {
            const depth = Number.isInteger(n.depth) ? n.depth : 1;
            const guardCheck = this.guard.checkSubagentSpawn(depth - 1);
            if (!guardCheck.allowed) {
              return { ok: false, error: `Draft node '${n.id}' denied: ${guardCheck.reason}`, executed: false, agentsStarted: 0 };
            }
          }
          candidateIds.add(n.id);
        }
        for (const e of draft.edges) {
          if (!e?.from || !e?.to || (!candidateIds.has(e.from) && e.from !== 'main') || (!candidateIds.has(e.to) && e.to !== 'main')) {
            return { ok: false, error: `Draft edge '${e?.from}' -> '${e?.to}' references unknown node.`, executed: false, agentsStarted: 0 };
          }
        }
        draft.state = 'plan_applied';
        for (const n of draft.nodes) {
          if (n?.id && n.id !== 'main' && !this.topology.nodes.has(n.id)) {
            this.topology.nodes.set(n.id, { ...n, status: 'planned' });
          }
        }
        for (const e of draft.edges) {
          if (!this.topology.edges.some((x) => x.from === e.from && x.to === e.to)) {
            this.topology.edges.push({ ...e });
          }
        }
        this._recordOrgEvent('activate_org', { draftId: params.draftId });
        return {
          ok: true,
          state: 'plan_applied',
          executed: false,
          agentsStarted: 0,
          draftId: params.draftId,
          nodeCount: this.topology.nodes.size,
          edgeCount: this.topology.edges.length,
        };
      },

      prepare_assignment: (params, exec) => {
        const rec = this.planManager.getPlan(params.planId);
        if (!rec) {
          return { ok: false, code: 'PLAN_NOT_FOUND', planId: params.planId, executed: false, agentsStarted: 0, error: `Plan '${params.planId}' not found.` };
        }
        if (rec.state === 'closed') {
          return { ok: false, code: 'PLAN_CLOSED', planId: params.planId, revision: rec.plan.revision, state: 'closed', executed: false, agentsStarted: 0, error: `Plan '${params.planId}' is closed; cannot prepare new assignments.` };
        }
        if (params.revision != null && rec.plan.revision !== params.revision) {
          return {
            ok: false,
            code: 'REVISION_MISMATCH',
            planId: params.planId,
            expectedRevision: params.revision,
            actualRevision: rec.plan.revision,
            executed: false,
            agentsStarted: 0,
            error: `Plan revision mismatch: expected ${params.revision}, actual ${rec.plan.revision}.`,
          };
        }
        const res = this.collaboration.prepareAssignment({
          plan: rec.plan,
          taskId: params.taskId,
          hostCapabilities: this._getHostCapabilities(exec),
          requestedIsolation: params.requestedIsolation ?? null,
          readOnlyRequired: params.readOnlyRequired === true,
          outputContract: params.outputContract ?? null,
          projections: params.projections ?? null,
          inputMaterial: params.inputMaterial ?? null,
        });
        this._recordOrgEvent('prepare_assignment', { planId: params.planId, taskId: params.taskId, ok: res.ok });
        return res;
      },

      bind_assignment: (params) => {
        const res = this.collaboration.bindAssignment({
          assignmentId: params.assignmentId,
          receiptRef: params.receiptRef,
          childSessionId: params.childSessionId ?? null,
          runId: params.runId ?? null,
          planId: params.planId ?? null,
          planRevision: params.planRevision ?? null,
        });
        if (res.ok) {
          const asgn = this.collaboration.assignments.get(params.assignmentId);
          if (asgn) {
            this.workBatch.bindRunToUnit({
              planId: asgn.planId,
              taskId: asgn.taskId,
              runId: res.runId ?? params.runId ?? null,
              actor: res.childSessionId ?? params.childSessionId ?? null,
            });
          }
        }
        this._recordOrgEvent('bind_assignment', { assignmentId: params.assignmentId, ok: res.ok });
        return res;
      },

      org_status: (params, exec) => {
        const rec = this.planManager.getPlan(params.planId);
        if (!rec) {
          return { ok: false, code: 'PLAN_NOT_FOUND', planId: params.planId, error: `Plan '${params.planId}' not found.` };
        }
        return this.collaboration.getStatusForPlan(rec, { hostCapabilities: this._getHostCapabilities(exec) });
      },

      revise_org: (params, exec) => {
        const res = this.planManager.revisePlan({
          planId: params.planId,
          expectedRevision: params.expectedRevision,
          changes: params.changes ?? {},
          reason: params.reason ?? '',
          opKey: params.opKey ?? null,
          hostCapabilities: this._getHostCapabilities(exec),
          verifyDissentProvenance: (pid, d) => this.collaboration.verifyDissentProvenance(pid, d),
        });
        if (res.ok) {
          const rec = this.planManager.getPlan(params.planId);
          const nextGv = rec?.plan?.goal?.version ?? 1;
          this.workBatch.account.ensureEpoch(params.planId, nextGv, res.revision);
          if (this.correlation && (res.goalBumped || res.revisionChanged)) {
            const rootId = this.rootSessionId ?? this.collaboration?.parentSessionId ?? 'default';
            this.correlation.invalidatePlanClaims(params.planId, { rootSessionId: rootId });
          }
          const acceptance = rec?.plan?.goal?.acceptance;
          if (Array.isArray(acceptance) && acceptance.length > 0 && res.goalBumped) {
            this.workBatch.initQualificationWindow({
              goal: String(nextGv),
              contract: params.planId,
              required: acceptance,
            });
          }
        }
        this._recordOrgEvent('revise_org', { planId: params.planId, ok: res.ok, revision: res.revision });
        return res;
      },

      close_org: (params) => {
        const inFlightRuns = this.collaboration.getInFlightRunsForPlan(params.planId);
        const unverifiedResults = this.collaboration.getUnverifiedResultsForPlan(params.planId);
        const res = this.planManager.closePlan({
          planId: params.planId,
          expectedRevision: params.expectedRevision ?? null,
          inFlightRuns,
          unverifiedResults,
        });
        if (res.ok) {
          this.collaboration.clearPlanDispatchTexts(params.planId);
          res.releasedBatches = this.workBatch.releasePlanBatches(params.planId, 'plan_closed');
          if (this.admission) {
            const rootId = this.rootSessionId ?? this.collaboration?.parentSessionId ?? 'default';
            const closedRec = this.planManager.getPlan(params.planId);
            for (const t of closedRec?.plan?.tasks ?? []) {
              this.admission.releaseTaskLeasesByTask(rootId, t.id);
            }
          }
        }
        this._recordOrgEvent('close_org', { planId: params.planId, ok: res.ok });
        return res;
      },

      record_deliverable: (params) => {
        const asgn = this.collaboration.assignments.get(params.assignmentId);
        const rec = asgn ? this.planManager.getPlan(asgn.planId) : null;
        const res = this.collaboration.recordResultDelivery({
          assignmentId: params.assignmentId,
          goalVersion: params.goalVersion ?? null,
          planRevision: params.planRevision ?? null,
          summary: params.summary ?? '',
          structuredOutput: params.structuredOutput ?? null,
          projections: params.projections ?? null,
          inputRef: params.inputRef ?? null,
          inputMaterial: params.inputMaterial ?? null,
          inputTransform: params.inputTransform ?? null,
          artifactRef: params.artifactRef ?? null,
          currentPlanGoalVersion: rec?.plan?.goal?.version ?? null,
          currentPlanRevision: rec?.plan?.revision ?? null,
          planStatus: rec?.state ?? null,
          plan: rec?.plan ?? null,
          producerChildSessionId: params.producerChildSessionId ?? null,
          producerRunId: params.producerRunId ?? null,
          evidenceSource: params.evidenceSource ?? null,
          verificationRef: params.verificationRef ?? null,
        });
        if (res.ok && rec && !res.stale) {
          const artifactId = res.entry?.contentHash ?? res.entry?.resultId ?? res.resultId;
          const gv = String(rec.plan?.goal?.version ?? 1);
          if (artifactId) {
            this.workBatch.recordQualificationEvent({
              goal: gv,
              contract: rec.plan.planId,
              artifact: artifactId,
              kind: params.isPreview === true ? 'preview' : 'delivered',
            });
          }
        }
        return res;
      },

      record_verification: (params, exec) => {
        const asgn = this.collaboration.assignments.get(params.assignmentId);
        const rec = asgn ? this.planManager.getPlan(asgn.planId) : null;
        const activeGv = rec?.plan?.goal?.version ?? null;
        const gvHist = activeGv && rec?.history ? [...rec.history].reverse().find((h) => h.goalVersion === activeGv && (h.goalBumped || h.action === 'sketched')) : null;
        const res = this.collaboration.recordVerificationAttestation({
          assignmentId: params.assignmentId,
          resultId: params.resultId,
          verifierRunId: params.verifierRunId ?? null,
          verifierReceiptRef: params.verifierReceiptRef ?? null,
          verifierRole: params.verifierRole ?? null,
          checks: params.checks ?? [],
          passed: params.passed,
          summary: params.summary ?? '',
          currentPlanGoalVersion: activeGv,
          goalVersionCreatedAt: gvHist?.ts ?? null,
          planStatus: rec?.state ?? null,
          plan: rec?.plan ?? null,
        });
        if (res.ok && rec) {
          const resultObj = Array.isArray(asgn?.deliverables)
            ? asgn.deliverables.find((r) => r.resultId === params.resultId)
            : null;
          const artifactId = resultObj?.contentHash ?? params.resultId;
          if (res.passed && this.admission) {
            const rootId = this.rootSessionId ?? this.collaboration?.parentSessionId ?? 'default';
            const targets = [
              resultObj?.artifactRef,
              ...(Array.isArray(params.artifactTargets) ? params.artifactTargets : []),
            ].filter((x) => typeof x === 'string' && x.trim());
            if (targets.length > 0) {
              const cwd = exec?.resolvedCwd ?? process.cwd();
              this.admission.recordArtifactTargetSnapshot(rootId, resultObj?.artifactRef ?? artifactId, targets, cwd);
              if (params.resultId && params.resultId !== (resultObj?.artifactRef ?? artifactId)) {
                this.admission.recordArtifactTargetSnapshot(rootId, params.resultId, targets, cwd);
              }
            }
          }
          const gv = String(activeGv ?? 1);
          const checksList = Array.isArray(params.checks) ? params.checks : [];
          for (const chk of checksList) {
            const checkName = typeof chk === 'string' ? chk : chk?.name ?? chk?.id ?? null;
            if (!checkName) continue;
            const checkPassed = typeof chk === 'object' && typeof chk?.passed === 'boolean' ? chk.passed : Boolean(res.passed);
            this.workBatch.recordQualificationEvent({
              goal: gv,
              contract: rec.plan.planId,
              artifact: artifactId,
              kind: checkPassed ? 'pass' : 'fail',
              check: checkName,
            });
          }
          this.sessionReport?.record({
            step: this.adapter?.stepCounter ?? 0,
            kind: 'verification',
            source: 'org_manage',
            outcome: res.passed ? 'verified' : 'unverified',
            evidenceLevel: 'independent_verified',
            planId: rec.plan.planId,
          });
        }
        return res;
      },

      compare_deliverables: (params) => {
        const asgn = this.collaboration.assignments.get(params.primaryAssignmentId);
        const rec = asgn ? this.planManager.getPlan(asgn.planId) : null;
        const activeGv = rec?.plan?.goal?.version ?? null;
        const gvHist = activeGv && rec?.history ? [...rec.history].reverse().find((h) => h.goalVersion === activeGv && (h.goalBumped || h.action === 'sketched')) : null;
        return this.collaboration.compareDeliverables({
          primaryAssignmentId: params.primaryAssignmentId,
          primaryResultId: params.primaryResultId,
          peerAssignmentId: params.peerAssignmentId,
          peerResultId: params.peerResultId,
          fields: params.fields ?? null,
          assertions: params.assertions ?? null,
          currentPlanGoalVersion: activeGv,
          goalVersionCreatedAt: gvHist?.ts ?? null,
          planStatus: rec?.state ?? null,
          plan: rec?.plan ?? null,
        });
      },

      accept_deliverable: (params) => {
        const asgn = this.collaboration.assignments.get(params.assignmentId);
        const rec = asgn ? this.planManager.getPlan(asgn.planId) : null;
        const rootId = this.rootSessionId ?? this.collaboration?.parentSessionId ?? 'default';
        const artifactFreshnessCheck = this.admission
          ? (rid) => {
              const target = asgn?.deliverables?.find((d) => d.resultId === rid);
              const artId = target?.artifactRef ?? target?.contentHash ?? rid;
              const aCheck = this.admission.checkArtifactFreshness(rootId, artId);
              if (!aCheck.fresh) return aCheck;
              if (target?.resultId && target.resultId !== artId) {
                return this.admission.checkArtifactFreshness(rootId, target.resultId);
              }
              return aCheck;
            }
          : null;
        const res = this.collaboration.acceptDeliverable({
          assignmentId: params.assignmentId,
          resultId: params.resultId ?? null,
          taskId: params.taskId ?? null,
          verifiedBy: params.verifiedBy ?? null,
          checkSummary: params.checkSummary ?? '',
          passed: params.passed,
          goalVersion: params.goalVersion ?? null,
          planRevision: params.planRevision ?? null,
          currentPlanGoalVersion: rec?.plan?.goal?.version ?? null,
          currentPlanRevision: rec?.plan?.revision ?? null,
          planStatus: rec?.state ?? null,
          plan: rec?.plan ?? null,
          requiredFields: params.requiredFields ?? null,
          verificationType: params.verificationType ?? null,
          verificationRef: params.verificationRef ?? null,
          artifactFreshnessCheck,
        });
        if (res.ok && this.correlation) {
          this.correlation.recordAccepted(rootId);
        }
        return res;
      },

      // Host-backed review & peer judgment actions (v3.2)
      prepare_review: (params, exec) => {
        const res = this.reviewSession.prepareReview({
          ...params,
          hostCapabilities: this._getHostCapabilities(exec),
        });
        this._recordOrgEvent('prepare_review', { ok: res.ok, reviewId: res.reviewId ?? null });
        return res;
      },
      record_judgment: (params) => {
        const res = this.reviewSession.recordJudgment(params);
        this._recordOrgEvent('record_judgment', { ok: res.ok, reviewId: params.reviewId ?? null });
        return res;
      },
      review_status: (params) =>
        this.reviewSession.reviewStatus({
          reviewId: params.reviewId,
        }),
      close_review: (params) => {
        const res = this.reviewSession.closeReview(params);
        this._recordOrgEvent('close_review', { ok: res.ok, reviewId: params.reviewId ?? null });
        return res;
      },

      // Experience lifecycle actions (Section 7.2)
      challenge_experience: (params) => this.experience.challengeExperience(params),
      refute_experience: (params) => this.experience.refuteExperience(params),
      forget_experience: (params) => {
        const res = this.experience.forgetExperience(params);
        if (res.ok && !params.dryRun && params.id) {
          res.reviewCleanup = this.reviewSession.forgetTarget({ kind: 'experience', experienceId: params.id });
        }
        return res;
      },

      downscale_budget: (params) => {
        const targetTools = params.maxActiveTools ?? this.guard.maxActiveTools;
        const targetContext = params.maxContextTokens ?? this.contextBridge.maxContextTokens;
        if (!Number.isInteger(targetTools) || targetTools < 0 || targetTools > this.guard.maxActiveTools) {
          return {
            ok: false,
            code: 'INVALID_DOWNSCALE',
            executed: false,
            error: `Invalid maxActiveTools '${params.maxActiveTools}'. Expected integer in [0, ${this.guard.maxActiveTools}].`,
          };
        }
        if (!Number.isSafeInteger(targetContext) || targetContext < 1 || targetContext > this.contextBridge.maxContextTokens) {
          return {
            ok: false,
            code: 'INVALID_DOWNSCALE',
            executed: false,
            error: `Invalid maxContextTokens '${params.maxContextTokens}'. Expected integer in [1, ${this.contextBridge.maxContextTokens}].`,
          };
        }
        this.guard.maxActiveTools = targetTools;
        const removedTools = [];
        const active = [...this.topology.activeTools];
        while (active.length > targetTools) {
          const last = active.pop();
          this.topology.activeTools.delete(last);
          if (this.registry.get(last)) this.registry.setState(last, { visible: false });
          removedTools.push(last);
        }
        this.contextBridge.setMaxContextTokens(targetContext);
        const schedule = this.adapter.setActiveTools(active);
        this._recordOrgEvent('downscale_budget', { removedTools, targetTools, targetContext });
        return {
          ok: true,
          removedTools,
          remainingActiveTools: active,
          context: this.contextBridge?.getContextStatus() ?? null,
          ...schedule,
        };
      },

      shed: () => {
        const inFlightHostTasks = [];
        for (const planId of this.planManager.plans.keys()) {
          inFlightHostTasks.push(...this.collaboration.getInFlightRunsForPlan(planId));
        }
        const withdrawn = [...this.topology.activeTools];
        for (const id of withdrawn) {
          if (this.registry.get(id)) this.registry.setState(id, { visible: false });
        }
        this.topology.activeTools.clear();
        const dissolvedNodes = this.topology.nodes.size;
        this.topology.nodes.clear();
        this.topology.edges = [];
        this.topology.drafts.clear();
        const dissolvedPlans = this.planManager.shed();
        const dissolvedReviews = this.reviewSession.shed().clearedOpenReviews;
        const releasedBatches = this.workBatch.releasePlanBatches(null, 'shed');
        if (this.admission) {
          const rootId = this.rootSessionId ?? this.collaboration?.parentSessionId ?? 'default';
          this.admission.releaseAllTaskLeasesForRoot(rootId);
        }
        const schedule = this.adapter.setActiveTools([]);
        this._recordOrgEvent('shed', { withdrawn, dissolvedNodes, dissolvedPlans });
        return {
          ok: true,
          shed: true,
          withdrawnTools: withdrawn,
          dissolvedNodes,
          dissolvedPlans,
          dissolvedReviews,
          releasedBatches,
          inFlightHostTasks,
          scope: 'active_tools_and_plans_only',
          note: '已撤回选用工具并清空当前组织图与本地方案。启动入口（自主档收回管理入口）、记忆、历史与已发生的宿主外部任务不受影响。',
          ...schedule,
        };
      },

      trace_form: (params, exec) =>
        this.knowledge.traceFormToDsh(params.formId, { runtimeContext: this._getRuntimeKnowledgeContext(exec) }),
      trace_dsh_op: (params, exec) =>
        this.knowledge.traceDshToForms(params.dshOpId, params, { runtimeContext: this._getRuntimeKnowledgeContext(exec) }),
      diagnose_antipattern: (params, exec) =>
        this.knowledge.diagnoseAntipattern(params.query ?? '', {
          limit: params.limit ?? 5,
          runtimeContext: this._getRuntimeKnowledgeContext(exec),
        }),
      filter_forms: (params) => this.knowledge.filterForms(params),

      preview_batch: (params, exec) => {
        const _rec = params.planId ? this.planManager.plans.get(params.planId) : null;
        const plan = _rec
          ? { ..._rec.plan, state: _rec.state, closed: _rec.state === 'closed', goalVersion: _rec.plan?.goal?.version ?? 1 }
          : null;
        const hostCaps = this._getHostCapabilities(exec);
        const declared = exec?.declaredInCurrentStep instanceof Set ? exec.declaredInCurrentStep : null;
        const res = this.workBatch.previewBatch(params, {
          plan,
          declaredToolNames: declared,
          hostCapabilities: hostCaps,
          basePreference: this.effectiveSettings?.resourcePreference ?? 'balanced',
        });
        this.sessionReport?.record({
          step: this.adapter?.stepCounter ?? 0,
          kind: 'batch_preview',
          source: 'org_manage',
          outcome: res.ok ? 'planned' : 'rejected',
          evidenceLevel: 'runtime_loaded',
          planId: params.planId ?? null,
          revision: plan?.revision ?? null,
          reasonCode: res.code ?? null,
        });
        return res;
      },

      reserve_batch: (params, exec) => {
        const _rec = params.planId ? this.planManager.plans.get(params.planId) : null;
        const plan = _rec
          ? { ..._rec.plan, state: _rec.state, closed: _rec.state === 'closed', goalVersion: _rec.plan?.goal?.version ?? 1 }
          : null;
        const hostCaps = this._getHostCapabilities(exec);
        const declared = exec?.declaredInCurrentStep instanceof Set ? exec.declaredInCurrentStep : null;
        const res = this.workBatch.reserveBatch(params, {
          plan,
          declaredToolNames: declared,
          hostCapabilities: hostCaps,
          callerIsAdvisor: Boolean(params.callerIsAdvisor),
          baseDir: typeof params.baseDir === 'string' ? params.baseDir : '/',
        });
        if (res.ok && this.admission && params.writeSets && typeof params.writeSets === 'object') {
          const rootId = this.rootSessionId ?? this.collaboration?.parentSessionId ?? 'default';
          const cwd = (typeof params.baseDir === 'string' && params.baseDir !== '/' ? params.baseDir : null) ?? exec?.resolvedCwd ?? process.cwd();
          const acquiredLeaseIds = [];
          for (const [taskId, targets] of Object.entries(params.writeSets)) {
            if (!Array.isArray(targets) || targets.length === 0) continue;
            const leaseRes = this.admission.acquireTaskLease({
              rootId,
              owner: `batch:${taskId}`,
              taskId,
              rawTargets: targets,
              cwd,
            });
            if (!leaseRes.ok) {
              for (const id of acquiredLeaseIds) {
                this.admission.releaseTaskLease(rootId, id);
              }
              this.workBatch.releaseBatch({ batchId: res.batchId });
              this.sessionReport?.record({
                step: this.adapter?.stepCounter ?? 0,
                kind: 'batch_reserve',
                source: 'org_manage',
                outcome: 'rejected',
                evidenceLevel: 'runtime_loaded',
                planId: params.planId ?? null,
                revision: plan?.revision ?? null,
                reasonCode: leaseRes.code ?? null,
              });
              return {
                ok: false,
                code: leaseRes.code,
                conflictTarget: leaseRes.conflictTarget ?? null,
                heldBy: leaseRes.heldBy ?? null,
                executed: false,
                error: leaseRes.error ?? `Write lease conflict on '${leaseRes.conflictTarget}'.`,
              };
            }
            acquiredLeaseIds.push(leaseRes.leaseId);
          }
          if (acquiredLeaseIds.length > 0) {
            res.leaseIds = acquiredLeaseIds;
          }
        }
        this.sessionReport?.record({
          step: this.adapter?.stepCounter ?? 0,
          kind: 'batch_reserve',
          source: 'org_manage',
          outcome: res.ok ? 'planned' : 'rejected',
          evidenceLevel: 'runtime_loaded',
          planId: params.planId ?? null,
          revision: plan?.revision ?? null,
          reasonCode: res.code ?? null,
          count: Array.isArray(res.bindings) ? res.bindings.length : null,
        });
        return res;
      },

      release_batch: (params) => {
        const res = this.workBatch.releaseBatch(params);
        if (res.ok && this.admission && Array.isArray(res.released)) {
          const rootId = this.rootSessionId ?? this.collaboration?.parentSessionId ?? 'default';
          for (const taskId of res.released) {
            this.admission.releaseTaskLeasesByTask(rootId, taskId);
          }
        }
        this.sessionReport?.record({
          step: this.adapter?.stepCounter ?? 0,
          kind: 'batch_release',
          source: 'org_manage',
          outcome: res.ok ? 'cancelled' : 'rejected',
          evidenceLevel: 'runtime_loaded',
          reasonCode: res.code ?? null,
        });
        return res;
      },

      prepare_native_batch: (params, exec) => {
        const rec = params.planId ? this.planManager.plans.get(params.planId) : null;
        if (!rec) {
          return { ok: false, code: 'PLAN_NOT_FOUND', executed: false, agentsStarted: 0, spawned: 0, error: `Plan '${String(params.planId)}' not found.` };
        }
        if (rec.state === 'closed') {
          return { ok: false, code: 'PLAN_CLOSED', executed: false, agentsStarted: 0, spawned: 0, error: `Plan '${params.planId}' is closed.` };
        }
        const plan = rec.plan;
        const planGv = plan.goal?.version ?? 1;
        if (params.revision != null && plan.revision !== params.revision) {
          return { ok: false, code: 'REVISION_MISMATCH', executed: false, agentsStarted: 0, spawned: 0, error: `Expected revision ${plan.revision}, got ${params.revision}.` };
        }
        if (params.goalVersion != null && planGv !== params.goalVersion) {
          return { ok: false, code: 'GOAL_VERSION_MISMATCH', executed: false, agentsStarted: 0, spawned: 0, error: `Expected goalVersion ${planGv}, got ${params.goalVersion}.` };
        }

        const hostCaps = this._getHostCapabilities(exec);
        const readOnlyRequired = Boolean(params.readOnlyRequired);
        if (readOnlyRequired && hostCaps?.readOnlyIsolation !== true) {
          return {
            ok: false,
            code: 'GIH_ISOLATION_UNAVAILABLE',
            executed: false,
            agentsStarted: 0,
            spawned: 0,
            error: 'Host cannot enforce strict read-only isolation (mutating/shell channels cannot be excluded).',
          };
        }

        const rootId = this.rootSessionId ?? this.collaboration?.parentSessionId ?? 'default';
        const batch = params.batchId ? this.workBatch.batches.get(params.batchId) : null;
        const targetTaskIds = Array.isArray(params.taskIds) && params.taskIds.length > 0
          ? [...new Set(params.taskIds)]
          : (batch ? [...batch.taskIds] : (plan.tasks ?? []).filter((t) => t.status !== 'cancelled' && t.status !== 'superseded' && t.status !== 'completed' && t.status !== 'verified').map((t) => t.id));

        const writeSets = params.writeSets && typeof params.writeSets === 'object' ? params.writeSets : {};
        const epoch = batch?.epoch ?? this.workBatch.account.ensureEpoch(plan.planId, planGv, plan.revision);
        const takenNames = new Set();
        const prepared = [];

        for (const taskId of targetTaskIds) {
          const task = (plan.tasks ?? []).find((t) => t.id === taskId);
          if (!task) {
            return { ok: false, code: 'TASK_NOT_IN_PLAN', executed: false, agentsStarted: 0, spawned: 0, error: `Task '${taskId}' not found.` };
          }
          const unitKey = batch ? `${batch.batchId}:${taskId}` : null;
          const childName = allocateDshChildName(taskId, takenNames);
          const rawTargets = Array.isArray(writeSets[taskId]) ? writeSets[taskId] : [];
          const boundaryNote =
            (params.boundaryNotes && typeof params.boundaryNotes[taskId] === 'string' ? params.boundaryNotes[taskId] : '') ||
            `GIH task=${taskId}, role=${task.role ?? task.owner ?? 'worker'}, readOnly=${readOnlyRequired ? 'true' : 'false'}`;

          if (this.correlation) {
            const reg = this.correlation.registerTaskClaim({
              rootSessionId: rootId,
              planId: plan.planId,
              batchId: batch?.batchId ?? null,
              taskId,
              unitKey,
              goalVersion: planGv,
              planRevision: plan.revision,
              epoch,
              childName,
              writeTargets: rawTargets,
              readOnlyRequired,
              boundaryText: boundaryNote,
              role: task.role ?? task.owner ?? 'worker',
            });
            if (!reg.ok) {
              return { ...reg, executed: false, agentsStarted: 0, spawned: 0 };
            }
          }

          prepared.push({
            taskId,
            name: childName,
            role: task.role ?? task.owner ?? 'worker',
            unitKey,
            readOnlyRequired,
            writeTargets: rawTargets,
            brief: boundaryNote,
          });
        }

        return {
          ok: true,
          executed: false,
          agentsStarted: 0,
          spawned: 0,
          planId: plan.planId,
          batchId: batch?.batchId ?? null,
          revision: plan.revision,
          goalVersion: planGv,
          epoch,
          items: prepared,
        };
      },

      session_report: (params) => {
        // Read-only query: NEVER increments sessionReport event counters.
        const agentId = this.collaboration?.parentSessionId ?? 'default';
        const workBatchSummary = this.workBatch.account.getSummary();
        const observedSourcesCount = this.sourceLedger.listSources({ agentId, limit: 32 }).length;
        const qualifiedTiming = this.workBatch.getLatestQualificationWindow(params.planId ?? null, {
          complete: params.complete !== false,
        });
        const report = this.sessionReport.getReport({
          afterSeq: params.afterSeq,
          limit: params.limit,
          effectiveSnapshot: this.effectiveSettings ?? null,
          workBatchSummary,
          qualifiedTiming,
          observedSourcesCount,
          gihSkillsRegistered: this.gihSkillsRegistered,
        });
        return {
          ...report,
          effectiveSettings: {
            workMode: this.effectiveSettings?.workMode ?? 'guided',
            resourcePreference: this.effectiveSettings?.resourcePreference ?? 'balanced',
            orientation: this.effectiveSettings?.orientation ?? 'on',
            externalSuggestions: this.effectiveSettings?.externalSuggestions ?? 'onDemand',
            advisorSuggestions: this.effectiveSettings?.advisorSuggestions ?? 'onDemand',
            diagnostics: this.effectiveSettings?.diagnostics ?? 'summary',
            maxManagedConcurrent: this.effectiveSettings?.maxManagedConcurrent ?? 10,
            pendingReload: Boolean(this.effectiveSettings?.pendingReload),
            configRevision: this.effectiveSettings?.configRevision ?? 0,
          },
          concurrency: workBatchSummary,
          ...(params.includeQualificationWindow === true && qualifiedTiming
            ? { qualificationWindow: qualifiedTiming }
            : {}),
        };
      },

      source_status: (params) => {
        const agentId = this.collaboration?.parentSessionId ?? 'default';
        if (params.forget && params.sourceId) {
          const forgotten = this.sourceLedger.forgetSource(params.sourceId, { agentId });
          const staled = forgotten.forgotten ? (this.experience.markStaleForSource?.(params.sourceId) ?? 0) : 0;
          return { ok: !forgotten.code, ...forgotten, staledExperiences: staled };
        }
        if (params.sourceId) {
          const item = this.sourceLedger.getSource(params.sourceId, { agentId });
          if (!item) {
            return { ok: false, code: 'SOURCE_NOT_FOUND', error: `Source '${params.sourceId}' not found in this session.` };
          }
          return { ok: true, source: item };
        }
        const sources = this.sourceLedger.listSources({
          agentId,
          includeStale: params.includeExpired === true || params.includeStale === true,
          limit: params.limit ?? 20,
        });
        return { ok: true, sources, total: sources.length };
      },

      status: () => ({
        ok: true,
        resourcePreference: this.effectiveSettings?.resourcePreference ?? 'balanced',
        orientation: this.effectiveSettings?.orientation ?? 'on',
        pendingReload: Boolean(this.effectiveSettings?.pendingReload),
        configRevision: this.effectiveSettings?.configRevision ?? 0,
        maxManagedConcurrent: this.effectiveSettings?.maxManagedConcurrent ?? 10,
        concurrency: this.workBatch?.account?.getSummary?.() ?? null,
        activeTools: [...this.topology.activeTools],
        frozenTools: this.adapter.getFrozenActiveTools(),
        nodeCount: this.topology.nodes.size,
        edgeCount: this.topology.edges.length,
        plansV2: this.planManager.listPlans(),
        reviews: this.reviewSession.listReviews(),
        ephemeralTools: this.factory.listEphemeral(),
        blackboardCount: this.orchestrator.blackboardRead().count,
        guard: this.guard.getStatus(),
        observer: this.observer ? this.observer.getSnapshot() : null,
      }),
    };
  }

  mountMetaTools({ single = false, workMode = null } = {}) {
    const modeKey = workMode ?? (single ? 'autonomous' : 'guided');
    const discoverDesc = single
      ? WORK_MODE_COPY.autonomous.capDiscoverDescription
      : WORK_MODE_COPY[modeKey]?.capDiscoverDescription ?? WORK_MODE_COPY.guided.capDiscoverDescription;

    const tools = [
      {
        name: 'cap_discover',
        description: discoverDesc,
        parameters: {
          ...(single ? { openManager: { type: 'boolean', description: '显式请求在下个步骤打开 org_manage。默认仅查询。' } } : {}),
          query: { type: 'string' },
          view: { type: 'string', description: 'tools (默认) | opportunities | methods | external' },
          domain: { type: 'string' },
          kind: { type: 'string' },
          installedOnly: { type: 'boolean' },
          networkForbidden: { type: 'boolean' },
          limit: { type: 'number' },
          cursor: { type: 'string' },
        },
        execute: async (args = {}, exec = null) => {
          const webReadiness =
            (args?.view === 'external' || args?.view === 'opportunities') &&
            typeof this.webCapabilityProvider === 'function'
              ? await this.webCapabilityProvider(exec)
              : null;
          const res = this.awareness.discover({
            ...args,
            declaredInCurrentStep: exec?.declaredInCurrentStep ?? null,
            workMode: this.effectiveSettings?.workMode ?? modeKey,
            resourcePreference: this.effectiveSettings?.resourcePreference ?? 'balanced',
            externalSuggestions: this.effectiveSettings?.externalSuggestions ?? 'onDemand',
            advisorSuggestions: this.effectiveSettings?.advisorSuggestions ?? 'onDemand',
            sourceLedger: this.sourceLedger,
            agentId: this.collaboration?.parentSessionId ?? 'default',
            webReadiness,
          });
          const activeView = args?.view ?? 'tools';
          const countUniqueBy = (arr, keyFn) => {
            if (!Array.isArray(arr)) return 0;
            const seen = new Set();
            for (const item of arr) {
              const k = keyFn(item);
              if (k !== null && k !== undefined && k !== '') seen.add(String(k));
            }
            return seen.size;
          };
          const oppCount = countUniqueBy(res.opportunities, (o) => o?.id ?? o?.source);
          const capCount = countUniqueBy(res.capabilities, (c) => c?.id);
          const methodCount = countUniqueBy(res.methods, (m) => m?.id);
          const readyWebCount = countUniqueBy(
            (res.hostWebCapabilities ?? []).filter((w) => w?.readiness === 'ready'),
            (w) => w?.toolName ?? w?.id
          );
          let viewCount = 0;
          let hit = false;
          if (activeView === 'methods') {
            viewCount = methodCount > 0 ? methodCount : (res.methodsReturned ?? 0);
            hit = viewCount > 0;
          } else if (activeView === 'opportunities') {
            const seen = new Set();
            for (const o of res.opportunities ?? []) if (o?.id ?? o?.source) seen.add(`opp:${o.id ?? o.source}`);
            for (const c of res.capabilities ?? []) if (c?.id) seen.add(`cap:${c.id}`);
            viewCount = seen.size;
            hit = viewCount > 0;
          } else if (activeView === 'external') {
            viewCount = readyWebCount;
            hit = Boolean(res.anyReady);
          } else {
            viewCount = capCount;
            hit = viewCount > 0;
          }
          this.sessionReport?.record({
            step: this.adapter?.stepCounter ?? 0,
            kind: 'discover',
            source: 'cap_discover',
            outcome: hit ? 'hit' : 'miss',
            evidenceLevel: 'runtime_loaded',
            count: viewCount,
          });
          if (oppCount > 0) {
            this.sessionReport?.record({
              step: this.adapter?.stepCounter ?? 0,
              kind: 'suggestion',
              source: 'cap_discover',
              outcome: 'suggested',
              evidenceLevel: 'runtime_loaded',
              count: oppCount,
            });
          }
          return res;
        },
      },
      {
        name: 'cap_inspect',
        description: '按需查看指定能力的契约、示例、常见错误、局限、替代项、本代理轨迹与历史经验。支持 summary / full / learning。',
        parameters: {
          id: { type: 'string', required: true },
          depth: { type: 'string', description: '"summary" (L2) | "full" (L3) | "learning" (L3-L5)' },
        },
        execute: async (args = {}, exec = null) =>
          args.depth === 'learning'
            ? this.learning.getLearningPacket(args.id, { declaredInCurrentStep: exec?.declaredInCurrentStep ?? null })
            : this.awareness.inspect(args.id, { depth: args.depth || 'full', declaredInCurrentStep: exec?.declaredInCurrentStep ?? null }),
      },
      {
        name: 'cap_dry_run',
        description: '静态校验工具输入参数或预检 cap_create 组合端口，不注册也不执行目标工具（executed=false）。',
        parameters: {
          id: { type: 'string', required: true },
          args: { type: 'object' },
        },
        execute: async (args = {}) =>
          this.learning.preview(args.id, args.args ?? {}, this.validateSchema, {
            composeCheck: (composeArgs) => this.factory.checkComposite(composeArgs),
          }),
      },
      {
        name: 'org_knowledge_query',
        applicability: '按需查阅人类组织方法、同行评审、验证清单、单一机制最小做法、反模式与多智能体关系参考。查阅不会创建团队或授予权限。',
        description: '按需检索组织形态、单一机制（如同行评审、红队、盲审、验证清单）、反模式、DSH 操作映射与文章。传 id 与 view="practice" 可直接看某一点的最小做法、失败条件、简化与退出方式。',
        parameters: {
          query: { type: 'string' },
          id: { type: 'string', description: '按精确 ID 读取详情或实践卡片' },
          view: { type: 'string', description: '可选 "practice"：返回单点最小做法、失败条件、简化与单人替代' },
          discipline: { type: 'string' },
          type: { type: 'string' },
          layer: { type: 'string', description: 'form | mechanism | dsh_operation | antipattern | all' },
          offset: { type: 'integer', description: '翻页使用上页的 nextOffset' },
          includeBody: { type: 'boolean' },
          includeGraph: { type: 'boolean', description: '是否附带 1 跳图谱邻居（默认 true）' },
          limit: { type: 'number' },
        },
        execute: async (args = {}, exec = null) => {
          const runtimeContext = this._getRuntimeKnowledgeContext(exec);
          const result = this.knowledge.query({ ...args, runtimeContext });
          if (args.id || args.includeBody) {
            for (const entry of result.entries ?? []) {
              entry.related = (entry.related_capabilities ?? []).map((id) => {
                const cap = this.registry.get(id);
                return { id, binding: cap?.binding ?? 'unknown', installed: cap?.state.installed ?? false };
              });
            }
          }
          return result;
        },
      },
      {
        name: 'org_manage',
        description:
          '按需启用或收回工具、预检/运行本地计算图、管理 v2 组织方案与宿主回执关联、按需发起/记录/关闭对象评议，以及质疑/反驳/遗忘经验。传 action="describe_action" 可查任意动作的必填字段与示例；新启用工具下一步才可能可用。',
        parameters: {
          action: { type: 'string', required: true, description: '动作名，先查 describe_action 获取按类别索引或单动作参数' },
          params: { type: 'object' },
        },
        execute: async (args = {}, exec = null) => this.handleOrgManage(args.action, args.params ?? {}, exec),
      },
      {
        name: 'cap_create',
        description:
          '创建可复用的组合工具或草稿。composite_tool 命名 gih_user_ 加 1-48 个小写字母/数字/下划线并静态校验端口；skill_draft 与 plugin_proposal 仅生成草稿，不安装不执行。',
        parameters: {
          kind: { type: 'string', required: true, description: 'composite_tool | skill_draft | plugin_proposal' },
          name: { type: 'string', required: true },
          purpose: { type: 'string' },
          code: { type: 'string' },
          tests: { type: 'array' },
          steps: { type: 'array', description: '步骤数组，例如 [{tool:"gih_tokenize",inputKey:"input",outputKey:"a"}]' },
          returnKeys: { type: 'array', items: { type: 'string' }, description: '可选：指定返回的 outputKey，默认仅返回最后一步' },
          legacyFullState: { type: 'boolean' },
          maxOutputBytes: { type: 'number' },
          description: { type: 'string' },
          instructions: { type: 'string' },
          whenToUse: { type: 'string' },
        },
        execute: async (args = {}) => this.handleCapCreate(args),
      },
      {
        name: 'ctx_manage',
        description: '按需管理本代理的工作记忆（目标、约束、分支）与上下文状态；不自动生成长期经验。compact 需检查 compacted 字段。',
        parameters: {
          action: { type: 'string', required: true, description: 'status | mem_set | mem_get | mem_delete | branch_create | branch_switch | compact | conflicts | resolve_conflict' },
          params: { type: 'object' },
        },
        execute: async (args = {}) => this.handleCtxManage(args.action, args.params ?? {}),
      },
      {
        name: 'exp_query',
        description: '按需查询本代理已记录的能力经验假说与反例；默认隐藏已反驳、被替代、过期或证据缺失项，可显式展开历史与证据。',
        parameters: {
          id: { type: 'string' },
          query: { type: 'string' },
          capabilityId: { type: 'string' },
          includeRefuted: { type: 'boolean' },
          includeStale: { type: 'boolean' },
          includeSuperseded: { type: 'boolean' },
          includeEvidence: { type: 'boolean' },
          cursor: { type: 'string' },
          limit: { type: 'number' },
        },
        execute: async (args = {}) => this.experience.query(args),
      },
      {
        name: 'exp_record',
        description: '基于本代理真实 traceIds 记录可供质疑的经验假说（默认 unverified_hypothesis），支持 applicabilityConditions、supersedesId 与 expectedRevision 原子修订。',
        parameters: {
          taskContext: { type: 'string', required: true },
          capabilityId: { type: 'string', required: true },
          actionDescription: { type: 'string', required: true },
          observedResultDescription: { type: 'string', required: true },
          interpretationDescription: { type: 'string', required: true },
          traceIds: { type: 'array', required: true, description: '本代理同能力真实 trace_id 列表（外源 sourceId 不能冒充执行轨迹）' },
          sourceIds: { type: 'array', items: { type: 'string' }, description: '可选：本代理已观测的外部来源 sourceId 列表（仅作信息来源参考）' },
          applicabilityConditions: { type: 'array', items: { type: 'string' } },
          claimSpec: { type: 'object', description: '可选结构化命题 { field/metric, operator, expected, applicability? }，登记时以支持轨迹校验' },
          supersedesId: { type: 'string', description: '可选：原子替代旧经验 ID' },
          expectedRevision: { type: 'integer', description: '可选：防并发覆盖的旧经验修订号' },
        },
        execute: async (args = {}) => {
          const res = this.experience.recordExperience(args);
          if (!res.ok && ['MISSING_TRACE_EVIDENCE', 'UNKNOWN_TRACE_ID', 'CAPABILITY_MISMATCH', 'EXTERNAL_SOURCE_NOT_EXECUTION_TRACE'].includes(res.code)) {
            throw new Error(`Evidence validation failed: ${res.error}`);
          }
          return res;
        },
      },
    ];

    const examples = {
      cap_discover: [{ query: '文本分词', installedOnly: true }],
      cap_inspect: [{ id: 'gih_tokenize', depth: 'learning' }],
      cap_dry_run: [{ id: 'gih_tokenize', args: { input: { text: 'one two' } } }],
      org_knowledge_query: [
        { id: 'mech_minority_report', view: 'practice' },
        { query: '防止跑偏', layer: 'all' },
      ],
      org_manage: [
        { action: 'describe_action', params: { name: 'activate_tools' } },
        { action: 'activate_tools', params: { ids: ['gih_csv_parse'] } },
        {
          action: 'check_graph',
          params: {
            input: { text: 'score\n90\n75' },
            graph: {
              op: 'serial',
              steps: [
                { op: 'call', capability: 'gih_csv_parse' },
                { op: 'filter', source: '$prev.rows', when: { path: 'score', op: 'gte', value: 80 } },
                { op: 'aggregate', reducer: 'sum', field: 'score' },
              ],
            },
          },
        },
        { action: 'status' },
      ],
      cap_create: [
        {
          kind: 'composite_tool',
          name: 'gih_user_vocab',
          purpose: '统计单词',
          steps: [
            { tool: 'gih_tokenize', inputKey: 'input', outputKey: 'a' },
            { tool: 'gih_word_stats', fromKey: 'a', inputKey: 'input', outputKey: 'b' },
          ],
        },
      ],
      ctx_manage: [{ action: 'mem_get', params: { key: 'goal' } }],
      exp_query: [{ capabilityId: 'gih_word_stats' }],
    };

    for (const tool of tools) {
      this.adapter.registerTool(tool);
      this.registry.register({
        id: tool.name,
        name: tool.name,
        domain: '环境感知',
        kind: 'gih-meta',
        source: '@gih-dsh/bundle',
        purpose: tool.description,
        applicability: tool.applicability ?? '',
        trust_tier: 'T0-core',
        binding: 'meta',
        version: BUNDLE_VERSION,
        examples: examples[tool.name] ?? [],
        interface: { inputs: inputContract(tool.parameters), outputs: { type: 'object' } },
        side_effects: ['cap_create', 'org_manage', 'exp_record', 'ctx_manage'].includes(tool.name) ? 'state' : 'none',
        reversible: true,
        state: { registered: true, installed: true, enabled: true, visible: true, authorized: true },
      });
    }
    return tools.map((t) => t.name);
  }

  async handleCapCreate(args = {}) {
    const kind = args.kind || 'ephemeral_script';
    if (
      ['ephemeral_script', 'ephemeral_python', 'composite_tool'].includes(kind) &&
      this.topology.activeTools.size >= this.guard.maxActiveTools
    ) {
      return {
        ok: false,
        stage: 'budget',
        code: 'ACTIVE_TOOL_BUDGET_EXHAUSTED',
        executed: false,
        error: 'Active tool budget exhausted',
      };
    }
    let res;
    if (kind === 'ephemeral_script') {
      res = await this.factory.createEphemeralScript(args);
    } else if (kind === 'ephemeral_python') {
      res = await this.factory.createEphemeralPython(args);
    } else if (kind === 'composite_tool') {
      res = await this.factory.createCompositeTool({ ...args, hostExecutor: this.hostExecutor });
    } else if (kind === 'skill_draft') {
      res = this.factory.draftSkill(args);
    } else if (kind === 'plugin_proposal') {
      res = this.factory.proposePersistentBundle(args);
    } else {
      return { ok: false, stage: 'validate', code: 'UNKNOWN_KIND', executed: false, error: `Unknown cap_create kind '${kind}'.` };
    }

    if (!res.ok) return res;
    this._recordOrgEvent('cap_create', { kind, name: res.name });

    if (kind === 'ephemeral_script' || kind === 'ephemeral_python' || kind === 'composite_tool') {
      if (!this.topology.activeTools.has(res.name) && this.topology.activeTools.size >= this.guard.maxActiveTools) {
        this.registry.setState(res.name, { visible: false });
        return {
          ...res,
          activated: false,
          warning: `Created '${res.name}' but skipped auto-activation: max_active_tools(${this.guard.maxActiveTools}) reached.`,
        };
      }
      this.topology.activeTools.add(res.name);
      const schedule = this.adapter.setActiveTools([...this.topology.activeTools]);
      return { ...res, activated: true, ...schedule };
    }
    return res;
  }

  async handleCtxManage(action, params = {}) {
    switch (action) {
      case 'status':
        return this.contextBridge.getContextStatus();
      case 'mem_set':
        if (params.ttlMs != null && (!Number.isSafeInteger(params.ttlMs) || params.ttlMs < 1 || params.ttlMs > 31536000000)) {
          return { ok: false, code: 'INVALID_TTL', executed: false };
        }
        return this.contextBridge.setWorkingMemory(params.key, params.value, {
          pinned: params.pinned === true,
          ttlMs: params.ttlMs,
          detectConflicts: params.detectConflicts === true,
        });
      case 'conflicts':
        return this.contextBridge.getConflicts({ unresolvedOnly: params.unresolvedOnly !== false });
      case 'resolve_conflict':
        return this.contextBridge.resolveConflict(params.conflictId, params.note);
      case 'mem_get':
        return this.contextBridge.getWorkingMemory(params.key);
      case 'mem_delete':
        return this.contextBridge.deleteWorkingMemory(params.key);
      case 'branch_create':
        return this.contextBridge.createBranch(params.name);
      case 'branch_switch':
        return this.contextBridge.switchBranch(params.name);
      case 'compact':
        return this.contextBridge.requestCompaction({ reason: params.reason });
      default:
        return { ok: false, error: `Unknown ctx_manage action '${action}'.` };
    }
  }

  handleOrgManage(action, params = {}, exec = null) {
    if (!params || typeof params !== 'object' || Array.isArray(params)) return { ok: false, error: 'Invalid params' };
    const handler = Object.hasOwn(this._orgActions, action) ? this._orgActions[action] : null;
    if (!handler) return { ok: false, error: `Unknown org_manage action '${action}'` };
    try {
      return handler(params, exec);
    } catch (e) {
      return { ok: false, error: e.message };
    }
  }

  cleanupEphemeral() {
    this.factory?.cleanupAll();
  }

  dispose() {
    this.cleanupEphemeral();
    this.reviewSession.dispose();
    this.collaboration.dispose();
    this.workBatch?.dispose?.();
    this.sessionReport?.dispose?.();
    this.sourceLedger?.clear?.();
  }
}
