/**
 * Full Capability Creation Factory (WP4 — Section 10).
 * Supports five controlled creation modes:
 * 1. ephemeral_script: trusted test fixture in node:vm with self-tests & timeout
 * 2. ephemeral_python: trusted test fixture in a `python3 -I` subprocess with process-group cleanup
 * 3. composite_tool: declarative pipeline chaining existing registered tools with port checking
 * 4. skill_draft: valid DSH SKILL.md bundle generator
 * 5. plugin_proposal: reviewable dsh.bundle proposal for human-approved persistence
 */

import vm from 'node:vm';
import { inputContract } from './local-tools.js';
import { checkComposition } from './composition-checker.js';
import { spawn } from 'node:child_process';

const MAX_STDIO_BYTES = 1024 * 1024; // 1 MiB cap per stream
const DEFAULT_MAX_COMPOSITE_OUTPUT_BYTES = 64 * 1024; // 64 KiB UTF-8 cap

const PYTHON_RUNNER = [
  'import io, json, sys, tokenize',
  '__real_stdout = sys.stdout',
  '__payload = json.loads(sys.stdin.read())',
  '__code = __payload["code"]',
  '__inp = __payload.get("input")',
  '__skip = set()',
  'try:',
  '    for tok in tokenize.generate_tokens(io.StringIO(__code).readline):',
  '        if tok.type == tokenize.STRING and tok.start[0] < tok.end[0]:',
  '            __skip.update(range(tok.start[0] + 1, tok.end[0] + 1))',
  'except tokenize.TokenError:',
  '    pass',
  '__lines = __code.splitlines() or ["pass"]',
  '__body = "\\n".join(line if (idx + 1) in __skip else ("    " + line) for idx, line in enumerate(__lines))',
  '__src = "def __gih_run(inp):\\n" + __body + "\\n"',
  '__ns = {}',
  '# Resolve the Python builtin from the builtins namespace.',
  '__bi = __builtins__ if isinstance(__builtins__, dict) else vars(__builtins__)',
  '__run = __bi["exec"]',
  '__run(compile(__src, "<ephemeral>", "exec"), __ns)',
  '__buf = io.StringIO()',
  'sys.stdout = __buf',
  'try:',
  '    __out = __ns["__gih_run"](__inp)',
  'finally:',
  '    sys.stdout = __real_stdout',
  '__real_stdout.write(json.dumps(__out, ensure_ascii=False))',
].join('\n');

function killProcessGroup(child) {
  if (!child?.pid) return;
  try {
    process.kill(-child.pid, 'SIGTERM');
  } catch {
    child.kill('SIGTERM');
  }
  const escalate = setTimeout(() => {
    try {
      process.kill(-child.pid, 'SIGKILL');
    } catch {
      child.kill('SIGKILL');
    }
  }, 200);
  escalate.unref();
}

export class CapabilityFactory {
  constructor({
    adapter,
    registry,
    guard,
    allowTrustedLocalScripts = false,
    maxCompositeOutputBytes = DEFAULT_MAX_COMPOSITE_OUTPUT_BYTES,
  }) {
    this.allowTrustedLocalScripts = allowTrustedLocalScripts === true;
    this.maxCompositeOutputBytes = maxCompositeOutputBytes;
    this.adapter = adapter;
    this.registry = registry;
    this.guard = guard;
    this.ephemeralDisposers = new Map();
    this.activeChildren = new Set();
    this.proposals = [];
    this._proposalSeq = 0;
    this.closed = false;
  }

  _validateName(name) {
    if (typeof name !== 'string' || name.length > 64 || !/^[a-z0-9][a-z0-9_-]*$/i.test(name)) {
      return 'Capability name must match ^[a-z0-9][a-z0-9_-]*$.';
    }
    if (this.registry.get(name) || this.adapter.ctx?.tools?.get?.(name) || name === 'run_code') {
      return `Capability name '${name}' collides with a reserved or existing capability.`;
    }
    return null;
  }

  async _runSelfTests(runner, tests) {
    const testResults = [];
    for (let i = 0; i < tests.length; i++) {
      const tc = tests[i];
      try {
        const actual = await runner(tc.input);
        const passed =
          tc.expected === undefined ? true : JSON.stringify(actual) === JSON.stringify(tc.expected);
        testResults.push({ index: i, passed, actual, expected: tc.expected });
        if (!passed) return { ok: false, error: `Self-test #${i} failed.`, testResults };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        return { ok: false, error: `Self-test #${i} threw: ${msg}`, testResults };
      }
    }
    return { ok: true, testResults };
  }

