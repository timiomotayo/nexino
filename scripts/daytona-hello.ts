// Checks the Daytona setup: creates a sandbox, runs Hello World in it, prints the
// output, then deletes the sandbox. Run with: npm run daytona:hello
import { Daytona } from '@daytona/sdk'

if (!process.env.DAYTONA_API_KEY) {
  console.error('DAYTONA_API_KEY is not set. Create one at https://app.daytona.io/dashboard/keys')
  process.exit(1)
}

// Reads DAYTONA_API_KEY from the environment.
const daytona = new Daytona()

console.log('Creating sandbox...')
const sandbox = await daytona.v0.create({ language: 'typescript' })
console.log(`Sandbox ${sandbox.id} created`)

try {
  const response = await sandbox.process.codeRun('console.log("Hello World from Daytona!")')
  if (response.exitCode !== 0) {
    throw new Error(`Hello World exited with code ${response.exitCode}: ${response.result}`)
  }
  console.log(`Output: ${response.result.trim()}`)
} finally {
  // Always clean up, even if the run failed.
  await daytona.v0.delete(sandbox)
  console.log(`Sandbox ${sandbox.id} deleted`)
}
