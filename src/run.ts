import { writeFile } from "node:fs/promises";
import path from "node:path";
import { RUNS_DIR } from "./config.js";
import { Sentry } from "./instrument.js";
import { makeClaude, runRepairAgent } from "./agent.js";
import { makeFakeModel } from "./fake-model.js";
import { createSandbox, seedFault } from "./sandbox.js";
import type { Mode } from "./tools.js";

/**
 * Usage:
 *   tsx src/run.ts --mode v1|v2|v3 [--seed pillar.height=3] [--fake]
 *
 * --seed   breaks a parameter in the sandbox copy before the agent starts.
 * --fake   uses the scripted model (no API key or network needed).
 */

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

async function main(): Promise<void> {
  const mode = (arg("mode") ?? "v2") as Mode;
  if (!["v1", "v2", "v3"].includes(mode)) throw new Error("--mode must be v1, v2 or v3");

  const seedArg = arg("seed") ?? "pillar.height=3";
  const [seedName, seedRaw] = seedArg.split("=");
  const seedValue = Number(seedRaw);
  const fake = process.argv.includes("--fake");

  const runId = `${mode}-${new Date().toISOString().replace(/[:.]/g, "-")}`;
  const paths = await createSandbox(runId);
  await seedFault(paths, [{ name: seedName, value: seedValue }]);

  // Fix value is the pinned Timber value. Hardcoded for the seeded fault only.
  const model = fake ? makeFakeModel(seedName, 4) : makeClaude();

  const started = Date.now();
  const result = await runRepairAgent(runId, paths, mode, model);
  const elapsedMs = Date.now() - started;

  const metrics = { runId, mode, seed: seedArg, fake, elapsedMs, ...result };
  await writeFile(path.join(RUNS_DIR, runId, "metrics.json"), JSON.stringify(metrics, null, 2));
  console.log(JSON.stringify(metrics, null, 2));

  await Sentry.flush(5000);
}

main().catch(async (err) => {
  console.error(err);
  Sentry.captureException(err);
  await Sentry.flush(5000);
  process.exit(1);
});
