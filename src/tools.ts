import { execFile } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import type { RunPaths } from "./sandbox.js";

export type Mode = "v1" | "v2" | "v3";

/**
 * Tool results the model sees.
 *   v1 ("raw"):    full command output and the whole lint-report.json.
 *   v2 ("compact"): only the failing checks, one line each.
 *   v3 ("compact + anchors"): failing checks with unambiguous labels
 *                  (target from the fixed spec vs. value the parameters give),
 *                  plus the passing datum chain so the model can see where
 *                  the error starts.
 */

export const TOOL_DEFS = [
  {
    name: "build_model",
    description:
      "Regenerate the 13 pagoda parts from data/chua-mot-cot.json, then run the watertight and contact checks. Returns whether the model passes and what fails.",
    input_schema: { type: "object" as const, properties: {}, required: [] as string[] },
  },
  {
    name: "list_parameters",
    description: "List all parameter names with their current values and units.",
    input_schema: { type: "object" as const, properties: {}, required: [] as string[] },
  },
  {
    name: "get_parameter",
    description: "Get one parameter's value, unit and status.",
    input_schema: {
      type: "object" as const,
      properties: { name: { type: "string" } },
      required: ["name"],
    },
  },
  {
    name: "set_parameter",
    description:
      "Set one parameter's numeric value in data/chua-mot-cot.json. Only parameters may change; checks and the hypergraph are fixed.",
    input_schema: {
      type: "object" as const,
      properties: {
        name: { type: "string" },
        value: { type: "number" },
      },
      required: ["name", "value"],
    },
  },
];

function run(cmd: string, args: string[], cwd: string): Promise<{ code: number; out: string }> {
  return new Promise((resolve) => {
    execFile(cmd, args, { cwd, maxBuffer: 64 * 1024 * 1024 }, (err, stdout, stderr) => {
      const code = err && typeof (err as { code?: number }).code === "number"
        ? ((err as { code: number }).code)
        : err ? 1 : 0;
      resolve({ code, out: `${stdout}${stderr}` });
    });
  });
}

type LintReport = {
  ok: boolean;
  datums: Array<{ name: string; declared: number; expected: number; ok: boolean }>;
  contactGraph: {
    required: Array<{ a: string; b: string; ok: boolean }>;
    forbidden: Array<{ a: string; b: string; ok: boolean }>;
  };
  strict: { parts: Record<string, { watertight: boolean }> };
  dimensions: Array<{ name: string; expected: number; actual: number; ok: boolean }>;
};

function firstError(out: string): string {
  const line = out.split("\n").find((l) => /Error|error|failed/.test(l));
  return (line ?? out.trim().split("\n").slice(-1)[0] ?? "").trim().slice(0, 300);
}

export interface BuildResult {
  text: string;
  passed: boolean;
}

export async function buildModel(paths: RunPaths, mode: Mode): Promise<BuildResult> {
  const b = await run(process.execPath, ["--import", "tsx", "src/build.ts"], paths.modelBuilder);
  if (b.code !== 0) {
    return {
      passed: false,
      text: mode === "v1"
        ? `BUILD FAILED (exit ${b.code})\n${b.out}`
        : `BUILD FAILED: ${firstError(b.out)}`,
    };
  }

  const c = await run(process.execPath, ["--import", "tsx", "src/check.ts"], paths.modelBuilder);
  const reportText = await readFile(paths.lintReport, "utf8").catch(() => "");
  if (!reportText) {
    return { passed: false, text: `CHECK FAILED: no lint report written\n${c.out}` };
  }

  const report = JSON.parse(reportText) as LintReport;
  if (mode === "v1") {
    return {
      passed: report.ok === true,
      text: `${c.out}\n--- lint-report.json ---\n${reportText}`,
    };
  }

  if (report.ok) return { passed: true, text: "CHECK PASSED" };
  return {
    passed: false,
    text: mode === "v3" ? summarizeWithAnchors(report) : summarizeFailures(report),
  };
}

function summarizeFailures(report: LintReport): string {
  const lines: string[] = ["CHECK FAILED:"];
  for (const d of report.datums.filter((d) => !d.ok)) {
    lines.push(`- datum ${d.name}: declared ${d.declared}, expected ${d.expected}`);
  }
  for (const e of report.contactGraph.required.filter((e) => !e.ok)) {
    lines.push(`- required contact ${e.a} <-> ${e.b} not met`);
  }
  for (const e of report.contactGraph.forbidden.filter((e) => !e.ok)) {
    lines.push(`- forbidden contact ${e.a} <-> ${e.b} present`);
  }
  for (const [name, p] of Object.entries(report.strict.parts)) {
    if (!p.watertight) lines.push(`- part ${name} not watertight`);
  }
  for (const d of report.dimensions.filter((d) => !d.ok)) {
    lines.push(`- dimension ${d.name}: expected ${d.expected}, actual ${d.actual}`);
  }
  return lines.join("\n");
}

const round = (n: number) => Math.round(n * 1000) / 1000;

function summarizeWithAnchors(report: LintReport): string {
  const lines: string[] = ["CHECK FAILED:"];
  for (const d of report.datums.filter((d) => !d.ok)) {
    lines.push(
      `- datum ${d.name}: target ${d.declared} m (fixed spec, do not chase the other number); ` +
        `current parameters give ${d.expected} m (off by ${round(d.expected - d.declared)} m)`,
    );
  }
  const passing = report.datums.filter((d) => d.ok);
  if (passing.length) {
    lines.push(
      `Datum chain, bottom to top (ok = matches target): ` +
        report.datums.map((d) => `${d.name} ${d.ok ? d.declared : `${d.expected} (target ${d.declared})`}${d.ok ? " ok" : " FAIL"}`).join(", "),
    );
  }
  const rest = summarizeFailures({ ...report, datums: [] }).split("\n").slice(1);
  return [...lines, ...rest].join("\n");
}

type ParamEntry = { value: number; unit: string; status: string };

async function readParams(paths: RunPaths): Promise<Record<string, ParamEntry>> {
  const data = JSON.parse(await readFile(paths.dataFile, "utf8"));
  return data.params as Record<string, ParamEntry>;
}

export async function listParameters(paths: RunPaths): Promise<string> {
  const params = await readParams(paths);
  return Object.entries(params)
    .map(([k, v]) => `${k} = ${v.value} ${v.unit} (${v.status})`)
    .join("\n");
}

export async function getParameter(paths: RunPaths, name: string): Promise<string> {
  const params = await readParams(paths);
  const p = params[name];
  if (!p) return `ERROR: unknown parameter ${name}`;
  return JSON.stringify({ name, value: p.value, unit: p.unit, status: p.status });
}

export async function setParameter(paths: RunPaths, name: string, value: number): Promise<string> {
  const data = JSON.parse(await readFile(paths.dataFile, "utf8"));
  if (!data.params[name]) return `ERROR: unknown parameter ${name}`;
  if (!Number.isFinite(value)) return "ERROR: value must be a finite number";
  const before = data.params[name].value;
  data.params[name].value = value;
  await writeFile(paths.dataFile, JSON.stringify(data, null, 2) + "\n");
  return `OK: ${name} ${before} -> ${value}`;
}
