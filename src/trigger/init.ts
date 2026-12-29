import * as Sentry from '@sentry/node'
import { tasks } from '@trigger.dev/sdk'
import { sentryOptions } from '../observability/sentry.js'

// Sentry for the Trigger.dev tasks. Trigger.dev loads this file before every task runs.
// It sends to its own project (SENTRY_TRIGGER_DSN), separate from the server's.
Sentry.init({
  ...sentryOptions({
    dsn: process.env.SENTRY_TRIGGER_DSN,
    environment: process.env.NODE_ENV === 'production' ? 'production' : 'development',
  }),
  // Trigger.dev runs its own OpenTelemetry for run traces; Sentry's default integrations
  // would set up a second one alongside it, so they stay off and errors are sent below.
  defaultIntegrations: false,
})

// Identifies the run without its payload: payloads carry people's messages and files.
export function runContext(ctx: { task: { id: string }; run: { id: string } }) {
  return { tags: { task: ctx.task.id, run_id: ctx.run.id } }
}

// Agent sessions are named after the Clerk user they belong to ("telegram-user_…",
// "linq-user_…"), so the Clerk user id can be read from the chat id.
export function clerkUserIdIn(chatId: unknown) {
  return typeof chatId === 'string' ? chatId.match(/user_[A-Za-z0-9]+/)?.[0] : undefined
}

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
