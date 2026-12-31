import { timingSafeEqual } from 'node:crypto'
import * as Sentry from '@sentry/node'
import { idempotencyKeys, tasks } from '@trigger.dev/sdk'
import { and, eq } from 'drizzle-orm'
import { db } from '../db/index.js'
import { channelIdentifiers } from '../db/schema.js'
import { type ChatTarget, sendNotice, supportsButtons } from '../messaging/index.js'
import type { channelLink } from '../trigger/channel-link.js'

// What every channel's webhook route does with a message from a person, once it has checked
// the request and worked out who sent it. Only people who linked their account to a Clerk
// user and are subscribed to the Pro plan reach the agent:
// - not linked: they get a link to connect their account (the channel-link task);
// - linked without Pro: they get a link to upgrade;
// - linked with Pro: `forward` passes the message on to the agent, with their Clerk user id.
// A channel route only has to supply the sender, the chat, and how to forward.

const PRO_PLAN_SLUG = 'pro'

export function requireEnv(name: string) {
  const value = process.env[name]
  if (!value) throw new Error(`${name} is not set`)
  return value
}

export function isSameSecret(received: string | undefined, expected: string) {
  if (!received) return false
  const a = Buffer.from(received)
  const b = Buffer.from(expected)
  return a.length === b.length && timingSafeEqual(a, b)
}

export async function gateMessage(options: {
  // The sender's id on the platform, as stored in channel_identifiers.
  externalUserId: string
  chat: ChatTarget
  forward: (clerkUserId: string) => Promise<void>
}) {
  const { externalUserId, chat, forward } = options
  const clerkUserId = await clerkUserIdFor(chat.platform, externalUserId)
  // Errors in the rest of this request count toward this person in Sentry's Users column.
  // Only the Clerk id is sent: no phone number, email or name.
  if (clerkUserId) Sentry.setUser({ id: clerkUserId })
  // One log line per message: what the gate decided, never the message itself.
  const log = (outcome: 'sign_in_started' | 'forwarded' | 'upgrade_prompted') =>
    Sentry.logger.info('Message gated', { platform: chat.platform, outcome })
  if (!clerkUserId) {
    await startLinking(externalUserId, chat)
    log('sign_in_started')
  } else if (await hasProPlan(clerkUserId)) {
    await forward(clerkUserId)
    log('forwarded')
  } else {
    await sendUpgradeLink(chat)
    log('upgrade_prompted')
  }
}

// Posts a channel event to the agent's hosted Trigger.dev webhook, with that endpoint's
// shared secret in `secretHeader`, and the Clerk user id the agent keys its session on.
export async function forwardToAgent(
  target: { url: string; secret: string; secretHeader: string },
  event: object,
  clerkUserId: string,
) {
  const res = await fetch(target.url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', [target.secretHeader]: target.secret },
    body: JSON.stringify({ ...event, clerk_user_id: clerkUserId }),
  })
  if (!res.ok) throw new Error(`Forwarding to the agent webhook failed with HTTP ${res.status}`)
}

async function clerkUserIdFor(platform: ChatTarget['platform'], externalUserId: string) {
  const [row] = await db
    .select({ clerkUserId: channelIdentifiers.clerkUserId })
    .from(channelIdentifiers)
    .where(and(eq(channelIdentifiers.platform, platform), eq(channelIdentifiers.externalUserId, externalUserId)))
    .limit(1)
  return row?.clerkUserId
}

// One link attempt per platform account at a time; the task resets the key when an attempt
// ends without a link, and the code it sends expires after 10 minutes anyway.
async function startLinking(externalUserId: string, chat: ChatTarget) {
  const key = `channel-link-${chat.platform}-${externalUserId}`
  await tasks.trigger<typeof channelLink>(
    'channel-link',
    { externalUserId, chat, idempotencyKey: key },
    {
      idempotencyKey: await idempotencyKeys.create(key, { scope: 'global' }),
      idempotencyKeyTTL: '10m',
    },
  )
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
async function sendUpgradeLink(chat: ChatTarget) {
  const billingUrl = `${requireEnv('CLERK_ACCOUNT_PORTAL_URL').replace(/\/+$/, '')}/user/billing`
  const withButton = supportsButtons(chat.platform)
  await sendNotice(
    chat,
    'Nexino needs a Pro subscription ($20/month).\n\n' +
      `Upgrade in the Billing tab of your account: ${billingUrl}\n\n` +
      "Once you've subscribed, send me a message to get started.",
    withButton ? { text: 'Upgrade to Pro', url: billingUrl } : undefined,
  )
}
