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
})
