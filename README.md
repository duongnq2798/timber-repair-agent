<div align="center">

# Timber Repair Agent

**An AI agent that repairs a broken 3D model of a 1,000-year-old pagoda. Every step it takes is traced in Sentry.**

It also tests a practical question for anyone building agents: *how much of a tool's output should the model actually see?*

[![Node 24+](https://img.shields.io/badge/node-%E2%89%A524-339933?logo=node.js&logoColor=white)](https://nodejs.org)
[![TypeScript](https://img.shields.io/badge/TypeScript-strict-3178C6?logo=typescript&logoColor=white)](tsconfig.json)
[![Sentry Agent Tracing](https://img.shields.io/badge/Sentry-Agent%20Tracing-362D59?logo=sentry&logoColor=white)](https://docs.sentry.io/product/insights/ai/agents/)
[![Claude](https://img.shields.io/badge/model-claude--sonnet--5--5-D97757)](src/config.ts)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE)

[Quick start](#-quick-start) · [How it works](#-how-it-works) · [Results](#-results) · [Reading the traces](#-reading-the-traces-in-sentry) · [FAQ](#-faq-and-troubleshooting)

<img src="docs/img/timber-heritage-finish.png" alt="Procedural 3D model of the One Pillar Pagoda, Hanoi, rendered by Timber" width="760">

<sub>The One Pillar Pagoda (Chùa Một Cột), Hanoi, as built by <a href="https://github.com/duongnq2798/timber">Timber</a> from 47 parameters. The agent's job is to keep it standing.</sub>

</div>

---

## TL;DR

> **The cheapest-looking feedback broke the agent, and one span attribute showed why.**

- **Raw tool output is expensive.** On an easy fault, giving the agent the full checker report cost about **2.5×** the input tokens of a one-line summary.
- **A naive summary is worse.** On a harder fault, the compact summary led the agent to **find the correct fix and then undo it**. It kept looping until the turn cap and left the model broken.
- **Sentry located the bug in my code.** The `gen_ai.tool.input` attribute on `set_parameter` spans showed the exact turn where the agent reverted `roof.height` from 1.2 to 0.9. The cause was an ambiguous field name in *my* summarizer. A pass rate or a token count would never have pointed there.
- **The pattern holds across runs.** At the same point (`roof.height = 1.2`, ridge 0.3 m short), v2 reverted in **4 of 5 runs**. No v1 or v3 run ever reverted from 1.2.
- **The fix (v3)** keeps the summary short but labels it clearly. On the easy fault it uses **84% fewer input tokens than raw** and the fewest tool calls. On the hard fault it passes 4/5, against 1/5 for v2.

Full write-ups: [fault A](docs/results-seeded-pillar-height.md) · [fault B, trace autopsy and v3](docs/results-roof-height-and-v3.md)

---

## Contents

- [What](#-what) · [Why](#-why) · [How it works](#-how-it-works)
- [Quick start](#-quick-start) · [Configuration](#%EF%B8%8F-configuration) · [CLI reference](#-cli-reference)
- [The three feedback modes](#-the-three-feedback-modes) · [Results](#-results)
- [Reading the traces in Sentry](#-reading-the-traces-in-sentry)
- [Project layout](#-project-layout) · [FAQ and troubleshooting](#-faq-and-troubleshooting)
- [Limits](#%EF%B8%8F-limits) · [Prior work and credits](#-prior-work-and-credits) · [License](#-license)

---

## 🧭 What

[Timber](https://github.com/duongnq2798/timber) is a procedural CAD model of the One Pillar Pagoda. All 47 dimensions, such as pillar height, roof height and eave width, live in one JSON file. A build script turns that file into 13 watertight 3D parts. A checker then compares the result against a fixed spec:

- **Datums:** six heights from the water up to the ridge. Each must match its target to within 1 µm.
- **Contact graph:** for example, the pillar must touch the floor frame, and the roof must not touch the pond.
- **Watertightness:** every part must be a closed solid.

This repo adds a **repair agent**. It gets a sandbox copy of the model with one parameter broken on purpose, plus four tools:

| Tool | What it does |
|---|---|
| `build_model` | Regenerates all 13 parts, runs the checks, reports what fails |
| `list_parameters` | Lists all 47 parameters with values and units |
| `get_parameter` | Reads one parameter |
| `set_parameter` | Changes one parameter value. Nothing else can be edited. |

The agent succeeds when `build_model` reports `CHECK PASSED`. It has at most 10 turns.

## 💡 Why

Agent builders often wrap a tool, pipe its output to the model, and stop there. That leaves three open questions:

1. **Cost.** A CAD checker can emit 30 kB of JSON. Does the model need all of it?
2. **Behaviour.** If the output is summarized, does the agent still find the bug, or does it start looping?
3. **Debuggability.** When the agent fails, how do you find out *which* step went wrong?

A CAD model is a good test bed because it is **deterministic and verifiable**. The same parameters always produce the same geometry, and a pass is judged by the checker, not by an LLM. Any difference between runs comes from the agent.

## 🔧 How it works

```mermaid
flowchart TB
    subgraph CLI["src/run.ts"]
        A["--mode v1 / v2 / v3<br/>--seed roof.height=0.9"]
    end

    subgraph SB["runs/&lt;run-id&gt;/ (fresh sandbox)"]
        D[("data/<br/>chua-mot-cot.json")]
        MB["model-builder<br/>build.ts → check.ts"]
        LR[["lint-report.json"]]
    end

    subgraph AG["src/agent.ts (tool-use loop, ≤ 10 turns)"]
        L{"Claude<br/>claude-sonnet-5-5"}
        T["src/tools.ts<br/>feedback mode v1 · v2 · v3"]
    end

    PIN[("Timber, pinned<br/>dff07848, read-only")]
    S[("Sentry<br/>Agent Tracing")]

    PIN -- "copy + seed one fault" --> SB
    A --> AG
    L -- tool_use --> T
    T -- set_parameter --> D
    T -- build_model --> MB
    MB --> LR
    LR -- "raw / compact / anchored" --> T
    T -- tool_result --> L
    AG -. spans .-> S
```

**One run, step by step**

1. `run.ts` copies the pinned Timber into `runs/<run-id>/` and writes one broken value, for example `roof.height = 0.9` (the correct value is 1.5). The pinned checkout is never written to.
2. `agent.ts` starts a Claude tool-use loop. The model chooses tools, and `tools.ts` runs them against the sandbox.
3. `build_model` runs Timber's real `build.ts` and `check.ts`. Their output goes back to the model in one of three [feedback modes](#-the-three-feedback-modes).
4. The loop ends when the checks pass (the model then writes a one-line explanation) or after 10 turns.
5. The pass result, turns, tool calls and tokens go to `runs/<run-id>/metrics.json`. The full trace goes to Sentry.

**What one trace looks like**

```mermaid
flowchart TD
    R["gen_ai.invoke_agent<br/>invoke_agent timber-repair v2-…<br/><i>gen_ai.conversation.id · timber.mode · timber.passed</i>"]
    R --> C1["gen_ai.chat · claude-sonnet-5-5<br/><i>tokens · cost (automatic)</i>"]
    C1 --> H1["http.client · POST api.anthropic.com"]
    R --> T1["gen_ai.execute_tool · build_model<br/><i>timber.check.passed · gen_ai.tool.call.result</i>"]
    R --> T2["gen_ai.execute_tool · set_parameter<br/><i>gen_ai.tool.input = {name, value}</i>"]
    R --> C2["gen_ai.chat · … next turn"]
```

| Span | Created by | Key attributes |
|---|---|---|
| `gen_ai.invoke_agent` | `agent.ts`, one per run | `gen_ai.conversation.id` (the run id), `gen_ai.agent.name`, `timber.mode`, `timber.turns`, `timber.tool_calls`, `timber.passed`, token totals |
| `gen_ai.chat` | `anthropicAIIntegration` (automatic) | model, input and output tokens, estimated cost, prompts and responses |
| `gen_ai.execute_tool` | `agent.ts`, one per tool call | `gen_ai.tool.name`, `gen_ai.tool.input`, `gen_ai.tool.call.result` (first 4 kB), `timber.check.passed`, `timber.tool.error` |

The whole instrumentation is [`src/instrument.ts`](src/instrument.ts) plus two `Sentry.startSpan` calls in [`src/agent.ts`](src/agent.ts).

---

## 🚀 Quick start

**Requirements:** Node.js 24+, git, and about 1 GB of disk. Real runs also need an Anthropic API key and a Sentry project. Both have free tiers, and Sentry's Developer plan includes Agent Tracing.

```bash
git clone https://github.com/duongnq2798/timber-repair-agent.git
cd timber-repair-agent
npm install
npm run setup          # clones Timber at the pinned commit, installs its deps once, creates .env
```

**1. Offline run. No API key and no network needed.** A scripted model fixes the default fault. This proves the sandbox, the CAD build and the checks all work:

```bash
npm run demo:offline
```

The output should end with `"passed": true`. The run takes about 70 s, because each real CAD build takes about 30 s.

**2. Real agent with tracing.** Add your keys to `.env`:

```ini
ANTHROPIC_API_KEY=sk-ant-...
SENTRY_DSN=https://<key>@o<org>.ingest.us.sentry.io/<project>
```

Then repair the hard fault with the best feedback mode:

```bash
npm run run:v3 -- --seed roof.height=0.9
```

**3. Open Sentry → Explore → Agents.** The run shows up on the dashboard, and its trace opens as a waterfall. For the queries used in this project, see [Reading the traces](#-reading-the-traces-in-sentry).

> [!TIP]
> To reproduce the whole experiment, use the loop in [Reproducing the results](#reproducing-the-results).

## ⚙️ Configuration

All settings come from `.env`, which `npm run setup` creates from [`.env.example`](.env.example). Never commit `.env`.

| Variable | Required | Default | Purpose |
|---|---|---|---|
| `ANTHROPIC_API_KEY` | for real runs | – | Claude API key |
| `ANTHROPIC_MODEL` | no | `claude-sonnet-5-5` | Model id the agent uses |
| `SENTRY_DSN` | for traces | – | Without it, spans are created but not sent |
| `SENTRY_ENVIRONMENT` | no | `hackathon` | Environment tag in Sentry |
| `TIMBER_PINNED` | no | `../timber-pinned-dff0784` | Path to the pinned Timber checkout |

Fixed limits live in [`src/config.ts`](src/config.ts): `MAX_TURNS = 10`, and `max_tokens = 1024` per model call.

## 📟 CLI reference

```bash
node --env-file=.env --import tsx src/run.ts --mode <v1|v2|v3> [--seed <param>=<value>] [--fake]
```

| Flag | Default | Meaning |
|---|---|---|
| `--mode` | `v2` | Which [feedback mode](#-the-three-feedback-modes) `build_model` uses |
| `--seed` | `pillar.height=3` | Parameter to break before the agent starts. Any of the 47 names from `list_parameters` works |
| `--fake` | off | Use the scripted model in [`src/fake-model.ts`](src/fake-model.ts). Offline, and it only fixes `pillar.height` |

| npm script | Equivalent |
|---|---|
| `npm run setup` | One-time setup. Safe to run again |
| `npm run demo:offline` | `--mode v3 --fake` |
| `npm run run:v1` / `run:v2` / `run:v3` | Real agent in that mode (append `-- --seed …`) |
| `npm run typecheck` | `tsc --noEmit` |

**Seeded faults used in the results**

| Name | Seed | Correct | Symptom |
|---|---|---|---|
| A: datum shift | `pillar.height=3` | 4 | The build succeeds, and four datums come out 1 m too low |
| B: build crash | `roof.height=0.9` | 1.5 | The build crashes in `box()` with a negative height. The error names no parameter |

## 🔬 The three feedback modes

Only one thing changes between modes: the text that `build_model` returns to the model. Below is the same situation in each mode, with `roof.height` at 1.2 and the ridge 0.3 m too low:

<table>
<tr><th>Mode</th><th>What the model reads</th></tr>
<tr><td><b>v1 raw</b></td><td>The checker's console output plus the whole <code>lint-report.json</code>: about 30 kB, with every datum, every contact pair and every part.</td></tr>
<tr><td><b>v2 compact</b></td><td>

```
CHECK FAILED:
- datum ridgeZ: declared 7.9, expected 7.6
```

</td></tr>
<tr><td><b>v3 compact + anchors</b></td><td>

```
CHECK FAILED:
- datum ridgeZ: target 7.9 m (fixed spec, do not chase the other number); current parameters give 7.6 m (off by -0.3 m)
Datum chain, bottom to top (ok = matches target): waterZ 0 ok, bankTopZ 1 ok, pillarTopZ 4 ok, floorTopZ 4.2 ok, eaveZ 6.4 ok, ridgeZ 7.6 (target 7.9) FAIL
```

</td></tr>
</table>

The v2 bug is easy to miss. In Timber's report, `declared` is the fixed *target* and `expected` is the value the current parameters *produce*. "Expected 7.6" reads like the goal. v2 also drops the datums that pass, so the agent cannot see that the eave at 6.4 m is correct, or that ridge minus eave is the roof height. v3 fixes both problems in about the same number of characters.

## 📊 Results

Model `claude-sonnet-5-5`. Every run starts from a fresh sandbox. Token counts come from the API `usage` field.

**Fault A: `pillar.height=3` (datum shift)**

| Mode | Runs | Passed | Avg turns | Avg tool calls | Avg input tokens |
|---|---|---|---|---|---|
| v1 raw | 3 | 3/3 | 3.7 | 5.0 | 36,267 |
| v2 compact | 4 | 4/4 | 5.3 | 9.3 | 13,271 |
| **v3 anchors** | 2 | 2/2 | **3.0** | **4.0** | **5,675** |

**Fault B: `roof.height=0.9` (build crash with a cliff)**

| Mode | Runs | Passed | Avg turns | Avg tool calls | Avg input tokens |
|---|---|---|---|---|---|
| v1 raw | 5 | **5/5** | 7.8 | 17.6 | 44,569 |
| v2 compact | 5 | **1/5** | 9.6 | 24.6 | 33,468 |
| v3 anchors | 5 | 4/5 | 9.0 | 20.6 | 29,857 |

The most telling number comes straight from Sentry. Query every `set_parameter` span whose `gen_ai.tool.input` touches `roof.height`, and group the results by trace. Almost every run reaches the same point: `roof.height = 1.2`, the build stops crashing, and the ridge is 0.3 m short. What each mode did next:

| Mode | Runs that reached 1.2 | Next move: 1.5 (correct) | Next move: back to 0.9 |
|---|---|---|---|
| v1 raw | 5 | 5 | 0 |
| v2 compact | 5 | 1 | **4** |
| v3 anchors | 3 | 3 | 0 |

The same situation produced opposite decisions, and the only difference was the wording of one tool result. (Of the other two v3 runs, one went straight to 1.5. The other never got past the crash; see below.)

<details>
<summary><b>The trace autopsy: how one span attribute found the bug</b></summary>

<br>

In Sentry Explore, filter to `span.op:gen_ai.execute_tool`, `span.description:"execute_tool set_parameter"` and the trace id of a failed run. Then add `gen_ai.tool.input` as a column and sort by timestamp:

<img src="docs/img/v2-revert-annotated.png" alt="set_parameter spans of a failed v2 run with the revert highlighted" width="760">

The agent set `roof.height` to 1.2. In the waterfall, the one long `build_model` span (36 s) is the only build that got past the crash. On the next turn the agent set the value back to 0.9 and never changed it again:

<img src="docs/img/v2-waterfall-annotated.png" alt="Waterfall of the failed v2 run" width="760">

With `gen_ai.tool.call.result` recorded, the **Conversations** view shows exactly what the agent read and what it did next. Here is another failed v2 run:

<img src="docs/img/v2-conversation-annotated.png" alt="Sentry Conversations view: roof.height 1.2, build output 'declared 7.9, expected 7.6', then revert to 0.9" width="760">

The 56-byte tool result `ridgeZ: declared 7.9, expected 7.6` is the whole bug. "Expected 7.6" reads like the goal.

A failed v3 run shows a **different** cause in its trace: `roof.height` goes 1.0 → 1.1 → 0.9. Both 1.0 and 1.1 still crash, each with a different message, so the agent stopped probing one step before the cliff.

Full analysis: [docs/results-roof-height-and-v3.md](docs/results-roof-height-and-v3.md)

</details>

### Reproducing the results

```bash
for i in 1 2 3; do
  for m in v1 v2 v3; do
    npm run run:$m -- --seed pillar.height=3
    npm run run:$m -- --seed roof.height=0.9
  done
done
```

Each run writes `runs/<run-id>/metrics.json` and costs a few US cents, about 11 at most. Sentry's AI Agents dashboard estimated **$1.48** for all 27 runs in this repo:

<img src="docs/img/agents-dashboard.jpg" alt="Sentry AI Agents dashboard: 27 runs, 374 tool calls, $1.48 estimated cost, and the Conversations list" width="760">

## 🔎 Reading the traces in Sentry

| I want to see… | Go to | Query or action |
|---|---|---|
| All runs, their cost and tool usage | **Explore → Agents** | Filter to project `timber-repair-agent` |
| One run as a waterfall | **Explore → Traces** | `span.op:gen_ai.invoke_agent`, then click the trace id |
| Every parameter change in a run, in order | **Explore → Traces** (span samples) | `span.op:gen_ai.execute_tool span.description:"execute_tool set_parameter" trace:<id>`, add the column `gen_ai.tool.input`, sort by `timestamp` ascending |
| Which builds passed | **Explore → Traces** | `span.description:"execute_tool build_model"`, add the column `timber.check.passed` |
| What the model read after each tool call | Span details | `gen_ai.tool.call.result` on any `execute_tool` span |
| The full conversation | **Explore → Agents → Conversations** | Search by run id (the `gen_ai.conversation.id`) |

## 🗂 Project layout

```
.
├── src/
│   ├── instrument.ts   Sentry.init: Anthropic integration, gen_ai input/output recording
│   ├── run.ts          CLI: create sandbox → seed fault → run agent → write metrics → flush Sentry
│   ├── agent.ts        Tool-use loop, invoke_agent and execute_tool spans
│   ├── tools.ts        The 4 tools and the v1 / v2 / v3 feedback formatters
│   ├── sandbox.ts      Copies the pinned Timber into runs/<id>/ and writes the seeded fault
│   ├── fake-model.ts   Scripted model for offline runs
│   └── config.ts       Paths, model id, turn cap
├── scripts/setup.mjs   One-time setup, safe to run again
├── docs/               Results, trace autopsy, screenshots, DEV post draft
├── PIN.md              The exact Timber commit used
├── PRIOR-WORK.md       What existed before this challenge and what is new
└── runs/               (gitignored) one sandbox and metrics.json per run
```

## ❓ FAQ and troubleshooting

<details>
<summary><b><code>CredentialsError: Could not resolve authentication method</code></b></summary>

The API key is not reaching the process. Use the npm scripts or `node --env-file=.env …`. Plain `npx tsx src/run.ts` does not read `.env`. On Windows, also check that `.env` was saved **without a BOM**. With a BOM, the first variable name becomes `﻿ANTHROPIC_API_KEY` and is silently ignored.
</details>

<details>
<summary><b><code>ERR_MODULE_NOT_FOUND 'sculta-3d'</code> inside a sandbox</b></summary>

`runs/baseline/model-builder/node_modules` is missing. Run `npm run setup` again.
</details>

<details>
<summary><b>Why does a run take 70–130 s?</b></summary>

`build_model` runs a real CAD build with boolean operations. It takes about 4 s when the build crashes early, and up to about 36 s for a full build and check. Model calls take 1–4 s each. The waterfall makes the split obvious.
</details>

<details>
<summary><b>Can the agent change Timber itself?</b></summary>

No. Its only write access is `set_parameter`, which edits the sandbox copy of `data/chua-mot-cot.json`. The pinned checkout is never written to (see `sandbox.ts`).
</details>

<details>
<summary><b>Each run adds about 100 MB to <code>runs/</code></b></summary>

Each sandbox includes a copy of the model-builder's `node_modules`. You can delete the `runs/v*-*` folders at any time. Keep `runs/baseline/`.
</details>

<details>
<summary><b>Can I use another model?</b></summary>

Yes. Set `ANTHROPIC_MODEL`, and Sentry's Anthropic integration records any Claude model. All results in this repo used `claude-sonnet-5-5`.
</details>

## ⚠️ Limits

This is a small experiment, not a benchmark.

- 2 to 5 runs per cell, with one model, one building and two seeded faults. Treat the pass rates as signals, not statistics. On fault B, raw feedback (v1) was the most robust: 5/5, against 4/5 for v3. v3 used 33% fewer input tokens.
- The fault A v2 row includes one extra run made while checking the setup, so it has n = 4.
- v3's wording was written *after* reading the failed v2 trace. It was tested on both faults, but not on an unseen third fault.
- The remaining v3 failure on fault B needs a change in Timber: the crash message should name the parameter that produced the negative dimension. That is out of scope here.

## 🙏 Prior work and credits

- **[Timber · Mộc Bản](https://github.com/duongnq2798/timber)** (MIT, same author) provides the procedural model, its 47 parameters, the build pipeline and the checker. It was built earlier, for the Fireworks Ultra-fast Buildathon 2026, and is used here unmodified at commit [`dff07848`](https://github.com/duongnq2798/timber/commit/dff07848d1ff7dbce562a469760d01fd177a67e2). See [PIN.md](PIN.md) and [PRIOR-WORK.md](PRIOR-WORK.md).
- **New in this repo:** the agent loop, the tool layer, the three feedback modes, all Sentry instrumentation, and every experiment and analysis.
- Built for the [DEV × Sentry Agent Tracing Challenge](https://dev.to/challenges/sentry-2026-12-02).

## 📄 License

[MIT](LICENSE)
