---
title: My agent fixed the pagoda, then undid its own fix. One Sentry span showed why.
published: false
tags: devchallenge, sentrychallenge, ai, typescript
---

*This is a submission for the [Sentry Agent Tracing Challenge](https://dev.to/challenges/sentry-2026-12-02)*

![Timber's procedural model of the One Pillar Pagoda, Hanoi](./img/timber-heritage-finish.png)

## What I Built

**Timber** is a procedural 3D model of the One Pillar Pagoda (Chùa Một Cột) in Hanoi that I built earlier for another hackathon. Every dimension lives in one JSON file of 47 parameters, each tied to a source or marked as an estimate. A build script turns them into 13 watertight parts, and a checker compares the result against a fixed spec: six height datums from the water up to the ridge, a contact graph (the pillar must touch the floor frame, the roof must not touch the pond), and watertightness for every part.

For this challenge I built a **repair agent** on top of a pinned copy of Timber (commit `dff07848`). It gets a model with one broken parameter and four tools: `build_model`, `list_parameters`, `get_parameter` and `set_parameter`. Its job is to make the checks pass again by changing parameters only.

- Model: `claude-sonnet-5-5` through the Anthropic SDK, using a plain tool-use loop capped at 10 turns.
- Harness: about 600 lines of TypeScript, no agent framework.
- Each run copies Timber into a fresh sandbox, seeds one fault, and lets the agent work.

The question behind it: **how much of the checker's output should the agent see?** The raw output is big. A summary is cheap. I tested three versions of the `build_model` result:

| Mode | What `build_model` returns |
|---|---|
| v1 raw | Full checker output plus the whole `lint-report.json` (around 30 kB) |
| v2 compact | Only the failing checks, one line each |
| v3 compact + anchors | Failing checks with explicit labels (target vs. current), plus the passing datum chain |

*Prior work: the Timber model, its parameters and checker were built before this challenge. The agent, the three feedback modes, the Sentry instrumentation and every experiment here are new.*

## Demo

<!-- TODO before publishing: 60–90 s screen recording. Planned shots: terminal run of `npm run run:v3 -- --seed roof.height=0.9`, then the run's trace opening in Sentry, then the Agents dashboard. -->

## Code

**[github.com/duongnq2798/timber-repair-agent](https://github.com/duongnq2798/timber-repair-agent)**: `npm install && npm run setup && npm run demo:offline` runs the whole pipeline offline in about a minute, with no API key.

## How I Traced My Agent with Sentry

`@sentry/node` 11.28, initialised before anything else:

```ts
Sentry.init({
  dsn: process.env.SENTRY_DSN,
  tracesSampleRate: 1.0,
  dataCollection: { genAI: { inputs: true, outputs: true } },
  integrations: [Sentry.anthropicAIIntegration()],
});
```

The Anthropic client is wrapped with `Sentry.instrumentAnthropicAiClient`, so every model call becomes a `gen_ai.chat` span with token usage and cost. I add two kinds of spans by hand:

```ts
Sentry.setConversationId(runId);
await Sentry.startSpan({
  name: `invoke_agent timber-repair ${runId}`,
  op: "gen_ai.invoke_agent",
  attributes: { "gen_ai.agent.name": "timber-repair", "timber.mode": mode },
}, async (span) => {
  // ... loop: model call, then for each tool_use block:
  await Sentry.startSpan({
    name: `execute_tool ${use.name}`,
    op: "gen_ai.execute_tool",
    attributes: { "gen_ai.tool.name": use.name, "gen_ai.tool.input": JSON.stringify(use.input) },
  }, async (toolSpan) => {
    const r = await executeTool(use);
    toolSpan.setAttribute("timber.check.passed", r.passed === true);
    toolSpan.setAttribute("gen_ai.tool.call.result", r.text.slice(0, 4000));
  });
});
```

One trace is one repair attempt. The waterfall shows each turn as a `chat` span followed by its tool calls. `gen_ai.tool.input` on each `set_parameter` span records exactly which value the agent changed, and that attribute turned out to matter most.

## What the Traces Showed

### Act 1: raw output is expensive

Fault A sets `pillar.height` to 3 m instead of 4 m. The build succeeds, and four datums come out exactly 1 m low.

| Mode | Runs | Passed | Avg turns | Avg tool calls | Avg input tokens |
|---|---|---|---|---|---|
| v1 raw | 3 | 3/3 | 3.7 | 5.0 | 36,267 |
| v2 compact | 4 | 4/4 | 5.3 | 9.3 | 13,271 |

Compact feedback cut input tokens by 63%. I expected raw output to cause more loops as well. It didn't: v1 used half as many tool calls. So far, compression looked like a pure win.

### Act 2: compact output breaks the agent

Fault B sets `roof.height` to 0.9 m instead of 1.5 m. This time the build **crashes**:

```
box(): box requires finite dimensions > 1e-9 (sx=0.08, sy=0.08, sz=-0.0559)
```

The message names no parameter. The fault also has a cliff:

| roof.height | Build result |
|---|---|
| 0.9, 1.0 | crash in `box()` (negative height) |
| 1.1 | crash in the roof frame boolean |
| 1.15, 1.2 | builds; ridge is 0.35 or 0.3 m below its 7.9 m target |
| 1.5 | passes |

Five runs per mode:

| Mode | Passed | Avg turns | Avg tool calls | Avg input tokens |
|---|---|---|---|---|
| v1 raw | **5/5** | 7.8 | 17.6 | 44,569 |
| v2 compact | **1/5** | 9.6 | 24.6 | 33,468 |

v2, the mode that won Act 1, failed 4 times out of 5. Those runs burned all 10 turns, cost about as much as raw output, and ended with a broken model. Some even left unrelated parameters changed.

### Act 3: the span where it went wrong

The pass rate said *that* v2 failed. The trace showed *where*. I filtered Explore to `span.op:gen_ai.execute_tool`, the `set_parameter` description and one failed run's trace id, then sorted by time. The `gen_ai.tool.input` column shows every change the agent made, in order:

![set_parameter spans of a failed v2 run](./img/v2-revert-annotated.png)

The agent **did** find the right parameter. It set `roof.height` to 1.2, and the build stopped crashing. In the waterfall it is the only long `build_model` span (36 s), because it is the only build that reached the full checks:

![Waterfall of the failed v2 run](./img/v2-waterfall-annotated.png)

On the very next turn, the agent set `roof.height` **back to 0.9** and never touched it again.

Was that one unlucky run? Same query, without the trace filter: every `set_parameter` span that touched `roof.height`, grouped by trace. Nearly every run reaches 1.2 at some point. From there:

| Mode | Reached 1.2 | Then went to 1.5 (correct) | Then went back to 0.9 |
|---|---|---|---|
| v1 raw | 5 | 5 | 0 |
| v2 compact | 5 | 1 | **4** |
| v3 (below) | 3 | 3 | 0 |

The situation is the same, but the decision is opposite. So what did v2 say at that moment? After I turned on input/output recording, Sentry's **Conversations** view showed it directly. No replay needed:

![Conversations view of a failed v2 run](./img/v2-conversation-annotated.png)

The whole tool result is 56 bytes:

```
CHECK FAILED:
- datum ridgeZ: declared 7.9, expected 7.6
```

In Timber's report, `declared` is the fixed target and `expected` is what the current parameters produce. My summarizer copied those field names as they were. To a model, "expected 7.6" reads like the goal, so it concluded it had overshot and reverted. The summary also dropped the passing datums. The agent couldn't see that the eave at 6.4 m was fine, which means ridge minus eave is the roof height. The raw v1 report keeps that whole chain, which is why v1 survived.

The bug was in my compression, not in the model and not in Timber. Aggregate metrics (pass rate and token count) would never have pointed at a field name. One span attribute did.

### Act 4: the fix

v3 keeps the summary short but fixes the labels and puts the anchors back:

```
CHECK FAILED:
- datum ridgeZ: target 7.9 m (fixed spec, do not chase the other number); current parameters give 7.6 m (off by -0.3 m)
Datum chain, bottom to top (ok = matches target): waterZ 0 ok, bankTopZ 1 ok, pillarTopZ 4 ok, floorTopZ 4.2 ok, eaveZ 6.4 ok, ridgeZ 7.6 (target 7.9) FAIL
```

On fault A, v3 is the best mode on every metric: 2/2 passed, 3 turns, 4 tool calls and about **5,700 input tokens**. That is 84% fewer than raw and 57% fewer than v2. Both runs went straight to `pillar.height`: build, list, set, build.

On fault B, v3 passes **4/5** (against 1/5 for v2) with 33% fewer input tokens than raw (29,857 on average). It never reverted from 1.2. Raw output is still the most robust (5/5), so the honest trade-off is one failure in five against a third of the token bill. The one v3 failure has a *different* cause, and the trace shows it. In a failed v3 run the `set_parameter` spans read `roof.height = 1` → `1.1` → `0.9`. Both 1.0 and 1.1 still crash, each with a different message, so the agent never got past the cliff to where the clearer labels apply. Better datum labels can't fix this. The crash message itself has to say which parameter produced the negative size. That is a change to Timber, and it is next on my list.

### Performance and cost

From Sentry's **AI Agents** dashboard across all runs:

![AI Agents dashboard](./img/agents-dashboard.jpg)

27 agent runs, 374 tool calls (191 `set_parameter`, 143 `build_model`) and an estimated **$1.48** in total. Each conversation row shows its own cost; a failed v2 run on fault B cost $0.106.

A single run takes 70–130 s of wall time. Most of it is `build_model` (4–36 s per call); the model calls take 1–4 s each.

## Traces and Screenshots

- Explore, `set_parameter` spans of a failed v2 run, with `gen_ai.tool.input` as a column (above)
- Trace waterfall of the same run (above)
- Conversations view with the tool output that caused the revert (above)
- AI Agents dashboard (above)

## Bonus

- **Broken tool calls.** None of the tool calls *errored*. Every `set_parameter` returned OK. The failure was a correct call with a wrong value, which shows up only in `gen_ai.tool.input` over time. I'd now call that the most useful attribute in the whole setup.
- **Wasted tokens.** Raw output costs 2.5× the input tokens on an easy fault. But the cheapest-looking mode (v2) wasted the most on the hard fault: about 36k tokens per run for a model that was still broken at the end.
- **Conversations.** I set `gen_ai.conversation.id` to the run id with `Sentry.setConversationId`, and turned on `dataCollection.genAI`. Each repair attempt then became a conversation with an auto-generated title, cost, LLM call count and every tool input and output. The screenshot of the 56-byte tool result above is from this view. It replaced the build replay I had to do for the first autopsy.

## Limits

- 2 to 5 runs per cell, one model, one building, two faults. The pass rates are strong signals, not statistics.
- v3's wording was written after reading the failed trace. It was tested on both faults but not on an unseen third one.
