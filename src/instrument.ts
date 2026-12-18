// Must be imported first, before any SDK client is created.
import * as Sentry from "@sentry/node";

Sentry.init({
  dsn: process.env.SENTRY_DSN,
  environment: process.env.SENTRY_ENVIRONMENT ?? "hackathon",
  tracesSampleRate: 1.0,
  // Record prompts, responses and tool results on gen_ai spans so the
  // Agents > Conversations view can show what the model saw.
  dataCollection: { genAI: { inputs: true, outputs: true } },
  integrations: [Sentry.anthropicAIIntegration()],
});

export { Sentry };
