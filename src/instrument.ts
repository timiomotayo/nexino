import * as Sentry from '@sentry/node'
import { sentryOptions } from './observability/sentry.js'

// Sentry for the Hono server. Loaded with `node --import` (see the start and dev scripts)
// so it runs before Hono loads, which is what lets the SDK instrument it. Without
// SENTRY_DSN the SDK stays off.
Sentry.init({
  ...sentryOptions({
    dsn: process.env.SENTRY_DSN,
    environment: process.env.RAILWAY_ENVIRONMENT_NAME ?? 'development',
  }),
  // The deployed commit, so issues show which deploy they started in.
  release: process.env.RAILWAY_GIT_COMMIT_SHA,
})
