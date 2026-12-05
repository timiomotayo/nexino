import { Hono } from 'hono'

const app = new Hono()

// Telegram messages are handled by the Trigger.dev agent in src/trigger/telegram-agent.ts.

app.get('/', (c) => {
  return c.text('Hello Nexino!')
})

app.get('/nexino', (c) => {
  return c.text('next generation nino')
})

export default app
