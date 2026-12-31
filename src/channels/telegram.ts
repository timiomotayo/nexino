import * as Sentry from '@sentry/node'
import { Hono } from 'hono'
import { forwardToAgent, gateMessage, isSameSecret, requireEnv } from './gate.js'

// Telegram's webhook lands here first. It checks the request came from Telegram, keeps only
// new messages from people in private chats, and hands them to the shared gate (gate.ts),
// which links, upsells or forwards them to the agent's Trigger.dev webhook.

// Only the fields this route reads. Full shape: https://core.telegram.org/bots/api#update
type TelegramUpdate = {
  update_id: number
  message?: {
    chat: { id: number; type: 'private' | 'group' | 'supergroup' | 'channel' }
    from?: { id: number; is_bot?: boolean }
  }
}

const telegram = new Hono()

// Telegram sends every update as a POST to the URL registered with setWebhook.
telegram.post('/webhook', async (c) => {
  // Telegram echoes the secret_token passed to setWebhook in this header.
  if (!isSameSecret(c.req.header('X-Telegram-Bot-Api-Secret-Token'), requireEnv('TELEGRAM_WEBHOOK_SECRET'))) {
    Sentry.logger.warn('Webhook rejected', { platform: 'telegram', reason: 'wrong_header' })
    return c.text('Unauthorized', 401)
  }

  let update: TelegramUpdate
  try {
    update = await c.req.json<TelegramUpdate>()
  } catch {
    return c.text('Bad Request', 400)
  }

  // New messages from people in private chats only. Edits, group messages and other
  // updates are acknowledged and dropped.
  const message = update.message
  if (!message || message.chat.type !== 'private' || !message.from || message.from.is_bot) {
    return c.body(null, 200)
  }

  await gateMessage({
    externalUserId: String(message.from.id),
    chat: { platform: 'telegram', chatId: String(message.chat.id) },
    // The agent's Telegram endpoint takes the same secret header Telegram itself sends,
    // and de-duplicates on update_id.
    forward: (clerkUserId) =>
      forwardToAgent(
        {
          url: requireEnv('TRIGGER_TELEGRAM_WEBHOOK_URL'),
          secret: requireEnv('TRIGGER_TELEGRAM_WEBHOOK_SECRET'),
          secretHeader: 'X-Telegram-Bot-Api-Secret-Token',
        },
        update,
        clerkUserId,
      ),
  })

  // Any other status (including the 500 a thrown error becomes) makes Telegram retry the
  // update. Retries are safe: the agent webhook de-duplicates on update_id, and linking
  // de-duplicates on the idempotency key. A retried upgrade reply can arrive twice.
  return c.body(null, 200)
})

export default telegram
