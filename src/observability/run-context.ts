// Small helpers for what the Trigger.dev tasks tell Sentry about a run. Kept apart from
// src/trigger/init.ts: Trigger.dev loads that file itself, and importing it from a task
// would run Sentry.init() a second time.

// Identifies the run without its payload: payloads carry people's messages and files.
export function runContext(ctx: { task: { id: string }; run: { id: string } }) {
  return { tags: { task: ctx.task.id, run_id: ctx.run.id } }
}

// Agent sessions are named after the Clerk user they belong to ("telegram-user_…",
// "linq-user_…"), so the Clerk user id can be read from the chat id.
export function clerkUserIdIn(chatId: unknown) {
  return typeof chatId === 'string' ? chatId.match(/user_[A-Za-z0-9]+/)?.[0] : undefined
}

// The channel a chat id belongs to ("telegram", "linq"), for log attributes.
export function platformIn(chatId: string) {
  return chatId.split('-')[0]
}
