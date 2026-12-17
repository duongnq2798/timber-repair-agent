// Must be imported first, before any SDK client is created.
import * as Sentry from "@sentry/node";

Sentry.init({
  dsn: process.env.SENTRY_DSN,
  environment: process.env.SENTRY_ENVIRONMENT ?? "hackathon",
  tracesSampleRate: 1.0,
  integrations: [Sentry.anthropicAIIntegration()],
});

export { Sentry };
