import * as Sentry from '@sentry/node'
import { tasks } from '@trigger.dev/sdk'
import { clerkUserIdIn, runContext } from '../observability/run-context.js'
import { sentryOptions } from '../observability/sentry.js'

// Sentry for the Trigger.dev tasks. Trigger.dev loads this file before every task runs.
// It sends to its own project (SENTRY_TRIGGER_DSN), separate from the server's.
Sentry.init({
  ...sentryOptions({
    dsn: process.env.SENTRY_TRIGGER_DSN,
    environment: process.env.NODE_ENV === 'production' ? 'production' : 'development',
  }),
  // Trigger.dev already traces runs (HTTP calls, waits, its own AI spans), so Sentry's
  // automatic instrumentation stays off. Errors are sent from the hooks below, and the AI
  // integration adds the model and tool calls for Sentry's AI agent monitoring. It listens
  // on the AI SDK's own channel, not OpenTelemetry, so it doesn't touch Trigger.dev's traces.
  defaultIntegrations: false,
  integrations: [
    // Metadata only (model, tokens, timings, tool names, errors): no prompts, messages,
    // replies or tool inputs and outputs. dataCollection.genAI says the same; this keeps it
    // explicit where the integration is set up.
    Sentry.vercelAIIntegration({ recordInputs: false, recordOutputs: false }),
    // Puts the chat id (set per turn in agent.ts) on the AI spans, so each chat shows as one
    // conversation in Sentry. It's one of the defaults and has no export of its own, so it's
    // taken from the default list.
    ...Sentry.getDefaultIntegrations({}).filter((integration) => integration.name === 'ConversationId'),
  ],
})

// Runs that fail after their retries. The Clerk user id, when the run has one, counts the
// error toward that person in Sentry's Users column; nothing else from the payload is sent.
tasks.onFailure(async ({ ctx, error, payload }) => {
  const clerkUserId = clerkUserIdIn((payload as { chatId?: unknown } | undefined)?.chatId)
  Sentry.captureException(error, { ...runContext(ctx), ...(clerkUserId && { user: { id: clerkUserId } }) })
  await Sentry.flush(2000)
})

// A run can pause (waits, idle chat sessions) or end and have its machine reused or stopped,
// so send anything still queued first.
tasks.onWait(async () => {
  await Sentry.flush(2000)
})
tasks.onSuccess(async () => {
  await Sentry.flush(2000)
})
