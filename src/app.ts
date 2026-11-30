import { Hono } from 'hono'
import testAi from './test-ai.js'

const app = new Hono()

// Telegram messages are handled by the Trigger.dev agent in src/trigger/telegram-agent.ts.
app.route('/test', testAi) // temporary public test route

app.get('/', (c) => {
  return c.text('Hello Nexino!')
})

app.get('/nexino', (c) => {
  return c.text('next generation nino')
})

export default app
