# Sentry Agent Tracing Challenge — Timber repair agent

An AI agent repairs a parametric 3D model (Timber · Mộc Bản, pinned at dff07848) until its checks pass, with Sentry Agent Tracing on every model call, tool call and the whole agent run.

- `PIN.md` — the pinned upstream Timber commit.
- `PRIOR-WORK.md` — what is prior work and what is new.

## Layout

- `src/sandbox.ts` — copies the pinned Timber into `runs/<id>/` and seeds a fault. The pinned checkout is never written.
- `src/tools.ts` — tools: `build_model`, `list_parameters`, `get_parameter`, `set_parameter`. Mode `v1` returns the raw output and full `lint-report.json`; mode `v2` returns only failing checks; mode `v3` returns failing checks with unambiguous labels (target vs. current value) plus the datum chain.
- `src/agent.ts` — Claude tool-use loop. Spans: `invoke_agent` (with `gen_ai.conversation.id`) and `gen_ai.execute_tool` per tool call. Model calls are instrumented by `anthropicAIIntegration`.
- `src/fake-model.ts` — scripted stand-in for offline plumbing tests.
- `src/run.ts` — CLI.

## Run

```powershell
npm install
npm run typecheck
# Offline plumbing test (no API key needed; still ~70 s per run because build takes ~33 s)
npx tsx src/run.ts --mode v2 --fake
# Real agent: copy .env.example to .env and fill ANTHROPIC_API_KEY and SENTRY_DSN
node --env-file=.env --import tsx src/run.ts --mode v3 --seed pillar.height=3
node --env-file=.env --import tsx src/run.ts --mode v3 --seed roof.height=0.9
```

The `runs/baseline/` folder holds a `node_modules` install of the pinned Timber model-builder, used as the dependency source for every sandbox. Create it once with `npm ci` in `runs/baseline/model-builder` after copying Timber there.

## Status

- Real Claude runs (claude-sonnet-5-5): 14 runs in the reported results, over two seeded faults and three feedback modes. Traces for every run are in Sentry.
- Results: [docs/results-seeded-pillar-height.md](docs/results-seeded-pillar-height.md) (fault A, v1 vs v2) and [docs/results-roof-height-and-v3.md](docs/results-roof-height-and-v3.md) (fault B, trace autopsy, v3).
- Offline loop: passes with the scripted model (`--fake`).
