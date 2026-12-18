import { Hono } from 'hono'
import telegram from './telegram.js'

const app = new Hono()

// Telegram's webhook: checks the sender is linked to a Clerk user, then hands the message
// to the Trigger.dev agent in src/trigger/telegram-agent.ts.
app.route('/telegram', telegram)

app.onError((err, c) => {
  console.error(`${c.req.method} ${c.req.path} failed: ${err.message}`)
  return c.text('Internal Server Error', 500)
})

app.get('/', (c) => {
  return c.text('Hello Nexino!')
})

app.get('/nexino', (c) => {
  return c.text('next generation nino')
})

export default app
