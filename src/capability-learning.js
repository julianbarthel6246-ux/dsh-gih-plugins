/**
 * Capability Learning Engine (WP2 — Section 7.4).
 * Supports on-demand documentation/example retrieval, L4 sandbox dry-run feedback,
 * composite pre-checks via cap_dry_run, and stale-experience flagging.
 */

import { invalidQueryLimit } from './local-tools.js';
import { validateValueAgainstSchema } from './composition-checker.js';

export class CapabilityLearning {
  constructor({ registry, awareness, experience = null }) {
    this.registry = registry;
    this.awareness = awareness;
    this.experience = experience;
  }

  /**
   * Retrieve structured learning packet for an unfamiliar capability:
   * authoritative contract, examples, limitations, alternatives, and past factual traces.
   */
  getLearningPacket(capabilityId, { declaredInCurrentStep = null } = {}) {
    const inspected = this.awareness.inspect(capabilityId, { depth: 'full', declaredInCurrentStep });
    if (!inspected.found) return inspected;

    const rawExperiences = this.experience
      ? this.experience.query({ capabilityId, includeRefuted: true, limit: 5 }).experiences
      : [];
    const related_experiences = rawExperiences.map((exp) => ({
      ...exp,
      stale: exp.capability?.version !== inspected.version || (exp.contract_hash??null) !== (inspected.authoritative_contract?.contract_hash??null),
      current_version: inspected.version,
    }));
    const recent_factual_traces = this.experience
      ? this.experience.getRecentTraces(capabilityId, 5)
      : [];

    return {
      found: true,
      level: 'L3-L5',
      capability: inspected,
      recent_factual_traces,
      related_experiences,
      has_stale_experiences: related_experiences.some((e) => e.stale),
      guidance: inspected.binding === 'reference'
        ? '目录参考资料没有可调用契约。可用 installedOnly 搜索已绑定的替代工具。'
        : '核对真实输入与历史假说。自述观察不等于执行证据，标记 stale=true 的经验属于旧版本。',
    };
  }

  // For model calls only. Never invoke a tool just to explain its interface.
  preview(id, args, validate, { composeCheck = null } = {}) {
    const cap = this.registry.get(id);
    const reject = (stage, error) => ({ ok: false, executed: false, stage, error, capabilityId: id });
    if (!cap) return reject('lookup', 'Unknown capability');
    if (!cap.state.installed || !cap.state.enabled) return reject('availability', 'No live binding');
    if (cap.state.authorized === false) return reject('authorization', 'Not authorized');
    const schema = cap.interface?.inputs;
    if (schema?.type !== 'object') return reject('schema_missing', 'No input schema. Nothing executed.');
    try {
      const errors = validate
        ? validate(schema, args, '')
        : validateValueAgainstSchema(schema, args).map((e) => `${e.path}: ${e.code} (expected ${e.expectedType}, got ${e.actualType})`);
      if (!errors.length && cap.binding === 'optional' && id === 'gih_json_query' && invalidQueryLimit(args?.input)) {
        return { ...reject('constraint', 'input.limit must be a positive integer'),
          check: 'input_constraint', errors: ['input.limit must be a positive integer'] };
      }
      if (errors.length > 0) {
        return {
          ok: false,
          executed: false,
          stage: 'schema_only',
          capabilityId: id,
          check: validate ? 'dsh_schema' : 'schema_subset',
          errors,
          note: '只校验参数，未执行、未验证授权和运行结果。',
        };
      }
      if (id === 'cap_create' && args?.kind === 'composite_tool' && typeof composeCheck === 'function') {
        const checked = composeCheck(args);
        return {
          ...checked,
          capabilityId: id,
          executed: false,
          check: 'composition_ports',
          note: '已完成组合端口与成员契约静态检查，未注册、未执行。',
        };
      }
      return {
        ok: true,
        executed: false,
        stage: 'schema_only',
        capabilityId: id,
        check: validate ? 'dsh_schema' : 'schema_subset',
        errors: [],
        note: '只校验参数，未执行、未验证授权和运行结果。',
      };
    } catch (e) {
      return reject('schema_error', e.message);
    }
  }

  /**
   * SDK only. The supplied executor must be a trusted simulation. Never use for untrusted tool calls.
   * L4: Controlled dry-run against a live registered tool or schema validator.
   * Never fabricates a successful result when the tool is missing or throws.
   */
  async dryRun({ capabilityId, args = {}, executor, timeoutMs = 0 }) {
    const cap = this.registry.get(capabilityId);
    if (!cap) {
      return {
        ok: false,
        stage: 'lookup',
        error: `Capability '${capabilityId}' is not registered.`,
      };
    }

    if (!cap.state.installed) {
      return {
        ok: false,
        stage: 'availability',
        capabilityId,
        error: `Capability '${capabilityId}' is cataloged but not currently installed.`,
        install_hint: cap.install_hint,
        alternatives: cap.alternatives,
      };
    }

    if (!cap.state.enabled) {
      return {
        ok: false,
        stage: 'availability',
        capabilityId,
        error: `Capability '${capabilityId}' is currently disabled.`,
        alternatives: cap.alternatives,
      };
    }

    if (!cap.state.authorized) {
      return {
        ok: false,
        stage: 'authorization',
        capabilityId,
        error: `Capability '${capabilityId}' is not authorized in the current session.`,
      };
    }

    if (!executor) {
      return {
        ok: false,
        stage: 'executor_missing',
        capabilityId,
        error: 'No live executor bound for dry-run; refusing to fabricate execution output.',
      };
    }

    const startedAt = performance.now();
    let timer;
    try {
      const execPromise = Promise.resolve().then(() => executor(capabilityId, args));
      const result =
        timeoutMs > 0
          ? await Promise.race([
              execPromise,
              new Promise((_, reject) => {
                timer = setTimeout(
                  () => reject(new Error(`Dry-run timed out after ${timeoutMs}ms.`)),
                  timeoutMs
                );
              }),
            ])
          : await execPromise;
      return {
        ok: true,
        level: 'L4',
        capabilityId,
        durationMs: Math.round(performance.now() - startedAt),
        observed_result: result,
      };
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err);
      return {
        ok: false,
        level: 'L4',
        capabilityId,
        durationMs: Math.round(performance.now() - startedAt),
        error,
        diagnostic: this.diagnoseError(capabilityId, error),
      };
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  /**
   * Grounded error-to-contract feedback: surfaces real contract limitations & alternatives
   * whenever a capability invocation fails.
   */
  diagnoseError(capabilityId, errorMessage) {
    const cap = this.registry.get(capabilityId);
    if (!cap) {
      return {
        capabilityId,
        errorMessage,
        suggestion: '能力未在目录中注册，可通过 cap_discover 检索可用替代能力。',
      };
    }
    return {
      capabilityId,
      errorMessage,
      known_limitations: cap.limitations,
      required_dependencies: cap.dependencies,
      required_permissions: cap.permissions,
      alternatives: cap.alternatives,
      install_hint: cap.install_hint,
    };
  }
}
