import * as Sentry from '@sentry/node'
import { idempotencyKeys, logger, task, wait } from '@trigger.dev/sdk'
import { db } from '../db/index.js'
import { channelIdentifiers } from '../db/schema.js'
import { type ChatTarget, sendNotice, supportsButtons } from '../messaging/index.js'
import { pollDeviceAuthorization, startDeviceAuthorization } from './clerk-device-auth.js'

export type ChannelLinkPayload = {
  // The sender's id on the platform (Telegram user id, or the handle they iMessage from).
  externalUserId: string
  // The one-to-one chat to answer in; its platform is the one being linked.
  chat: ChatTarget
  // The raw key Hono triggered this run with (as a global-scope idempotency key), so a
  // stranger who sends several messages gets one link, not one per message. Reset when the
  // attempt ends without a link.
  idempotencyKey: string
}

// Links a chat platform account (Telegram, iMessage) to a Clerk user. Started by the Hono
// webhook gate when a message comes from someone who isn't linked: sends them a Clerk link
// and code, waits while they sign in and approve, then saves the link so their next
// messages reach the agent.
export const channelLink = task({
  id: 'channel-link',
  // A retry would send a second, different code, so fail once and let the next message
  // from the user start over (a failed run's idempotency key is cleared automatically).
  retry: { maxAttempts: 1 },
  // The code is valid for 10 minutes; leave room for the requests around it.
  maxDuration: 15 * 60,
  run: async ({ externalUserId, chat, idempotencyKey }: ChannelLinkPayload) => {
    const auth = await startDeviceAuthorization()
    const link = auth.verification_uri_complete ?? auth.verification_uri
    const minutes = Math.round(auth.expires_in / 60)

    // With a button (Telegram), the button opens the link; without one (iMessage), the
    // link goes in the text. The code is for signing in on another device.
    const withButton = supportsButtons(chat.platform)
    await sendNotice(
      chat,
      'Connect your account to start chatting.\n\n' +
        (withButton ? 'Tap Connect account below to sign in.\n\n' : `Open this link and sign in: ${link}\n\n`) +
        `Or go to ${auth.verification_uri} on any device and enter the code ${auth.user_code}\n\n` +
        `The code expires in ${minutes} minutes.`,
      withButton ? { text: 'Connect account', url: link } : undefined,
    )

    Sentry.logger.info('Sign-in link sent', { platform: chat.platform })

    const outcome = await waitForApproval(auth.device_code, auth.interval, auth.expires_in)

    if (outcome.status === 'approved') {
      // Upsert: re-linking an account points it at the Clerk user who approved last.
      await db
        .insert(channelIdentifiers)
        .values({ platform: chat.platform, externalUserId, clerkUserId: outcome.clerkUserId })
        .onConflictDoUpdate({
          target: [channelIdentifiers.platform, channelIdentifiers.externalUserId],
          set: { clerkUserId: outcome.clerkUserId, linkedAt: new Date() },
        })
      logger.info('Linked account', { platform: chat.platform, clerkUserId: outcome.clerkUserId })
      Sentry.setUser({ id: outcome.clerkUserId })
      Sentry.logger.info('Account linked', { platform: chat.platform })
      await sendNotice(
        chat,
        outcome.email
          ? `You're connected as ${outcome.email}. Send me a message to get started.`
          : "You're connected! Send me a message to get started.",
      )
      return { linked: true, clerkUserId: outcome.clerkUserId }
    }

    // Let the user's next message start a fresh attempt straight away, instead of waiting
    // for this run's idempotency key to expire.
    Sentry.logger.info('Sign-in not completed', { platform: chat.platform, reason: outcome.status })
    await idempotencyKeys.reset('channel-link', idempotencyKey, { scope: 'global' })
    await sendNotice(
      chat,
      outcome.status === 'denied'
        ? 'Connection cancelled. Send me any message to try again.'
        : 'That code expired. Send me any message to get a new one.',
    )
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
