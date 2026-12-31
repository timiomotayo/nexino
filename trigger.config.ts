import { spawnSync } from 'node:child_process'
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
      // Uploads the tasks' source maps to the nexino-trigger Sentry project on deploy, so stack
      // traces show the TypeScript source. Trigger.dev writes the built files itself after
      // esbuild finishes, so this runs once they're on disk (Sentry's esbuild plugin runs too
      // early and finds none). Without SENTRY_AUTH_TOKEN it skips the upload.
      {
        name: 'sentry-sourcemaps',
        onBuildComplete: async (context, manifest) => {
          if (context.target !== 'deploy') return
          spawnSync('node', ['scripts/sentry-sourcemaps.mjs', manifest.outputPath, 'nexino-trigger'], {
            stdio: 'inherit',
          })
        },
      },
    ],
  },
})
