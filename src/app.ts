import { Hono } from 'hono'
import telegram from './telegram.js'
import testAi from './test-ai.js'

const app = new Hono()

app.route('/telegram', telegram)
app.route('/test', testAi) // temporary public test route

app.get('/', (c) => {
  return c.text('Hello Nexino!')
})

app.get('/nexino', (c) => {
  return c.text('next generation nino')
})

export default app
