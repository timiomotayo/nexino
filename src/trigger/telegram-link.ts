import { idempotencyKeys, logger, task, wait } from '@trigger.dev/sdk'
import { db } from '../db/index.js'
import { channelIdentifiers } from '../db/schema.js'
import { pollDeviceAuthorization, startDeviceAuthorization } from './clerk-device-auth.js'
import { callTelegram } from './telegram-api.js'

export type TelegramLinkPayload = {
  telegramUserId: string
  // Private chats only, where the chat id is the user's id.
  chatId: number
  // The raw key Hono triggered this run with (as a global-scope idempotency key), so a
  // stranger who sends several messages gets one link, not one per message. Reset when the
  // attempt ends without a link.
  idempotencyKey: string
}

// Links a Telegram account to a Clerk user. Started by the Hono webhook when a message
// comes from someone who isn't linked: sends them a Clerk link and code, waits while they
// sign in and approve, then saves the link so their next messages reach the agent.
export const telegramLink = task({
  id: 'telegram-link',
  // A retry would send a second, different code, so fail once and let the next message
  // from the user start over (a failed run's idempotency key is cleared automatically).
  retry: { maxAttempts: 1 },
  // The code is valid for 10 minutes; leave room for the requests around it.
  maxDuration: 15 * 60,
  run: async ({ telegramUserId, chatId, idempotencyKey }: TelegramLinkPayload) => {
    const auth = await startDeviceAuthorization()
    const link = auth.verification_uri_complete ?? auth.verification_uri
    const minutes = Math.round(auth.expires_in / 60)

    await callTelegram('sendMessage', {
      chat_id: chatId,
      text:
        'Connect your account to start chatting.\n\n' +
        `Open this link and sign in: ${link}\n\n` +
        `Or go to ${auth.verification_uri} and enter the code ${auth.user_code}\n\n` +
        `The code expires in ${minutes} minutes.`,
      reply_markup: { inline_keyboard: [[{ text: 'Connect account', url: link }]] },
    })

    const outcome = await waitForApproval(auth.device_code, auth.interval, auth.expires_in)

    if (outcome.status === 'approved') {
      // Upsert: re-linking a Telegram account points it at the Clerk user who approved last.
      await db
        .insert(channelIdentifiers)
        .values({ platform: 'telegram', externalUserId: telegramUserId, clerkUserId: outcome.clerkUserId })
        .onConflictDoUpdate({
          target: [channelIdentifiers.platform, channelIdentifiers.externalUserId],
          set: { clerkUserId: outcome.clerkUserId, linkedAt: new Date() },
        })
      logger.info('Linked Telegram account', { telegramUserId, clerkUserId: outcome.clerkUserId })
      await callTelegram('sendMessage', {
        chat_id: chatId,
        text: outcome.email
          ? `You're connected as ${outcome.email}. Send me a message to get started.`
          : "You're connected! Send me a message to get started.",
      })
      return { linked: true, clerkUserId: outcome.clerkUserId }
    }

    // Let the user's next message start a fresh attempt straight away, instead of waiting
    // for this run's idempotency key to expire.
    await idempotencyKeys.reset('telegram-link', idempotencyKey, { scope: 'global' })
    await callTelegram('sendMessage', {
      chat_id: chatId,
      text:
        outcome.status === 'denied'
          ? 'Connection cancelled. Send me any message to try again.'
          : 'That code expired. Send me any message to get a new one.',
    })
    return { linked: false, reason: outcome.status }
  },
})

// Polls Clerk at the interval it asks for until the user approves or denies, or the code
// expires. wait.for pauses the run between polls.
async function waitForApproval(deviceCode: string, intervalSeconds: number, expiresInSeconds: number) {
  const deadline = Date.now() + expiresInSeconds * 1000
  let interval = intervalSeconds

  while (Date.now() < deadline) {
    await wait.for({ seconds: interval })
    const result = await pollDeviceAuthorization(deviceCode)
    if (result.status === 'pending') continue
    if (result.status === 'slow_down') {
      interval += 5
      continue
    }
    return result
  }
  return { status: 'expired' as const }
}
