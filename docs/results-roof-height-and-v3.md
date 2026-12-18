# Results: a second fault, a trace autopsy, and feedback mode v3

Model: claude-sonnet-5-5. Turn cap: 10. Each run starts from a fresh sandbox copy of the pinned Timber (dff07848). Run date: 2026-12-18.

The first experiment ([results-seeded-pillar-height.md](results-seeded-pillar-height.md)) used one fault, `pillar.height=3`. Compact feedback (v2) cut input tokens by about 59% and repaired the fault in every run. This document adds a second fault of a different kind.

## The two faults

| Fault | Seed | Correct value | What the check reports |
|---|---|---|---|
| A: datum shift | `pillar.height=3` | 4 | Build succeeds. Four datums (pillarTopZ, floorTopZ, eaveZ, ridgeZ) are 1 m low. |
| B: build crash | `roof.height=0.9` | 1.5 | Build crashes: `box(): box requires finite dimensions > 1e-9 (… sz=-0.0559)`. The message names no parameter. |

Fault B has a cliff. Measured with the same build:

| roof.height | Build result |
|---|---|
| 0.9, 1.0 | crash in `box()` (negative height) |
| 1.1 | crash in the `roofFrame` boolean (`SCULTA_BOOLEAN_APPROXIMATE`) |
| 1.15, 1.2 | builds; `ridgeZ` is 0.35 m or 0.3 m below its 7.9 m target |
| 1.5 | CHECK PASSED |

## Results on fault B (`roof.height=0.9`)

| Mode | Run | Passed | Turns | Tool calls | Input tokens | Output tokens | Wall time |
|---|---|---|---|---|---|---|---|
| v1 raw | 1 | yes (on turn 10 of 10) | 10 | 27 | 42,680 | 2,734 | 131 s |
| v1 raw | 2 | yes | 8 | 17 | 48,602 | 2,166 | 113 s |
| v2 compact | 1 | **no** (turn cap) | 10 | 26 | 35,461 | 3,759 | 128 s |
| v2 compact | 2 | **no** (turn cap) | 10 | 27 | 37,172 | 3,045 | 109 s |
| v3 compact + anchors | 1 | **no** (turn cap) | 10 | 25 | 36,102 | 2,766 | 102 s |
| v3 compact + anchors | 2 | yes | 7 | 15 | 19,850 | 1,683 | 106 s |

The failed runs also left unrelated parameters changed in the data file: `roof.ridgeLength` and `pavilion.columnInset` (v2), and `roof.eaveSide` (v3). A failed repair can leave the model worse than it found it.

## Autopsy of the failed v2 run (from the Sentry trace)

Every `execute_tool` span records `gen_ai.tool.input`. Filtering Explore to `span.op:gen_ai.execute_tool` and the run's trace id gives the agent's actions in order. For run v2-2026-12-18T00-47-50-286Z (trace `afacc929…`), these were the key steps:

1. `set_parameter roof.height = 1.2`, then `build_model`. The build now succeeds. The agent has crossed the cliff.
2. The v2 feedback reads `datum ridgeZ: declared 7.9, expected 7.6`.
3. Next turn: `set_parameter roof.height = 0.9`. **The agent reverts the correct parameter** and never returns to it. It spends the remaining turns on `roof.eaveSide`, `roof.ridgeLength`, `roof.tileModuleWidth`, `pavilion.floorToEave` and `pavilion.columnInset`.

Cause: the v2 summary was ambiguous, and the fault was in my own summarizer, not in Timber. In Timber's lint report, `declared` is the fixed target from the spec and `expected` is the value the current parameters produce. "Expected 7.6" reads like the goal. The v2 summary also removed the passing datums, so the agent could not see that `eaveZ` (6.4) was fine and that ridge minus eave equals the roof height. The v1 report keeps the whole datum list, which gives the agent that anchor.

## Feedback mode v3

v3 stays short but removes the ambiguity:

```
CHECK FAILED:
- datum ridgeZ: target 7.9 m (fixed spec, do not chase the other number); current parameters give 7.6 m (off by -0.3 m)
Datum chain, bottom to top (ok = matches target): waterZ 0 ok, bankTopZ 1 ok, pillarTopZ 4 ok, floorTopZ 4.2 ok, eaveZ 6.4 ok, ridgeZ 7.6 (target 7.9) FAIL
```

## Results on fault A (`pillar.height=3`), all modes

| Mode | n | Passed | Avg turns | Avg tool calls | Avg input tokens |
|---|---|---|---|---|---|
| v1 raw | 3 | 3/3 | 3.7 | 5.0 | 36,267 |
| v2 compact | 3 | 3/3 | 5.7 | 10.0 | 14,742 |
| v3 compact + anchors | 2 | 2/2 | 3.0 | 4.0 | 5,675 |

On fault A, v3 used about 84% fewer input tokens than v1 and about 62% fewer than v2. It also needed the fewest tool calls. Both v3 runs went straight to `pillar.height` (build, list, set, build).

## Autopsy of the failed v3 run on fault B

Trace `15d92bef…`, run v3-2026-12-18T00-58-03-589Z. The `set_parameter` spans show `roof.height = 1`, then `1.1`, then back to `0.9`. Both 1.0 and 1.1 still crash the build, with a different message each time (see the cliff table above). The agent never reached the range where the datum feedback applies, so v3's labels could not help. It concluded that `roof.height` was not the cause.

