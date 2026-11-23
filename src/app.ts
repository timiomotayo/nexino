import { Hono } from 'hono'
import telegram from './telegram.js'

const app = new Hono()

app.route('/telegram', telegram)

app.get('/', (c) => {
  return c.text('Hello Nexino!')
})

app.get('/nexino', (c) => {
  return c.text('next generation nino')
})

export default app
