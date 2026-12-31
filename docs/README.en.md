# GIH-DSH

**Let the model choose which tools to use and how to combine them.**

A community plugin for [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) · [3.0.3](https://github.com/julianbarthel6246-ux/dsh-gih-plugins/releases/tag/v3.0.3) · [简体中文](../README.md) · [MIT](../LICENSE)

GIH-DSH lets a model find tools, inspect their inputs and outputs, and read working examples. It can answer a simple question directly, call one tool, or combine several local operations. You can register a new tool without having to design a workflow for every task that might use it.

In `single` mode, the model starts with one GIH tool for discovery. The default `full` mode exposes nine GIH tools. Both leave DSH's own tools and access controls in place.

## Try a task

> I was told the total was 184. Can you check it and count how many students scored at least 90? Keep the leading zeros in student IDs and watch for line breaks in the notes.

```csv
id,notes,score
001,"first line
second line",95
002,ok,88
```

**The scores add up to 183, one point below the reported total. Only student `001` scored at least 90.**

One approach is to parse the CSV once, keeping the two lines of the first note in a single record. Two branches can then use the same rows. One adds the scores and the other counts qualifying students. An assertion that the total equals 184 fails. The [DSH test](../tests/dsh/host.test.js) also checks the count separately.

## Real-world A/B showcase: Pelican on a bicycle

In a single-run Windows Desktop comparison using `DeepSeek-V4.1-Flash Max` on the same single-file HTML/CSS/SVG prompt, the [GIH run](../examples/showcase/pelican-bicycle/with-gih.html) (`68.1 KB / 1,670 lines`) added **2-bone inverse-kinematics pedaling**, a **synthesized Web Audio double bell**, **container queries**, `prefers-reduced-motion`, and caught headline/tail overlap plus paused sub-animations — compared with the [baseline](../examples/showcase/pelican-bicycle/baseline.html) (`45.7 KB / 1,015 lines`, CSS breeze toggle only), at higher time/token cost (`17m07s / 64 steps / ¥1.558` vs `9m53s / 37 steps / ¥0.8706`). [Full comparison & notes →](../examples/showcase/pelican-bicycle/README.md)

## What happens when a tool changes?

In a [runtime registration test](../tests/dsh/rc2.test.js), a developer adds a tool that takes an array of words. The model can inspect the input, find a tokenizer and compose the two. Given `red blue gold`, the combination reports a maximum length of 4 and a tie count of 2. If the developer withdraws the tool or changes its contract, the old combination stops and reports why. The word-length tool is a test fixture.

The model can also look up ways to organize work. A peer review entry explains how to keep judgments independent and preserve dissenting views. The model can use the ideas or skip them. Saving a plan starts no other agents.

Try discovery from the source directory. These commands inspect bundled tools and references offline, without opening a DSH session.

```sh
node bin/gih-dsh.mjs discover 同行评审 --limit=3
node bin/gih-dsh.mjs inspect gih_json_query --depth=learning
```

## Install

Use **DSH `0.3.0-rc.5` or `0.4.0-rc.2` in Native mode**, Git and pnpm. Users on DSH `0.3.0-rc.5` do not need to upgrade. Try a separate profile first. Add the [market index](https://raw.githubusercontent.com/julianbarthel6246-ux/dsh-gih-plugins/main/market/index.json) in Discover or run the following commands.

```sh
dsh plugin --profile headless add "git+https://github.com/julianbarthel6246-ux/dsh-gih-plugins.git#v3.0.3"
dsh --profile headless --dump-config
```

Check for a single `id: gih-dsh` entry. To start with one tool, merge [this overlay](../profiles/gih-single.patch.yml) into the profile's `cordis.patch.yml` and reload. Calling `cap_discover` with `openManager: true` makes `org_manage` available in the next step. The agent can later use `shed` to return to one entry while retaining its history.

Remove the bundle with `dsh plugin --profile headless remove @gih-dsh/bundle`. The four v0.2.1 plugins remain installed until you remove them. The new bundle does not take over the old guard, brake, watcher or telemetry settings. See the [migration notes in Chinese](MIGRATION-v0.2.1.md).

## Scope and testing

There are 12 optional local tools and 200 reference entries. A catalog match does not grant access. The eight operations available in Native graphs can call only eligible local computation tools enabled for the current agent and visible in the current step. A preflight check does not execute the computation.

From the repository root, run `npm ci --ignore-scripts` and `npm run verify`. The [CI workflow](../.github/workflows/ci.yml) verifies installation, headless execution, market validation and removal on both DSH `0.3.0-rc.5` and `0.4.0-rc.2`. The five-mode headless test uses a real DSH CLI and scripted model replies. It measures interface behavior. Installation, loading, `cap_discover` capability registration and the 10 bundled skills have been verified on a real Windows Desktop profile; multi-step live model choices and PTC remain untested.

GIH stands for General Intelligence Harness. In DSH we want to explore a practical question. How far can a model get with clear tool descriptions, working examples and feedback when a call fails?

We welcome [examples of tools a model tried for the first time](https://github.com/julianbarthel6246-ux/dsh-gih-plugins/issues/new?template=org_behavior_showcase.md). Which example helped? Where did the model get stuck? Remove private paths, keys and conversation details before posting.
