import type { ModelClient, ModelResponse } from "./agent.js";

/**
 * Scripted stand-in for Claude, used only to test the loop offline.
 * Step 1: build. Step 2: set the parameter the fault broke. Step 3: build again. Step 4: final text.
 */
export function makeFakeModel(fixName: string, fixValue: number): ModelClient {
  let step = 0;
  return {
    async create(): Promise<ModelResponse> {
      step += 1;
      const usage = { input_tokens: 1000 * step, output_tokens: 50 };
      if (step === 1) {
        return { content: [{ type: "tool_use", id: "t1", name: "build_model", input: {} }], stop_reason: "tool_use", usage };
      }
      if (step === 2) {
        return {
          content: [{ type: "tool_use", id: "t2", name: "set_parameter", input: { name: fixName, value: fixValue } }],
          stop_reason: "tool_use",
          usage,
        };
      }
      if (step === 3) {
        return { content: [{ type: "tool_use", id: "t3", name: "build_model", input: {} }], stop_reason: "tool_use", usage };
      }
      return {
        content: [{ type: "text", text: `Set ${fixName} back to ${fixValue}; the model now passes.` }],
        stop_reason: "end_turn",
        usage,
      };
    },
  };
}
