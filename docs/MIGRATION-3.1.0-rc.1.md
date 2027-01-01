# Migration Guide: 3.0.6 → 3.1.0-rc.1 (Upgrade & Rollback)

GIH-DSH `3.1.0-rc.1` is **backward-compatible** with `3.0.x` configurations and supports both **DSH `0.3.0-rc.5` and `0.4.0-rc.2`** (Native mode).

## 1. Configuration Compatibility & Precedence

`3.1.0-rc.1` introduces a unified 3-way `workMode` setting (`autonomous` / `assisted` / `guided`), resolved by `resolveMode(config)` with the following precedence:

1. `bootstrapMode: 'off'` or `workMode: 'off'` (highest precedence — disables GIH tool registration)
2. Explicit `workMode` (`autonomous` -> 1 entry tool, `assisted` -> 3 entry tools, `guided` -> 9 entry tools)
3. Legacy `bootstrapMode` (`single` -> `autonomous`, `minimal` -> `assisted`, `full` -> `guided`; legacy `dual` remains supported with `legacyDualNotice: true`)
4. Legacy `minimalBootstrap: true` -> `assisted` (`false` -> `full`)
5. Default when nothing is specified: `full` (`guided` entry set without forcing `enableProactiveHints: true`)

**Explicit `false` ceiling rule**: Setting `enableProactiveHints: false`, `injectL0Overview: false`, or `registerSkills: false` explicitly in config acts as a ceiling and is never silently re-enabled by `workMode: 'guided'`.

**Default change to note**: `enableProactiveHints` now defaults to `false` across `cordis.patch.yml` and all modes, and hardcoded visual/domain keyword routers (`VISUAL_TASK_RE`, `buildDomainFirstSteps`) have been removed.

## 2. Upgrade from `3.0.6` to Local `3.1.0-rc.1` Candidate

Test in an isolated `DSH_HOME` or dedicated profile first:

```sh
# Optional: back up current profile config
dsh --profile headless --dump-config > before-3.1.yml

# Replace installed bundle with local candidate tarball
dsh plugin --profile headless remove @gih-dsh/bundle
dsh plugin --profile headless add ./gih-dsh-bundle-3.1.0-rc.1.tgz

# Verify single gih-dsh entry and clean load
dsh --profile headless --dump-config
```

To opt into the recommended `assisted` preset on a fresh profile, merge `profiles/gih-assisted.patch.yml` or pick **Assisted** in the DSH plugin settings UI (applies to new sessions).

## 3. Clean Rollback to `3.0.6`

Removing `@gih-dsh/bundle` removes only the GIH bundle entry without affecting other plugins:

```sh
dsh plugin --profile headless remove @gih-dsh/bundle
dsh plugin --profile headless add @gih-dsh/bundle@3.0.6
dsh --profile headless --dump-config
```

If you added `workMode` to `cordis.patch.yml` during evaluation, remove the `workMode` line when rolling back to `3.0.6` (unknown config keys are ignored by `3.0.6`, but cleaning `cordis.patch.yml` keeps the config minimal).