  _registerEphemeralTool({ name, description, parameters, execute, registryMeta }) {
    if (this.closed) throw new Error('Factory disposed');
    if (this.registry.get(name)) throw new Error('Capability already registered');
    if (this.ephemeralDisposers.size >= this.guard.maxActiveTools) throw new Error('Temporary tool limit reached');
    const disposeTool = this.adapter.registerTool({ name, description, parameters, execute });
    this.registry.register({
      id: name,
      name,
      domain: '能力创造',
      trust_tier: 'T3-ephemeral',
      reversible: true,
      state: { registered: true, installed: true, enabled: true, visible: true, authorized: true },
      binding: 'dynamic',
      interface: { inputs: inputContract(parameters), outputs: {} },
      ...registryMeta,
    });
    this.ephemeralDisposers.set(name, () => {
      disposeTool();
      this.registry.unregister(name);
    });
  }

  async createEphemeralScript({ name, purpose, code, tests = [] }) {
    if (!this.allowTrustedLocalScripts) {
      return {
        ok: false,
        stage: 'policy',
        code: 'SCRIPT_EXECUTION_DISABLED',
        executed: false,
        error: 'Local script execution disabled. No isolation backend configured.',
      };
    }
    const nameErr = this._validateName(name);
    if (nameErr) return { ok: false, stage: 'validate', code: 'INVALID_NAME', executed: false, error: nameErr };
    if (!code) return { ok: false, stage: 'validate', code: 'MISSING_CODE', executed: false, error: 'Code string is required.' };

    const timeoutMs = this.guard.ephemeralTimeoutMs;
    const runInSandbox = (input) => {
      const sandbox = Object.create(null);
      Object.assign(sandbox, {
        __payload: JSON.stringify(input ?? null),
      });
      const wrapped = `((input) => {\n${code}\n})(JSON.parse(__payload))`;
      const script = new vm.Script(wrapped, { filename: `ephemeral:${name}.js` });
      const ctx = vm.createContext(sandbox, {
        codeGeneration: { strings: false, wasm: false },
        microtaskMode: 'afterEvaluate',
      });
      const rawOut = script.runInContext(ctx, { timeout: timeoutMs });
      if (rawOut === undefined) return undefined;
      const serialized = JSON.stringify(rawOut);
      return serialized === undefined ? undefined : JSON.parse(serialized);
    };

    const selfTest = await this._runSelfTests(runInSandbox, tests);
    if (!selfTest.ok) return selfTest;

    this._registerEphemeralTool({
      name,
      description: `[Ephemeral T3] ${purpose}`,
      parameters: { input: { type: 'object', description: 'JSON-serializable input payload' } },
      execute: async (args = {}) => runInSandbox('input' in args ? args.input : args),
      registryMeta: {
        kind: 'ephemeral-tool',
        source: 'trusted-local:js',
        purpose,
        limitations: `临时 node:vm 轻量计算能力（超时 ${timeoutMs}ms，禁用字符串代码生成/WASM；非操作系统级安全边界），会话结束自动清理。`,
        permissions: ['sandbox.compute'],
        side_effects: 'compute-only',
      },
    });

    return {
      ok: true,
      kind: 'ephemeral_script',
      name,
      trust_tier: 'T3-ephemeral',
      testsPassed: selfTest.testResults.length,
      testResults: selfTest.testResults,
    };
  }

