import Anthropic from "@anthropic-ai/sdk";
import { MAX_TURNS, MODEL } from "./config.js";
import { Sentry } from "./instrument.js";
import type { RunPaths } from "./sandbox.js";
import {
  TOOL_DEFS,
  buildModel,
  getParameter,
  listParameters,
  setParameter,
  type Mode,
} from "./tools.js";

/** Minimal shape of a model call we depend on (real or scripted). */
export interface ModelClient {
  create(params: Record<string, unknown>): Promise<ModelResponse>;
}

export interface ModelResponse {
  content: Array<
    | { type: "text"; text: string }
    | { type: "tool_use"; id: string; name: string; input: Record<string, unknown> }
  >;
  stop_reason: string | null;
  usage: { input_tokens: number; output_tokens: number };
}

export interface RunResult {
  passed: boolean;
  turns: number;
  toolCalls: number;
  inputTokens: number;
  outputTokens: number;
  finalText: string;
}

const SYSTEM = `You repair a parametric 3D model of a pagoda (Chùa Một Cột).
Goal: make build_model report CHECK PASSED.
Rules:
- Only change parameter values with set_parameter. Do not try to edit checks, the hypergraph or the code.
- Use build_model to test your change. Use the reported failures to find which parameter is wrong.
- Keep changes minimal. When build_model passes, reply with one short sentence naming the parameter you changed and why.`;

function summarizeInput(name: string, input: Record<string, unknown>): string {
  return name === "set_parameter" || name === "get_parameter"
    ? JSON.stringify(input)
    : "{}";
}

async function executeTool(
  paths: RunPaths,
  mode: Mode,
  name: string,
  input: Record<string, unknown>,
): Promise<{ text: string; isError: boolean; passed?: boolean }> {
  switch (name) {
    case "build_model": {
      const r = await buildModel(paths, mode);
      return { text: r.text, isError: false, passed: r.passed };
    }
    case "list_parameters":
      return { text: await listParameters(paths), isError: false };
    case "get_parameter": {
      const text = await getParameter(paths, String(input.name));
      return { text, isError: text.startsWith("ERROR") };
    }
    case "set_parameter": {
      const text = await setParameter(paths, String(input.name), Number(input.value));
      return { text, isError: text.startsWith("ERROR") };
    }
    default:
      return { text: `ERROR: unknown tool ${name}`, isError: true };
  }
}

/** Real Claude client. Instrumented by Sentry (model calls, token usage). */
export function makeClaude(): ModelClient {
  const client = new Anthropic();
  Sentry.instrumentAnthropicAiClient(client as unknown as Parameters<typeof Sentry.instrumentAnthropicAiClient>[0]);
  return {
    create: (params) =>
      client.messages.create(
        params as unknown as Parameters<typeof client.messages.create>[0],
      ) as unknown as Promise<ModelResponse>,
  };
}

export async function runRepairAgent(
  runId: string,
  paths: RunPaths,
  mode: Mode,
  model: ModelClient,
): Promise<RunResult> {
  // Every gen_ai span in this run (model calls included) carries the run id.
  Sentry.setConversationId(runId);
  return Sentry.startSpan(
    {
      name: `invoke_agent timber-repair ${runId}`,
      op: "gen_ai.invoke_agent",
      attributes: {
        "gen_ai.operation.name": "invoke_agent",
        "gen_ai.agent.name": "timber-repair",
        "gen_ai.conversation.id": runId,
        "gen_ai.request.model": MODEL,
        "timber.mode": mode,
      },
    },
    async (span) => {
      const messages: Array<{ role: "user" | "assistant"; content: unknown }> = [
        {
          role: "user",
          content:
            "The model fails its checks. Find the parameter that causes it and repair it so build_model passes.",
        },
      ];

      let turns = 0;
      let toolCalls = 0;
      let inputTokens = 0;
      let outputTokens = 0;
      let passed = false;
      let finalText = "";

      while (turns < MAX_TURNS) {
        turns += 1;
        const res = await model.create({
          model: MODEL,
          max_tokens: 1024,
          system: SYSTEM,
          tools: TOOL_DEFS,
          messages,
        });
        inputTokens += res.usage.input_tokens;
        outputTokens += res.usage.output_tokens;
        messages.push({ role: "assistant", content: res.content });

        const uses = res.content.filter((b) => b.type === "tool_use");
        if (uses.length === 0 || res.stop_reason !== "tool_use") {
          finalText = res.content
            .filter((b) => b.type === "text")
            .map((b) => (b as { text: string }).text)
            .join("\n");
          break;
        }

        const results = [];
        for (const use of uses) {
          if (use.type !== "tool_use") continue;
          toolCalls += 1;
          const result = await Sentry.startSpan(
            {
              name: `execute_tool ${use.name}`,
              op: "gen_ai.execute_tool",
              attributes: {
                "gen_ai.operation.name": "execute_tool",
                "gen_ai.tool.name": use.name,
                "gen_ai.tool.input": summarizeInput(use.name, use.input),
              },
            },
            async (toolSpan) => {
              const r = await executeTool(paths, mode, use.name, use.input);
              toolSpan.setAttribute("gen_ai.tool.output.length", r.text.length);
              // What the model will read. Capped: v1 build output can be ~30 kB.
              toolSpan.setAttribute("gen_ai.tool.call.result", r.text.slice(0, 4000));
              toolSpan.setAttribute("timber.tool.error", r.isError);
              if (use.name === "build_model") {
                toolSpan.setAttribute("timber.check.passed", r.passed === true);
              }
              return r;
            },
          );
          if (use.name === "build_model" && result.passed === true) {
            passed = true;
          }
          results.push({
            type: "tool_result",
            tool_use_id: use.id,
            content: result.text,
            is_error: result.isError,
          });
        }
        messages.push({ role: "user", content: results });
        if (passed) {
          // Let the model write its one-sentence explanation on the next turn.
          continue;
        }
      }

      span.setAttribute("timber.turns", turns);
      span.setAttribute("timber.tool_calls", toolCalls);
      span.setAttribute("gen_ai.usage.input_tokens", inputTokens);
      span.setAttribute("gen_ai.usage.output_tokens", outputTokens);
      span.setAttribute("timber.passed", passed);

      return { passed, turns, toolCalls, inputTokens, outputTokens, finalText };
    },
  );
}
