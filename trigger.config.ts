import { sentryEsbuildPlugin } from '@sentry/esbuild-plugin'
import { esbuildPlugin } from '@trigger.dev/build/extensions'
import { defineConfig } from '@trigger.dev/sdk'

export default defineConfig({
  project: 'proj_oeouvrcxzmyqsgccedyu',
  dirs: ['./src/trigger'],
  retries: {
    enabledInDev: false,
    default: {
      maxAttempts: 3,
      minTimeoutInMs: 1000,
      maxTimeoutInMs: 10000,
      factor: 2,
      randomize: true,
    },
  },
  // Max duration of a task run, in seconds
  maxDuration: 3600,
  build: {
    extensions: [
      // Uploads the tasks' source maps to the nexino-trigger Sentry project on deploy, so
      // stack traces show the TypeScript source. Without SENTRY_AUTH_TOKEN it skips the upload.
      esbuildPlugin(
        sentryEsbuildPlugin({
          org: 'timi-omotayo',
          project: 'nexino-trigger',
          authToken: process.env.SENTRY_AUTH_TOKEN,
        }),
        { placement: 'last', target: 'deploy' },
      ),
    ],
  },
})
