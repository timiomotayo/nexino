import type { ExhaustiveDataCollection, NodeOptions } from '@sentry/node'

// Sentry settings shared by the Hono server (src/instrument.ts) and the Trigger.dev tasks
// (src/trigger/init.ts). Each sends to its own Sentry project, chosen by its DSN.

// What the SDK may collect on its own. People's messages, phone numbers and files pass
// through request bodies, database parameters, local variables and model calls, so all of
// those stay off: Sentry gets errors, stack traces, timings and metadata only.
// `satisfies ExhaustiveDataCollection` fails the build if a Sentry update adds a category,
// so each new one is decided here rather than turned on by default.
const dataCollection = {
  userInfo: false,
  cookies: false,
  httpHeaders: false,
  httpBodies: [],
  urlQueryParams: false,
  graphQL: { document: false, variables: false },
  genAI: { inputs: false, outputs: false },
  mcp: { inputs: false, outputs: false },
  databaseQueryData: false,
  queues: false,
  stackFrameVariables: false,
  frameContextLines: 5,
} satisfies ExhaustiveDataCollection

export function sentryOptions({ dsn, environment }: { dsn: string | undefined; environment: string }) {
  return {
    dsn,
    environment,
    // Every trace while developing; a tenth in production, which keeps the free quota.
    tracesSampleRate: environment === 'production' ? 0.1 : 1.0,
    dataCollection,
  } satisfies NodeOptions
}
