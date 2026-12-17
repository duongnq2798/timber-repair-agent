# Results: repairing a seeded fault (pillar.height=3)

Model: claude-sonnet-5-5. Fault: `pillar.height` set to 3 m (pinned value 4 m). Pass criterion: `build_model` reports CHECK PASSED. Each run starts from a fresh sandbox copy of the pinned Timber (dff07848).

| Mode | Run | Passed | Turns | Tool calls | Input tokens | Output tokens | Wall time |
|---|---|---|---|---|---|---|---|
| v2 (compact feedback) | 1 | yes | 5 | 9 | 11,611 | 1,087 | 87 s |
| v2 | 2 | yes | 6 | 10 | 16,733 | 1,336 | 89 s |
| v2 | 3 | yes | 6 | 11 | 15,883 | 1,553 | 120 s |
| v1 (raw output + full lint-report.json) | 1 | yes | 3 | 4 | 29,156 | 807 | 77 s |
| v1 | 2 | yes | 4 | 6 | 40,116 | 1,107 | 83 s |
| v1 | 3 | yes | 4 | 5 | 39,529 | 834 | 78 s |

Averages (n = 3 per mode):

| | v1 raw | v2 compact | difference |
|---|---|---|---|
| Input tokens | 36,267 | 14,742 | v2 uses about 59% fewer |
| Tool calls | 5.0 | 10.0 | v2 makes about twice as many |
| Turns | 3.7 | 5.7 | v2 takes more turns |
| Wall time | 79 s | 99 s | similar |

## What this shows

- Raw feedback (v1) costs about 2.5x the input tokens of compact feedback (v2). The token bloat from raw output is real and measurable.
- The original hypothesis that raw output causes more tool loops is **not** supported. v1 finished in fewer tool calls. The compact feedback in v2 gave less diagnostic detail, so the agent explored more parameters before settling on `pillar.height`.
- Both modes repaired the fault in every run.

## Limits

- n = 3 per mode, one seeded fault, one model. These are not statistically robust results.
- Token counts come from the API `usage` field. Cost in USD was not computed.
- Traces were confirmed in Sentry Explore (project `timber-repair-agent`): `invoke_agent`, model `chat` spans, `execute_tool` spans and `POST api.anthropic.com` spans are all present.
- The `gen_ai.conversation.id` attribute is set to the run id. Each run is a single conversation, so the multi-turn Conversations feature is not yet exercised.
