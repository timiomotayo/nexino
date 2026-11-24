import { timingSafeEqual } from 'node:crypto'
import { openai } from '@ai-sdk/openai'
import { generateText } from 'ai'
import { Hono } from 'hono'

// Only the fields this bot reads. Full shape: https://core.telegram.org/bots/api#update
type Message = {
  message_id: number
  chat: { id: number }
  text?: string
}

type Update = {
  update_id: number
  message?: Message
}

const TELEGRAM_API = 'https://api.telegram.org'
// Telegram rejects sendMessage text longer than this.
const TELEGRAM_MAX_TEXT = 4096
// A small, cheap model. Override with OPENAI_MODEL without changing code.
const DEFAULT_MODEL = 'gpt-5.4-nano'

const telegram = new Hono()

// Telegram sends every update as a POST to the URL registered with setWebhook.
telegram.post('/webhook', async (c) => {
  const token = process.env.TELEGRAM_BOT_TOKEN
  const secret = process.env.TELEGRAM_WEBHOOK_SECRET
  if (!token || !secret || !process.env.OPENAI_API_KEY) {
    console.error('TELEGRAM_BOT_TOKEN, TELEGRAM_WEBHOOK_SECRET and OPENAI_API_KEY must be set')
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

  // Other update types (edits, callbacks...) are ignored.
  const message = update.message
  if (message) {
    const reply = message.text
      ? await generateReply(message.text)
      : 'I can only read text messages for now.'
    await sendMessage(token, message.chat.id, reply)
  }

  // Always answer 200 once the update is accepted: any other status makes
  // Telegram retry the same update.
  return c.body(null, 200)
})

async function generateReply(userText: string) {
  try {
    const { text } = await generateText({
      model: openai(process.env.OPENAI_MODEL || DEFAULT_MODEL),
      instructions:
        'You are Nexino, a friendly assistant chatting on Telegram. ' +
        'Reply concisely in plain text, without Markdown.',
      prompt: userText,
      // Stay well inside Telegram's webhook wait so a slow model can't stall updates.
      timeout: 30_000,
    })
    return text.trim() || "Sorry, I couldn't come up with a reply."
  } catch (err) {
    console.error(`generateText failed: ${(err as Error).message}`)
    return 'Sorry, something went wrong. Please try again.'
  }
}

async function sendMessage(token: string, chatId: number, text: string) {
  try {
    const res = await fetch(`${TELEGRAM_API}/bot${token}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: chatId, text: text.slice(0, TELEGRAM_MAX_TEXT) }),
    })
    const result = (await res.json()) as { ok: boolean; description?: string }
    if (!result.ok) {
      console.error(`sendMessage failed: ${result.description}`)
    }
  } catch (err) {
    console.error(`sendMessage request error: ${(err as Error).message}`)
  }
}

function isSameSecret(received: string | undefined, expected: string) {
  if (!received) return false
  const a = Buffer.from(received)
  const b = Buffer.from(expected)
  return a.length === b.length && timingSafeEqual(a, b)
}

export default telegram