  async createEphemeralPython({ name, purpose, code, tests = [] }) {
    if (!this.allowTrustedLocalScripts) {
      return {
        ok: false,
        stage: 'policy',
        code: 'SCRIPT_EXECUTION_DISABLED',
        executed: false,
        error: 'Local script execution disabled. No isolation backend configured.',
      };
    }
    const nameErr = this._validateName(name);
    if (nameErr) return { ok: false, stage: 'validate', code: 'INVALID_NAME', executed: false, error: nameErr };
    if (!code) return { ok: false, stage: 'validate', code: 'MISSING_CODE', executed: false, error: 'Python code string is required.' };

    const timeoutMs = this.guard.ephemeralTimeoutMs;
    const runPython = (input) =>
      new Promise((resolve, reject) => {
        const serialized = JSON.stringify({ code, input: input ?? null });
        const child = spawn('python3', ['-I', '-c', PYTHON_RUNNER], {
          detached: true,
          stdio: ['pipe', 'pipe', 'pipe'],
          env: {
            PATH: process.env.PATH || '/usr/bin:/bin',
            PYTHONNOUSERSITE: '1',
            PYTHONIOENCODING: 'utf-8',
            PYTHONDONTWRITEBYTECODE: '1',
          },
        });
        this.activeChildren.add(child);

        const stdoutChunks = [];
        const stderrChunks = [];
        let stdoutBytes = 0;
        let stderrBytes = 0;
        let settled = false;
        let timedOut = false;

        const finish = (err, value) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          this.activeChildren.delete(child);
          if (err) reject(err);
          else resolve(value);
        };

        const timer = setTimeout(() => {
          timedOut = true;
          killProcessGroup(child);
          finish(new Error(`Python script timed out after ${timeoutMs}ms.`));
        }, timeoutMs);

        child.stdout.on('data', (chunk) => {
          stdoutBytes += chunk.length;
          if (stdoutBytes > MAX_STDIO_BYTES) {
            killProcessGroup(child);
            finish(new Error(`Python stdout exceeded ${MAX_STDIO_BYTES} byte limit.`));
            return;
          }
          stdoutChunks.push(chunk);
        });

        child.stderr.on('data', (chunk) => {
          if (stderrBytes < MAX_STDIO_BYTES) {
            stderrChunks.push(chunk);
            stderrBytes += chunk.length;
          }
        });

        child.on('error', (err) => finish(err));
        child.stdin.on('error', () => {});

        child.on('close', (exitCode, signal) => {
          if (timedOut) return;
          const stderr = Buffer.concat(stderrChunks).toString('utf8').trim().slice(0, 2000);
          if (exitCode !== 0) {
            finish(new Error(stderr || `Python exited with code ${exitCode} (signal ${signal}).`));
            return;
          }
          const stdout = Buffer.concat(stdoutChunks).toString('utf8');
          if (!stdout) {
            finish(null, undefined);
            return;
          }
          try {
            finish(null, JSON.parse(stdout));
          } catch (err) {
            finish(new Error(`Invalid JSON output from Python script: ${err.message}`));
          }
        });

        child.stdin.end(serialized);
      });

    const selfTest = await this._runSelfTests(runPython, tests);
    if (!selfTest.ok) return selfTest;

    this._registerEphemeralTool({
      name,
      description: `[Ephemeral Python T3] ${purpose}`,
      parameters: { input: { type: 'object', description: 'JSON-serializable input payload' } },
      execute: async (args = {}) => runPython('input' in args ? args.input : args),
      registryMeta: {
        kind: 'ephemeral-python-tool',
        source: 'model-created:python-isolated',
        purpose,
        limitations: `临时 Python 独立进程（python3 -I 隔离路径与用户包，超时 ${timeoutMs}ms；非容器级文件系统/网络隔离），会话结束自动清理。`,
        permissions: ['process.python'],
        side_effects: 'local-process',
      },
    });

