import { runs, tasks } from '@trigger.dev/sdk'
import { Hono } from 'hono'
import type { generateTextTask } from './trigger/generate-text.js'

// Temporary, public test route. Remove this file, its app.route() line in
// src/app.ts, and src/trigger/generate-text.ts when done testing.

// Keeps a public endpoint from accepting huge (expensive) prompts.
const MAX_PROMPT_LENGTH = 500

const testAi = new Hono()

// GET /test/ai?prompt=Tell me a joke
testAi.get('/ai', async (c) => {
  const prompt = (c.req.query('prompt') ?? 'Say hello in one short sentence.').trim()
  if (!prompt || prompt.length > MAX_PROMPT_LENGTH) {
    return c.json({ error: `prompt must be 1-${MAX_PROMPT_LENGTH} characters` }, 400)
  }

  if (!process.env.TRIGGER_SECRET_KEY) {
    console.error('TRIGGER_SECRET_KEY must be set')
    return c.json({ error: 'Server misconfigured' }, 500)
  }

  try {
    const handle = await tasks.trigger<typeof generateTextTask>('generate-text', { prompt })
    // Wait for the run to finish so the response carries the generated text.
    const run = await runs.poll(handle, { pollIntervalMs: 1000 })

    if (run.status !== 'COMPLETED' || !run.output) {
      return c.json({ runId: run.id, status: run.status, error: 'Run did not complete' }, 502)
    }
    return c.json({ runId: run.id, prompt, text: run.output.text })
  } catch (err) {
    console.error(`test-ai failed: ${(err as Error).message}`)
    return c.json({ error: 'Failed to generate text' }, 502)
  }
})

export default testAi
