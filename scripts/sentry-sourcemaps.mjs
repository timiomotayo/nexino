// Uploads the server's source maps (dist/) to the nexino-server Sentry project, so stack
// traces show the TypeScript source. Runs after `tsc` in `npm run build`. Without
// SENTRY_AUTH_TOKEN (a normal local build) it does nothing, and a failed upload only warns:
// neither should stop a deploy.
import { spawnSync } from 'node:child_process'

const PROJECT = 'timi-omotayo/nexino-server'

if (!process.env.SENTRY_AUTH_TOKEN) {
  console.log('Sentry source maps: SENTRY_AUTH_TOKEN is not set, skipping the upload.')
  process.exit(0)
}

function sentry(...args) {
  const result = spawnSync('npx', ['--no-install', 'sentry', ...args], { stdio: 'inherit', shell: true })
  return result.status === 0
}

// Debug IDs tie each built file to its source map, with no release names to keep in step.
const release = process.env.RAILWAY_GIT_COMMIT_SHA
const ok =
  sentry('sourcemap', 'inject', 'dist') &&
  sentry('sourcemap', 'upload', PROJECT, 'dist', ...(release ? ['--release', release] : []))

if (!ok) console.warn('Sentry source maps: the upload failed. The deploy goes on without them.')
