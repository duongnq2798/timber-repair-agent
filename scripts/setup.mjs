#!/usr/bin/env node
// One-time setup. Safe to run again: each step is skipped when already done.
//   1. Clone Timber and pin it to the commit this project was measured against.
//   2. Install Timber's model-builder dependencies once, in runs/baseline/.
//      Every run sandbox copies node_modules from there instead of reinstalling.
//   3. Create .env from .env.example if it does not exist.

import { execFileSync } from "node:child_process";
import { cpSync, existsSync, copyFileSync, mkdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const TIMBER_URL = "https://github.com/duongnq2798/timber.git";
const PINNED_COMMIT = "dff07848d1ff7dbce562a469760d01fd177a67e2";
const TIMBER = process.env.TIMBER_PINNED || path.resolve(ROOT, "../timber-pinned-dff0784");
const BASELINE = path.join(ROOT, "runs", "baseline", "model-builder");
const isWin = process.platform === "win32";

const step = (n, msg) => console.log(`\n[${n}/3] ${msg}`);
const run = (cmd, args, cwd) =>
  execFileSync(cmd, args, { cwd, stdio: "inherit", shell: isWin && cmd === "npm" });

const [major] = process.versions.node.split(".").map(Number);
if (major < 24) {
  console.error(`Node ${process.versions.node} found; Node 24 or newer is required.`);
  process.exit(1);
}

step(1, `Pinned Timber at ${TIMBER}`);
if (!existsSync(path.join(TIMBER, ".git"))) {
  run("git", ["clone", "--quiet", TIMBER_URL, TIMBER]);
  run("git", ["-c", "advice.detachedHead=false", "checkout", "--quiet", PINNED_COMMIT], TIMBER);
  console.log("  cloned and checked out", PINNED_COMMIT.slice(0, 8));
} else {
  const head = execFileSync("git", ["rev-parse", "HEAD"], { cwd: TIMBER }).toString().trim();
  if (head !== PINNED_COMMIT) {
    console.error(`  Timber is at ${head.slice(0, 8)}, expected ${PINNED_COMMIT.slice(0, 8)}.`);
    console.error(`  Run: git -C "${TIMBER}" checkout ${PINNED_COMMIT}`);
    process.exit(1);
  }
  console.log("  already present at", PINNED_COMMIT.slice(0, 8));
}

step(2, "Model-builder dependencies (runs/baseline)");
if (!existsSync(path.join(BASELINE, "node_modules"))) {
  mkdirSync(BASELINE, { recursive: true });
  cpSync(path.join(TIMBER, "model-builder"), BASELINE, {
    recursive: true,
    filter: (src) => !/[\\/](node_modules|out|work)([\\/]|$)/.test(path.relative(TIMBER, src)),
  });
  run("npm", ["ci", "--no-audit", "--no-fund"], BASELINE);
} else {
  console.log("  already installed");
}

step(3, ".env");
const envFile = path.join(ROOT, ".env");
if (!existsSync(envFile)) {
  copyFileSync(path.join(ROOT, ".env.example"), envFile);
  console.log("  created .env from .env.example; add ANTHROPIC_API_KEY and SENTRY_DSN");
} else {
  console.log("  already exists (left untouched)");
}

console.log("\nDone. Try the offline run first:  npm run demo:offline");
