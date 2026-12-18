import { timingSafeEqual } from 'node:crypto'
import { idempotencyKeys, tasks } from '@trigger.dev/sdk'
import { and, eq } from 'drizzle-orm'
import { Hono } from 'hono'
import { db } from './db/index.js'
import { channelIdentifiers } from './db/schema.js'
import { callTelegram } from './trigger/telegram-api.js'
import type { telegramLink } from './trigger/telegram-link.js'

// Telegram's webhook lands here first. Only people who linked their Telegram account to a
// Clerk user and are subscribed to the Pro plan reach the agent: their update is forwarded
// to the Trigger.dev webhook with their Clerk user id added. People who haven't linked are
// sent a link to connect their account (the telegram-link task); linked users without Pro
// are sent a link to upgrade. In both cases the agent doesn't run.

const PRO_PLAN_SLUG = 'pro'

// Only the fields this route reads. Full shape: https://core.telegram.org/bots/api#update
type TelegramUpdate = {
  update_id: number
  message?: {
    chat: { id: number; type: 'private' | 'group' | 'supergroup' | 'channel' }
    from?: { id: number; is_bot?: boolean }
  }
}

function requireEnv(name: string) {
  const value = process.env[name]
  if (!value) throw new Error(`${name} is not set`)
  return value
}

function isSameSecret(received: string | undefined, expected: string) {
  if (!received) return false
  const a = Buffer.from(received)
  const b = Buffer.from(expected)
  return a.length === b.length && timingSafeEqual(a, b)
}

async function clerkUserIdFor(telegramUserId: string) {
  const [row] = await db
    .select({ clerkUserId: channelIdentifiers.clerkUserId })
    .from(channelIdentifiers)
    .where(
      and(eq(channelIdentifiers.platform, 'telegram'), eq(channelIdentifiers.externalUserId, telegramUserId)),
    )
    .limit(1)
  return row?.clerkUserId
}

type ClerkBillingSubscription = {
  subscription_items?: { status: string; plan?: { slug: string } | null }[]
}

// True when the user's Clerk Billing subscription has an active item on the Pro plan.
// A user with no subscription at all (404) isn't Pro.
async function hasProPlan(clerkUserId: string) {
  const res = await fetch(
    `https://api.clerk.com/v1/users/${encodeURIComponent(clerkUserId)}/billing/subscription`,
    { headers: { Authorization: `Bearer ${requireEnv('CLERK_SECRET_KEY')}` } },
  )
  if (res.status === 404) return false
  if (!res.ok) throw new Error(`Clerk billing subscription lookup failed with HTTP ${res.status}`)
  const subscription = (await res.json()) as ClerkBillingSubscription
  return (subscription.subscription_items ?? []).some(
    (item) => item.status === 'active' && item.plan?.slug === PRO_PLAN_SLUG,
  )
}

// Points a linked user without Pro to the Billing tab of Clerk's hosted Account Portal,
// where they can subscribe.
async function sendUpgradeLink(chatId: number) {
  const billingUrl = `${requireEnv('CLERK_ACCOUNT_PORTAL_URL').replace(/\/+$/, '')}/user/billing`
  await callTelegram('sendMessage', {
    chat_id: chatId,
    text:
      'Nexino needs a Pro subscription ($20/month).\n\n' +
      `Upgrade in the Billing tab of your account: ${billingUrl}\n\n` +
      "Once you've subscribed, send me a message to get started.",
    reply_markup: { inline_keyboard: [[{ text: 'Upgrade to Pro', url: billingUrl }]] },
  })
}

// Sends the update on to the agent's Trigger.dev webhook, with the same shared secret
// Telegram used to send there directly. The agent keys its session and workspace on
// clerk_user_id, and ignores deliveries without one.
async function forwardToAgent(update: TelegramUpdate, clerkUserId: string) {
  const res = await fetch(requireEnv('TRIGGER_TELEGRAM_WEBHOOK_URL'), {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Telegram-Bot-Api-Secret-Token': requireEnv('TRIGGER_TELEGRAM_WEBHOOK_SECRET'),
    },
    body: JSON.stringify({ ...update, clerk_user_id: clerkUserId }),
  })
  if (!res.ok) throw new Error(`Forwarding to the agent webhook failed with HTTP ${res.status}`)
}

// One link attempt per Telegram user at a time; the task resets the key when an attempt
// ends without a link, and the code it sends expires after 10 minutes anyway.
async function startLinking(telegramUserId: string, chatId: number) {
  const key = `telegram-link-${telegramUserId}`
  await tasks.trigger<typeof telegramLink>(
    'telegram-link',
    { telegramUserId, chatId, idempotencyKey: key },
    {
      idempotencyKey: await idempotencyKeys.create(key, { scope: 'global' }),
      idempotencyKeyTTL: '10m',
    },
  )
}

const telegram = new Hono()

// Telegram sends every update as a POST to the URL registered with setWebhook.
telegram.post('/webhook', async (c) => {
  // Telegram echoes the secret_token passed to setWebhook in this header.
  if (!isSameSecret(c.req.header('X-Telegram-Bot-Api-Secret-Token'), requireEnv('TELEGRAM_WEBHOOK_SECRET'))) {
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

  const telegramUserId = String(message.from.id)
  const clerkUserId = await clerkUserIdFor(telegramUserId)
  if (!clerkUserId) {
    await startLinking(telegramUserId, message.chat.id)
  } else if (await hasProPlan(clerkUserId)) {
    await forwardToAgent(update, clerkUserId)
  } else {
    await sendUpgradeLink(message.chat.id)
  }

  // Any other status (including the 500 a thrown error becomes) makes Telegram retry the
  // update. Retries are safe: the agent webhook de-duplicates on update_id, and linking
  // de-duplicates on the idempotency key. A retried upgrade reply can arrive twice.
  return c.body(null, 200)
})

export default telegram
