// Uploads source maps to Sentry, so stack traces show the TypeScript source.
//   node scripts/sentry-sourcemaps.mjs                       server: dist/ to nexino-server,
//                                                            after `tsc` in `npm run build`
//   node scripts/sentry-sourcemaps.mjs <dir> nexino-trigger  Trigger.dev tasks, from the build
//                                                            extension in trigger.config.ts
// Without SENTRY_AUTH_TOKEN (a normal local build) it does nothing, and a failed upload only
// warns: neither should stop a deploy.
import { spawnSync } from 'node:child_process'

const [dir = 'dist', project = 'nexino-server'] = process.argv.slice(2)

if (!process.env.SENTRY_AUTH_TOKEN) {
  console.log(`Sentry source maps (${project}): SENTRY_AUTH_TOKEN is not set, skipping the upload.`)
  process.exit(0)
}

function sentry(...args) {
  const result = spawnSync('npx', ['--no-install', 'sentry', ...args.map((a) => JSON.stringify(a))], {
    stdio: 'inherit',
    shell: true,
  })
  return result.status === 0
}

// Debug IDs tie each built file to its source map, with no release names to keep in step.
const release = process.env.RAILWAY_GIT_COMMIT_SHA
const ok =
  sentry('sourcemap', 'inject', dir) &&
  sentry('sourcemap', 'upload', `timi-omotayo/${project}`, dir, ...(release ? ['--release', release] : []))

if (!ok) console.warn(`Sentry source maps (${project}): the upload failed. The deploy goes on without them.`)
