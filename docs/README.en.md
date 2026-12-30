# GIH-DSH for DeepSeek Harness

One community bundle for discovering capabilities, inspecting examples and composing local computations in DSH Native mode. The model can answer directly. The plugin does not impose a task planner.

## Install the release candidate

Tested with DSH 0.4.0-rc.2, Node.js 24.24.0 and Linux. Add the [Format 1 index](https://raw.githubusercontent.com/julianbarthel6246-ux/dsh-gih-plugins/main/market/index.json) in Discover, or use the CLI.

```sh
dsh plugin --profile headless add "git+https://github.com/julianbarthel6246-ux/dsh-gih-plugins.git#v3.0.0-rc.2"
dsh --profile headless --dump-config
```

For a single initial tool, merge [this overlay](../profiles/gih-single.patch.yml) into the profile patch. Call cap_discover with openManager set to true to expose org_manage in the next step. The default full mode exposes nine GIH tools. Catalog references are not installed providers. Graph verification checks the supplied assertions only. Applying an organization sketch starts no agents.

This replaces the four v0.2.1 listings in the index. Existing installations remain intact. It does not replace the behavior of the old guard, brake, watcher or telemetry plugin. Try a separate profile first. To remove the new bundle, use `dsh plugin --profile headless remove @gih-dsh/bundle`.

## Development

From this repository, run `npm ci --ignore-scripts` and `npm run verify`. Headless smoke tests use a real DSH CLI with a scripted provider. These tests do not establish model quality or Windows compatibility.
