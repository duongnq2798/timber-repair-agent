import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));

/** Repo root of this Sentry entry. */
export const REPO_ROOT = path.resolve(here, "..");

/**
 * Pinned Timber checkout (never written to by this project).
 * Override with TIMBER_PINNED=/abs/path.
 */
export const TIMBER_PINNED =
  process.env.TIMBER_PINNED ??
  path.resolve(REPO_ROOT, "../timber-pinned-dff0784");

/** Where per-run sandboxes and metrics are written (gitignored). */
export const RUNS_DIR = path.join(REPO_ROOT, "runs");

/** node_modules installed once with `npm ci` in the baseline sandbox. */
export const DEPS_SOURCE = path.join(RUNS_DIR, "baseline", "model-builder", "node_modules");

export const MODEL =process.env.ANTHROPIC_MODEL ?? "claude-sonnet-5-5";

/** Hard limits so a bad run cannot loop forever. */
export const MAX_TURNS = 10;