    return {
      ok: true,
      kind: 'ephemeral_python',
      name,
      trust_tier: 'T3-ephemeral',
      testsPassed: selfTest.testResults.length,
      testResults: selfTest.testResults,
    };
  }

  /**
   * Side-effect-free composition check exposed for pre-registration verification and cap_dry_run.
   */
  checkComposite({ name = null, steps = [], returnKeys = null, legacyFullState = false } = {}) {
    return checkComposition({
      name,
      steps,
      returnKeys,
      legacyFullState: Boolean(legacyFullState),
      registry: this.registry,
      allowTrustedLocalScripts: this.allowTrustedLocalScripts,
    });
  }

  /**
   * Composes multiple existing tools into a reusable sequential pipeline.
   * Each step: { tool: string, staticArgs?: object, inputKey?: string, fromKey?: string, outputKey: string }
   */
  async createCompositeTool({
    name,
    purpose,
    steps = [],
    returnKeys = null,
    legacyFullState = false,
    maxOutputBytes = null,
    hostExecutor,
  }) {
    const nameErr = this._validateName(name);
    if (nameErr) return { ok: false, stage: 'compose', code: 'INVALID_NAME', executed: false, error: nameErr };
    if (typeof hostExecutor !== 'function') {
      return { ok: false, stage: 'compose', code: 'MISSING_EXECUTOR', executed: false, error: 'Composite tool requires a hostExecutor function.' };
    }

    const check = this.checkComposite({ name, steps, returnKeys, legacyFullState });
    if (!check.ok) return check;

    const frozenSteps = structuredClone(steps);
    const pinnedMemberHashes = { ...check.memberContractHashes };
    const selectedKeys = [...check.selectedReturnKeys];
    const useLegacyFullState = legacyFullState === true;
    const outputLimit =
      Number.isInteger(maxOutputBytes) && maxOutputBytes > 0
        ? Math.min(maxOutputBytes, this.maxCompositeOutputBytes)
        : this.maxCompositeOutputBytes;

    // Precompute last-use step index per key so intermediate state is freed immediately after last use.
    const lastUse = new Map([['input', -1]]);
    for (let i = 0; i < frozenSteps.length; i++) {
      const s = frozenSteps[i];
      lastUse.set(s.outputKey, -1);
      if (s.inputKey) {
        const src = s.fromKey ?? 'input';
        lastUse.set(src, i);
      }
    }
    const retainKeys = useLegacyFullState ? new Set(lastUse.keys()) : new Set(selectedKeys);
    for (const k of retainKeys) {
      lastUse.set(k, frozenSteps.length);
    }

    this._registerEphemeralTool({
      name,
      description: `[Composite T3] ${purpose}`,
      parameters: check.externalParameters,
      execute: async (args = {}, exec) => {
        const state = Object.create(null);
        state.input = 'input' in args ? args.input : args;
        const trace = [];

        for (let i = 0; i < frozenSteps.length; i++) {
          const step = frozenSteps[i];
          const sourceKey = step.inputKey ? (step.fromKey ?? 'input') : null;
          const stepArgs = {
            ...step.staticArgs,
            ...(step.inputKey ? { [step.inputKey]: state[sourceKey] } : {}),
          };

          exec?.signal?.throwIfAborted();
          const member = this.registry.get(step.tool);
          if (!member || !member.state.installed || !member.state.enabled || member.state.authorized !== true || !member.state.visible) {
            const err = new Error(`Composite tool '${name}' stopped at step #${i} (${step.tool}): dependency is unavailable or withdrawn.`);
            err.gihDiagnostic = {
              stage: 'execute',
              code: 'MEMBER_UNAVAILABLE',
              stepIndex: i,
              fieldPath: step.tool,
              retryable: false,
              executed: false,
            };
            throw err;
          }
          if (pinnedMemberHashes[step.tool] && member.contract_hash !== pinnedMemberHashes[step.tool]) {
            const err = new Error(`Composite tool '${name}' stopped at step #${i} (${step.tool}): member contract changed since composition.`);
            err.gihDiagnostic = {
              stage: 'execute',
              code: 'MEMBER_CONTRACT_CHANGED',
              stepIndex: i,
              fieldPath: step.tool,
              expectedType: pinnedMemberHashes[step.tool],
              actualType: member.contract_hash ?? 'unknown',
              retryable: false,
              executed: false,
            };
            throw err;
          }

          let out;
          try {
            out = await hostExecutor(step.tool, stepArgs, exec);
            if (out?.ok === false) {
              const memberErr = new Error(out.error ?? 'Member returned ok=false');
              if (out.code) {
                memberErr.gihDiagnostic = {
                  stage: out.stage ?? 'execute',
                  code: out.code,
                  stepIndex: i,
                  fieldPath: out.fieldPath ?? null,
                  expectedType: out.expectedType ?? null,
                  actualType: out.actualType ?? null,
                  retryable: typeof out.retryable === 'boolean' ? out.retryable : null,
                  executed: out.executed !== false,
                };
              }
              throw memberErr;
            }
          } catch (err) {
            const wrapped = new Error(`Composite tool '${name}' failed at step #${i} (${step.tool}): ${err.message}`, {
              cause: err,
            });
            wrapped.gihDiagnostic = err.gihDiagnostic
              ? { ...err.gihDiagnostic, stepIndex: i }
              : {
                  stage: 'execute',
                  code: 'MEMBER_EXECUTION_ERROR',
                  stepIndex: i,
                  fieldPath: step.tool,
                  retryable: null,
                  executed: true,
                };
            throw wrapped;
          }

          state[step.outputKey] = out;
          trace.push({ tool: step.tool, outputKey: step.outputKey, ok: true });

          // Free intermediate values immediately after their last use.
          for (const key of Object.keys(state)) {
            if ((lastUse.get(key) ?? -1) <= i) {
              delete state[key];
            }
          }
        }

        const outputs = useLegacyFullState
          ? { ...state }
          : Object.fromEntries(selectedKeys.map((k) => [k, state[k]]));
        const payload = { outputs, stepsExecuted: trace };
        const serializedBytes = Buffer.byteLength(JSON.stringify(payload), 'utf8');
        if (serializedBytes > outputLimit) {
          return {
            ok: false,
            stage: 'output',
            code: 'OUTPUT_TOO_LARGE',
            truncated: true,
            actualBytes: serializedBytes,
            maxBytes: outputLimit,
            retrieval: {
              available: false,
              reason: 'No external artifact retrieval store configured.',
            },
            stepsExecuted: trace,
            retryable: true,
            executed: true,
          };
        }

        return payload;
      },
      registryMeta: {
        kind: 'composite-tool',
        version: check.version,
        source: 'model-created:composite-pipeline',
        purpose,
        interface: {
          inputs: check.externalInputSchema,
          outputs: check.outputSchema,
        },
        runtimeConstraints: [
          `maxOutputBytes <= ${outputLimit} (UTF-8)`,
          `returnKeys: ${useLegacyFullState ? 'legacyFullState' : selectedKeys.join(', ')}`,
          'member contract hashes pinned at creation time',
        ],
        dependencies: frozenSteps.map((s) => s.tool),
        limitations: '复合能力受其成员工具的权限、契约版本与输出字节上限约束，默认会话级临时有效。',
        permissions: check.requiredPermissions,
        side_effects: check.worstSideEffects,
      },
    });

    return {
      ok: true,
      kind: 'composite_tool',
      name,
      version: check.version,
      status: check.status,
      stepCount: frozenSteps.length,
      dependencies: frozenSteps.map((s) => s.tool),
      returnKeys: useLegacyFullState ? null : selectedKeys,
      legacyFullState: useLegacyFullState,
      wires: check.wires,
      trust_tier: 'T3-ephemeral',
    };
  }

  /** Generates a valid DSH kebab-case SKILL.md draft ready for on-demand loading or user save. */
  draftSkill({ name, description, whenToUse = '', instructions = '' }) {
    if (typeof name !== 'string' || name.length > 64 || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name)) {
      return { ok: false, error: 'DSH Skill name must be kebab-case (^[a-z0-9]+(?:-[a-z0-9]+)*$).' };
    }
    if (!description) return { ok: false, error: 'Skill description is required.' };

    const markdown = [
      '---',
      `name: ${name}`,
      `description: ${JSON.stringify(description.slice(0, 480))}`,
      ...(whenToUse ? [`whenToUse: ${JSON.stringify(whenToUse)}`] : []),
      'disable-model-invocation: false',
      'user-invocable: true',
      'metadata:',
      '  generated_by: gih-dsh-capability-factory',
      '---',
      '',
      instructions.trim() || `# ${name}\n\n${description}`,
      '',
    ].join('\n');

    return {
      ok: true,
      kind: 'skill_draft',
      name,
      relativePath: `skills/${name}/SKILL.md`,
      markdown,
    };
  }

  /**
   * Produces a reviewable persistent DSH bundle proposal without modifying the host profile.
   */
  proposePersistentBundle({ name, purpose, code }) {
    const nameErr = this._validateName(name);
    if (nameErr) return { ok: false, error: nameErr };
    const pkgSlug = name.toLowerCase();
    this._proposalSeq += 1;
    const proposal = {
      proposal_id: `prop_${this._proposalSeq}`,
      created_at: new Date().toISOString(),
      requires_human_approval: true,
      packageJson: {
        name: `dsh-gih-${pkgSlug}`,
        version: '0.1.0',
        type: 'module',
        main: './index.js',
        dsh: { bundle: { patch: './cordis.patch.yml' } },
      },
      cordisPatchYml: `- insert:\n  - id: gih-${pkgSlug}\n    name: 'dsh-gih-${pkgSlug}'\n`,
      purpose,
      codePreview: String(code ?? '').slice(0, 600),
    };
    this.proposals.push(proposal);
    return {
      ok: true,
      kind: 'plugin_proposal',
      note: '持久化安装已生成审批提案，不会未经授权直接修改宿主 cordis.patch.yml。',
      proposal,
    };
  }

  listEphemeral() {
    return [...this.ephemeralDisposers.keys()];
  }

  cleanupAll() {
    this.closed = true;
    for (const child of this.activeChildren) {
      killProcessGroup(child);
    }
    this.activeChildren.clear();
    for (const dispose of this.ephemeralDisposers.values()) {
      dispose();
    }
    this.ephemeralDisposers.clear();
  }
}
