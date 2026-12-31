import * as Sentry from '@sentry/node'
import { webhooks } from '@trigger.dev/sdk'
import { chat } from '@trigger.dev/sdk/ai'
import {
  type LinqMessageEvent,
  linqMediaOf,
  linqTextOf,
  sendLinqFile,
  sendLinqText,
  startLinqTyping,
} from '../../messaging/linq.js'
import { readSharedFile, type SharedFile } from '../sandbox-tools.js'
import { downloaderFor, replyWithFiles, toInbound } from './shared.js'

// iMessage through Linq. The Hono webhook (src/channels/linq.ts) checks Linq's signature,
// keeps only messages people send in one-to-one chats from accounts that are linked and
// have Pro, and forwards the Linq event here with their Clerk user id.
type ForwardedLinqEvent = LinqMessageEvent & { clerk_user_id?: string }

// Hosted inbound webhook. The Hono webhook forwards events here with this endpoint's shared
// secret in the header (see LINQ_FORWARD_SECRET_HEADER); Trigger.dev rejects deliveries
// without it. Linq keeps event_id on retries, so it de-duplicates them.
export const linqEndpoint = webhooks.endpoint.define({
  id: 'linq',
  source: webhooks.custom<ForwardedLinqEvent>({
    scheme: 'shared-secret',
    placement: 'header',
    fieldName: 'x-nexino-forward-secret',
    idempotencyField: { from: 'body', name: 'event_id' },
  }),
})

// Makes iMessage a chat frontend for the agent: each message becomes a turn on the user's
// iMessage session, and the reply is posted back to their chat.
export const linqChannel = chat.channels.custom({
  id: 'linq',
  endpoint: linqEndpoint,
  // Only received messages from linked users start turns; anything else is recorded as
  // FILTERED. Without a Clerk user id the key below would collapse into one shared session.
  filter: "event.event_type == 'message.received' && event.clerk_user_id startsWith 'user_'",
  // One durable session (one transcript, one workspace) per Clerk user on iMessage. Each
  // channel needs its own: a session answers through the channel it was first bound to.
  key: 'linq-{event.clerk_user_id}',
  inbound: (event) => {
    const message = event.data
    if (!message) return { message: '' }
    return {
      message: toInbound(
        `linq-${message.id}`,
        linqTextOf(event),
        linqMediaOf(event).map((part) => ({
          platform: 'linq' as const,
          id: part.id,
          filename: part.filename,
          mediaType: part.mime_type,
          size: part.size_bytes,
        })),
      ),
      externalUserId: message.sender_handle.handle,
      externalMessageId: message.id,
    }
  },
  bind: (event) => (event.data ? { chatId: event.data.chat.id } : null),
  download: downloaderFor('linq'),
  outbound: replyWithFiles,
  // Show "typing..." while the model works.
  lifecycle: async (state, ctx) => {
    const chatId = ctx.handle?.chatId ?? ctx.event?.data?.chat.id
    if (state === 'working' && chatId) {
      // Best effort: a missing typing indicator shouldn't affect the reply.
      await startLinqTyping(chatId).catch(() => {})
    }
  },
  send: async (message, ctx) => {
    const chatId = ctx.handle?.chatId ?? ctx.event?.data?.chat.id
    if (!chatId) return {}
    let ref: string | undefined
    if (message.text) ref = await sendLinqText(chatId, message.text)
    for (const file of (message.files as SharedFile[] | undefined) ?? []) {
      try {
        const data = await readSharedFile(file)
        ref = await sendLinqFile(chatId, { data, filename: file.filename })
        if (file.caption) await sendLinqText(chatId, file.caption)
        Sentry.logger.info('File sent', { platform: 'linq', bytes: data.byteLength })
      } catch (err) {
        console.error(`Sending ${file.filename} failed: ${(err as Error).message}`)
        Sentry.captureException(err, { tags: { platform: 'linq', operation: 'send_file' } })
        await sendLinqText(chatId, `Sorry, I couldn't send ${file.filename}. Please ask me again.`).catch(() => {})
      }
    }
    return { ref }
  },
  errorMessage: 'Sorry, something went wrong. Please try again.',
})
