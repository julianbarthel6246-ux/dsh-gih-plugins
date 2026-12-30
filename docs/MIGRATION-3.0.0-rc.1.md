# Migration Guide: 2.2.1-rc.2 → 3.0.0-rc.1

GIH-DSH `3.0.0-rc.1` is **fully backward-compatible** with `2.2.1-rc.2` configurations (`minimalBootstrap: true/false` continues to work unchanged).

## New Configuration Options
- `bootstrapMode`: `'off' | 'single' | 'dual' | 'minimal' | 'full'` (supersedes boolean `minimalBootstrap` when provided).
- `lazyBootstrap`: `boolean` (default `false`; set `true` to defer static reference catalog & knowledge directory parsing until first query — cuts cold boot from ~63ms to ~1.4ms).

## New Runtime Exports
- `@gih-dsh/bundle/algebra` (`CapabilityAlgebraExecutor`, `verifyAlgebraGraph`)
- `@gih-dsh/bundle/sdk` (`validateCapabilityContract`, `checkHostCompatibility`, `generatePluginScaffold`)
- `runtime.algebra`: Pre-wired `CapabilityAlgebraExecutor` instance.

## New `org_manage` Actions
- `sketch_org`, `activate_org`, `downscale_budget`, `shed`
- `trace_form`, `trace_dsh_op`, `diagnose_antipattern`, `filter_forms`

## New Pure-Compute Local Tools (12 Total)
Added `gih_math_stats`, `gih_unit_convert`, `gih_graph_analyze`, `gih_json_query`, `gih_csv_parse`, `gih_schema_infer`, `gih_markdown_outline`, `gih_text_diff`, `gih_code_inspect`, `gih_host_introspect` alongside `gih_tokenize` and `gih_word_stats`.
