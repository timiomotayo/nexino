import { timingSafeEqual } from 'node:crypto'
import { Hono } from 'hono'

// Only the fields this bot reads. Full shape: https://core.telegram.org/bots/api#update
type Message = {
  message_id: number
  chat: { id: number }
}

type Update = {
  update_id: number
  message?: Message
}

const TELEGRAM_API = 'https://api.telegram.org'

const telegram = new Hono()

// Telegram sends every update as a POST to the URL registered with setWebhook.
telegram.post('/webhook', async (c) => {
  const token = process.env.TELEGRAM_BOT_TOKEN
  const secret = process.env.TELEGRAM_WEBHOOK_SECRET
  if (!token || !secret) {
    console.error('TELEGRAM_BOT_TOKEN and TELEGRAM_WEBHOOK_SECRET must be set')
    return c.text('Server misconfigured', 500)
  }

  // Telegram echoes the secret_token passed to setWebhook in this header;
  // reject anything that doesn't carry it.
  if (!isSameSecret(c.req.header('X-Telegram-Bot-Api-Secret-Token'), secret)) {
    return c.text('Unauthorized', 401)
  }

  let update: Update
  try {
    update = await c.req.json<Update>()
  } catch {
    return c.text('Bad Request', 400)
  }

  // Echo: copyMessage resends any message kind (text, photo, sticker, voice...)
  // back to the same chat. Other update types (edits, callbacks...) are ignored.
  const message = update.message
  if (message) {
    await echo(token, message)
  }

  // Always answer 200 once the update is accepted: any other status makes
  // Telegram retry the same update.
  return c.body(null, 200)
})

async function echo(token: string, message: Message) {
  try {
    const res = await fetch(`${TELEGRAM_API}/bot${token}/copyMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chat_id: message.chat.id,
        from_chat_id: message.chat.id,
        message_id: message.message_id,
      }),
    })
    const result = (await res.json()) as { ok: boolean; description?: string }
    if (!result.ok) {
      // e.g. service messages and invoices can't be copied
      console.error(`copyMessage failed: ${result.description}`)
    }
  } catch (err) {
    console.error(`copyMessage request error: ${(err as Error).message}`)
  }
}

function isSameSecret(received: string | undefined, expected: string) {
  if (!received) return false
  const a = Buffer.from(received)
  const b = Buffer.from(expected)
  return a.length === b.length && timingSafeEqual(a, b)
}

export default telegram
