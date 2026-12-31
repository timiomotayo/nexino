import * as Sentry from '@sentry/node'
import { Hono } from 'hono'
import { isLinqOptOut, type LinqMessageEvent, linq, linqMediaOf, linqTextOf } from '../messaging/linq.js'
import { forwardToAgent, gateMessage, requireEnv } from './gate.js'

// Linq's webhook (iMessage) lands here first. It checks Linq's signature, keeps only new
// messages people send in one-to-one chats, and hands them to the shared gate (gate.ts),
// which links, upsells or forwards them to the agent's Trigger.dev webhook.
//
// Register it with webhook_version 2026-02-03 (the payload shape LinqMessageEvent reads):
//   linq webhooks create --url "https://<app>/linq/webhook?version=2026-02-03" --events message.received

// Header carrying the shared secret of the agent's Linq endpoint on Trigger.dev.
export const LINQ_FORWARD_SECRET_HEADER = 'x-nexino-forward-secret'

const linqRoute = new Hono()

linqRoute.post('/webhook', async (c) => {
  // Linq signs with Standard Webhooks; the signature covers the exact raw body.
  const body = await c.req.text()
  let event: LinqMessageEvent
  try {
    event = linq().webhooks.unwrap(body, {
      headers: Object.fromEntries(c.req.raw.headers),
      key: requireEnv('LINQ_WEBHOOK_SECRET'),
    }) as unknown as LinqMessageEvent
  } catch {
    // Linq doesn't retry 4xx responses, so a forged or garbled request ends here.
    Sentry.logger.warn('Webhook rejected', { platform: 'linq', reason: 'invalid_signature' })
    return c.text('Invalid signature', 401)
  }

  // New messages people send in one-to-one chats only. Our own sends, group chats and
  // other events are acknowledged and dropped.
  const message = event.data
  if (
    event.event_type !== 'message.received' ||
    !message ||
    message.direction !== 'inbound' ||
    message.sender_handle.is_me ||
    message.chat.is_group
  ) {
    return c.body(null, 200)
  }

  // Linq stops all sends to someone who texts STOP (and the like), so don't answer those.
  const text = linqTextOf(event)
  if (isLinqOptOut(text)) {
    Sentry.logger.info('Message ignored', { platform: 'linq', reason: 'opt_out' })
    return c.body(null, 200)
  }
  // Nothing the agent can use (a reaction-only or app message, for example).
  if (!text && linqMediaOf(event).length === 0) {
    Sentry.logger.info('Message ignored', { platform: 'linq', reason: 'empty' })
    return c.body(null, 200)
  }

  await gateMessage({
    externalUserId: message.sender_handle.handle,
    chat: { platform: 'linq', chatId: message.chat.id },
    // The agent's Linq endpoint de-duplicates on event_id, which Linq keeps on retries.
    forward: (clerkUserId) =>
      forwardToAgent(
        {
          url: requireEnv('TRIGGER_LINQ_WEBHOOK_URL'),
          secret: requireEnv('TRIGGER_LINQ_WEBHOOK_SECRET'),
          secretHeader: LINQ_FORWARD_SECRET_HEADER,
        },
        event,
        clerkUserId,
      ),
  })

  // Linq retries 5xx (what a thrown error becomes) for up to an hour. Retries are safe:
  // the agent webhook de-duplicates on event_id, and linking on the idempotency key.
  return c.body(null, 200)
})

export default linqRoute
