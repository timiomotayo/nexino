import * as Sentry from '@sentry/node'
import { Hono } from 'hono'
import linq from './channels/linq.js'
import telegram from './channels/telegram.js'

const app = new Hono()

// Each chat platform's webhook: checks the sender is linked to a Clerk user with the Pro
// plan (src/channels/gate.ts), then hands the message to the Trigger.dev agent in
// src/trigger/agent.ts.
app.route('/telegram', telegram)
app.route('/linq', linq)

app.onError((err, c) => {
  console.error(`${c.req.method} ${c.req.path} failed: ${err.message}`)
  Sentry.captureException(err)
  return c.text('Internal Server Error', 500)
})

app.get('/', (c) => {
  return c.text('Hello Nexino!')
})

app.get('/nexino', (c) => {
  return c.text('next generation nino')
})

export default app
