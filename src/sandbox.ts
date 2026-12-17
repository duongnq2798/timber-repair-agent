import { cp, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { DEPS_SOURCE, RUNS_DIR, TIMBER_PINNED } from "./config.js";

export interface RunPaths {
  root: string;
  /** Timber model-builder directory inside the sandbox. */
  modelBuilder: string;
  /** Shared building data inside the sandbox (what the agent edits). */
  dataFile: string;
  lintReport: string;
}

const SKIP = new Set(["out", "work", ".git"]);

/**
 * Copy the pinned Timber model-builder and data into a fresh sandbox.
 * The pinned checkout is only read, never written.
 */
export async function createSandbox(runId: string): Promise<RunPaths> {
  const root = path.join(RUNS_DIR, runId);
  await mkdir(root, { recursive: true });

  await cp(path.join(TIMBER_PINNED, "data"), path.join(root, "data"), {
    recursive: true,
  });
  await cp(
    path.join(TIMBER_PINNED, "model-builder"),
    path.join(root, "model-builder"),
    {
      recursive: true,
      filter: (src) => {
        const rel = path.relative(path.join(TIMBER_PINNED, "model-builder"), src);
        return !rel.split(path.sep).some((part) => SKIP.has(part));
      },
    },
  );

  // The pinned checkout has no node_modules. Reuse the dependencies installed
  // once in the baseline sandbox (same lockfile, read-only here).
  const modelBuilder = path.join(root, "model-builder");
  await cp(DEPS_SOURCE, path.join(modelBuilder, "node_modules"), { recursive: true });

  return {
    root,
    modelBuilder,
    dataFile: path.join(root, "data", "chua-mot-cot.json"),
    lintReport: path.join(modelBuilder, "out", "chua-mot-cot", "lint-report.json"),
  };
}

/** Write a seeded fault into the sandbox data, e.g. pillar.height=3. */
export async function seedFault(
  paths: RunPaths,
  seeds: Array<{ name: string; value: number }>,
): Promise<void> {
  const data = JSON.parse(await readFile(paths.dataFile, "utf8"));
  for (const { name, value } of seeds) {
    if (!data.params[name]) throw new Error(`unknown parameter ${name}`);
    data.params[name].value = value;
  }
  await writeFile(paths.dataFile, JSON.stringify(data, null, 2) + "\n");
}
