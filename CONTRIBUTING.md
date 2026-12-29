# Contributing to `dsh-gih-plugins`

Thank you for contributing! Every change in this repository follows four strict design rules:

1. **Strict Plugin Independence**: Each package under `packages/dsh-plugin-gih-*` must build, install, run, toggle off, and uninstall with zero dependencies on sibling plugins.
2. **Zero Overhead on Healthy Turns**: Runtime hooks must not inject prompt tokens, register unneeded tools, or slow down normal execution when no anomaly or user-requested watch occurs.
3. **Host Safety & Replay Integrity**:
   - Never short-circuit `tools/pre-execute` with `{ kind: 'allow' }` without calling `await next()`.
   - Use monotonic `ctx.tools.guard()` for fail-closed denials and always include actionable compliant recovery guidance.
   - Persist session state strictly via `appendPluginRecord(..., 'plugin:<ns>/<name>', ...)` (`ignorable: true`) so uninstalling never breaks session replay.
   - Never use `!!js` YAML tags in `cordis.patch.yml` or `patches/*.yml`.
4. **Verification Gate**: Before opening a PR, run:
   ```bash
   pnpm run build
   pnpm run typecheck
   pnpm test
   pnpm run verify
   ```
