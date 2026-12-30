/**
 * Local definition store and standalone test adapter. See dsh-plugin.js for the DSH host.
 * Wraps Cordis Context (`ctx.tools`, `ctx.skills`, `ctx.on`, `ctx.effect`, `ctx.storageDomain`)
 * and provides a simulated host for testing and local CLI experimentation.
 */

function runDisposers(disposers, label) {
  const errors = [];
  for (let i = disposers.length - 1; i >= 0; i--) {
    try {
      disposers[i]();
    } catch (err) {
      errors.push(err);
    }
  }
  if (errors.length === 1) throw errors[0];
  if (errors.length > 1) throw new AggregateError(errors, `${label} dispose failed`);
}

function runWaterfall(list, arg, terminal) {
  const step = async (idx) => {
    if (idx >= list.length) return terminal();
    let called = false;
    return list[idx](arg, () => {
      if (called) throw new Error('Middleware called next() more than once.');
      called = true;
      return step(idx + 1);
    });
  };
  return step(0);
}

export class DshAdapter {
  constructor(ctx) {
    this.ctx = ctx;
    this.disposers = new Set();
    this.toolDisposers = new Map();
    this.activeToolNames = new Set();
    this.dynamicTools = new Map();
    this.stepCounter = 0;
    this.pendingNextStepTools = null;
  }

  registerTool(toolDef) {
    if (!toolDef?.name || typeof toolDef.execute !== 'function') {
      throw new Error('Invalid tool definition: requires name and execute()');
    }
    const prevDispose = this.toolDisposers.get(toolDef.name);
    if (prevDispose) prevDispose();

    const hostDispose = this.ctx?.tools?.register?.(toolDef);
    this.dynamicTools.set(toolDef.name, toolDef);
    let disposed = false;
    const dispose = () => {
      if (disposed) return;
      disposed = true;
      this.disposers.delete(dispose);
      if (this.toolDisposers.get(toolDef.name) === dispose) {
        this.toolDisposers.delete(toolDef.name);
        this.dynamicTools.delete(toolDef.name);
      }
      if (typeof hostDispose === 'function') hostDispose();
    };
    this.disposers.add(dispose);
    this.toolDisposers.set(toolDef.name, dispose);
    return dispose;
  }

  /**
   * Mirrors DSH's per-step ToolStep freeze semantics:
   * Activating or deactivating tools schedules the updated toolset for the NEXT step.
   */
  setActiveTools(toolNames) {
    this.pendingNextStepTools = new Set(toolNames);
    return {
      scheduledCount: this.pendingNextStepTools.size,
      effectiveOnStep: this.stepCounter + 1,
      activeToolsScheduled: [...this.pendingNextStepTools],
    };
  }

  advanceStep() {
    this.stepCounter += 1;
    if (this.pendingNextStepTools) {
      this.activeToolNames = this.pendingNextStepTools;
      this.pendingNextStepTools = null;
    }
    return {
      step: this.stepCounter,
      frozenToolNames: [...this.activeToolNames],
    };
  }

  getFrozenActiveTools() {
    return [...this.activeToolNames];
  }

  _subscribe(event, handler) {
    const dispose = this.ctx?.on?.(event, handler);
    if (typeof dispose === 'function') {
      this.disposers.add(dispose);
      return () => {
        this.disposers.delete(dispose);
        dispose();
      };
    }
    return () => {};
  }

  onPreStep(handler) {
    return this._subscribe('agent/pre-step', handler);
  }

  onPreExecute(handler) {
    return this._subscribe('tools/pre-execute', handler);
  }

  onToolResult(handler) {
    return this._subscribe('tools/result', handler);
  }

  registerSkill(skillRegistration) {
    const dispose = this.ctx?.skills?.register?.(skillRegistration);
    if (typeof dispose === 'function') {
      this.disposers.add(dispose);
      return () => {
        this.disposers.delete(dispose);
        dispose();
      };
    }
    return () => {};
  }

  addDisposer(fn) {
    if (typeof fn === 'function') this.disposers.add(fn);
  }

  dispose() {
    const list = [...this.disposers];
    this.disposers.clear();
    this.toolDisposers.clear();
    this.dynamicTools.clear();
    runDisposers(list, 'DshAdapter');
  }
}

/**
 * Standalone lightweight Cordis-compatible host for local testing & development
 * without requiring a running DeepSeek Harness server.
 */
export function createStandaloneHost() {
  const registeredTools = new Map();
  const registeredSkills = new Map();
  const listeners = new Map();
  const effects = [];

  const ctx = {
    currentAgent: { id: 'standalone-agent' },
    tools: {
      register(tool) {
        if (registeredTools.has(tool.name)) throw new Error(`Duplicate tool: ${tool.name}`);
        registeredTools.set(tool.name, tool);
        return () => {
          if (registeredTools.get(tool.name) === tool) {
            registeredTools.delete(tool.name);
          }
        };
      },
      get(name) {
        return registeredTools.get(name);
      },
      getAll() {
        return [...registeredTools.values()];
      },
      async execute(name, args, exec = {}) {
        exec.signal?.throwIfAborted();
        const tool = registeredTools.get(name);
        if (!tool) {
          throw new Error(`UNKNOWN_TOOL: ${name}`);
        }
        const preList = listeners.get('tools/pre-execute') ?? [];
        const decision = await runWaterfall(preList, { ...exec, name, args }, () => ({ kind: 'allow' }));
        if (decision?.kind !== 'allow') {
          throw new Error(`TOOL_BLOCKED(${decision?.kind}): ${decision?.reason ?? 'denied'}`);
        }
        const resultListeners = listeners.get('tools/result') ?? [];
        const startedAt = performance.now();
        let value;
        try {
          value = await tool.execute(args, { ...exec, signal: exec.signal ?? new AbortController().signal });
        } catch (err) {
          const durationMs = Math.round(performance.now() - startedAt);
          const errMsg = err instanceof Error ? err.message : String(err);
          for (const fn of resultListeners) {
            try {
              await fn({ name, args, ok: false, error: errMsg, durationMs });
            } catch {
              // Preserve original tool error when a telemetry listener fails.
            }
          }
          throw err;
        }
        const durationMs = Math.round(performance.now() - startedAt);
        for (const fn of resultListeners) {
          try {
            await fn({ name, args, value, ok: true, durationMs });
          } catch {
            // Preserve tool return value when a telemetry listener fails.
          }
        }
        return value;
      },
    },
    skills: {
      register(skill) {
        registeredSkills.set(skill.name, skill);
        return () => {
          if (registeredSkills.get(skill.name) === skill) {
            registeredSkills.delete(skill.name);
          }
        };
      },
      list() {
        return [...registeredSkills.values()];
      },
    },
    on(event, handler) {
      let arr = listeners.get(event);
      if (!arr) {
        arr = [];
        listeners.set(event, arr);
      }
      arr.push(handler);
      return () => {
        const idx = arr.indexOf(handler);
        if (idx >= 0) arr.splice(idx, 1);
      };
    },
    async emitPreStep(payload) {
      const list = listeners.get('agent/pre-step') ?? [];
      return runWaterfall(list, payload, () => ({ kind: 'enter', messages: payload.messages ?? [] }));
    },
    effect(fn) {
      const disposer = fn();
      if (typeof disposer === 'function') effects.push(disposer);
      return disposer;
    },
    dispose() {
      const pending = effects.splice(0);
      registeredTools.clear();
      registeredSkills.clear();
      listeners.clear();
      runDisposers(pending, 'Standalone host');
    },
  };

  return ctx;
}