So fault B has two separate failure causes, and the traces show which one happened in each run:

- **Misread feedback** (v2): the agent crossed the cliff, then reverted the fix because of an ambiguous label. v3 fixes this.
- **Crash with no parameter in the message** (v3 run 1): the agent stopped probing one step before the cliff. The fix belongs in the build error: report which parameter produced the negative dimension. That would need a change to Timber, so it is out of scope for this entry.

## Conclusions

1. Raw feedback (v1) was robust on both faults but cost the most input tokens (36k to 49k per run).
2. Compressing the feedback naively (v2) cut tokens, but it caused an agent loop that hit the turn cap on the crash fault in 2 of 2 runs. In those runs the compact feedback cost about as many tokens as raw feedback, and the model was still broken at the end.
3. The trace in Sentry showed the exact span where the agent reverted the correct fix. That pointed to a labelling bug in the summarizer, which aggregate metrics (pass rate and tokens) would not have revealed.
4. v3 fixed the labelling bug. It is the cheapest mode on the datum fault and passed 1 of 2 runs on the crash fault. The remaining failure has a different cause, and the trace shows which one.

## Limits

- n is 2 or 3 per cell. Pass rates on fault B (0/2, 1/2, 2/2) are anecdotes, not statistics.
- One model, one building, two faults. The v1 pass on fault B run 1 came on the last allowed turn.
- The tool output text is not recorded as a span attribute. The autopsy reconstructs it by replaying the build with the same parameter values, which is deterministic.
- v3's wording ("do not chase the other number") was written after reading the failed trace. It was tested on both faults but not on an unseen third fault.

## Update: n = 5 per mode on fault B (2026-12-18)

Three more runs per mode were added. Runs after 01:40 UTC also record `gen_ai.tool.call.result` and model inputs and outputs, which fills the Sentry Conversations view. The agent's behaviour is unchanged: the tool text it receives is identical.

| Mode | Runs | Passed | Avg turns | Avg tool calls | Avg input tokens | Avg output tokens | Avg wall time |
|---|---|---|---|---|---|---|---|
| v1 raw | 5 | 5/5 | 7.8 | 17.6 | 44,569 | 2,117 | 119 s |
| v2 compact | 5 | 1/5 | 9.6 | 24.6 | 33,468 | 3,070 | 115 s |
| v3 anchors | 5 | 4/5 | 9.0 | 20.6 | 29,857 | 2,263 | 108 s |

Two of the four v3 passes, and one v1 pass, came on turn 10, the last turn allowed.

### Same situation, different decision

Query: `span.description:"execute_tool set_parameter" gen_ai.tool.input:*roof.height*`, with the `trace` and `gen_ai.tool.input` columns, sorted by timestamp. The `roof.height` values each run set, in order:

| Mode | Run (trace) | roof.height values set | Result |
|---|---|---|---|
| v1 | fc42d441 | 1.2 → 1.5 | pass |
| v1 | 32fdf3f2 | 1.2 → 1.5 | pass |
| v1 | 4f59702b | 1.2 → 1.5 | pass |
| v1 | 1c6ac775 | 1.2 → 1.5 | pass |
| v1 | a2edfa56 | 1.2 → 1.5 | pass |
| v2 | a1f0a35e | 1.2 → **0.9** | fail |
| v2 | afacc929 | 1.2 → **0.9** | fail |
| v2 | a6288f63 | 1.2 → **0.9** | fail |
| v2 | 04df8b04 | 1.2 → **0.9** | fail |
| v2 | cd3a6e8e | 1.2 → 1.5 | pass |
| v3 | 15d92bef | 1.0 → 1.1 → 0.9 | fail (never got past the crash) |
| v3 | a8224bba | 1.2 → 1.5 | pass |
| v3 | 45cf6bb2 | 1.2 → 1.5 | pass |
| v3 | fb831335 | 1.2 → 1.5 | pass |
| v3 | 311c418f | 1.5 | pass |

At `roof.height = 1.2` the build succeeds and the ridge is 0.3 m short. From that point, v2 reverted in 4 of 5 runs. v1 (5 of 5) and v3 (3 of 3) always went on to the correct value. The only difference between them is the text of the `build_model` result.

The Conversations view now shows that text directly. In run v2-2026-12-18T01-55-45-148Z, the `build_model` span right after `roof.height = 1.2` has a 56-byte output, `CHECK FAILED: - datum ridgeZ: declared 7.9, expected 7.6`. The next span is `set_parameter roof.height 0.9`. See `img/v2-conversation-annotated.png`.

### Cost

Sentry's AI Agents dashboard (24 h, all 27 runs in this project, including setup runs) shows an estimated cost of $1.48 and 374 tool calls. For runs with recorded inputs, per-run costs in the Conversations list go up to about $0.11 (a failed v2 run on fault B: $0.106).

### Revised conclusion

On fault B, raw feedback is the most robust (5/5) but the most expensive. v3 gets 4/5 with 33% fewer input tokens. Naive compression (v2) is the worst on both counts: 1/5 passed, and it used more tokens than v3, because failed runs burn through all 10 turns.
