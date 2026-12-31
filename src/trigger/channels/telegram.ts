import * as Sentry from '@sentry/node'
import { webhooks } from '@trigger.dev/sdk'
import { chat } from '@trigger.dev/sdk/ai'
import { callTelegram, sendTelegramDocument, TELEGRAM_MAX_DOWNLOAD_BYTES } from '../../messaging/telegram.js'
import { readSharedFile, type SharedFile } from '../sandbox-tools.js'
import { downloaderFor, type InboundAttachment, replyWithFiles, toInbound } from './shared.js'

// Only the fields this channel reads. Full shape: https://core.telegram.org/bots/api#update
type TelegramMessage = {
  message_id: number
  chat: { id: number }
  from?: { id: number }
  text?: string
  // The text sent along with a file or photo.
  caption?: string
  document?: { file_id: string; file_name?: string; mime_type?: string; file_size?: number }
  // The same photo in several sizes, smallest first.
  photo?: { file_id: string; file_size?: number }[]
}

// The Hono webhook (src/channels/telegram.ts) forwards only updates from private chats with
// people who linked their account and have Pro, and adds their Clerk user id.
type TelegramUpdate = { update_id: number; message?: TelegramMessage; clerk_user_id?: string }

// Telegram rejects sendMessage text longer than this.
const TELEGRAM_MAX_TEXT = 4096

function attachmentOf(message: TelegramMessage): InboundAttachment | undefined {
  const file = message.document
    ? {
        id: message.document.file_id,
        filename: message.document.file_name ?? 'file',
        mediaType: message.document.mime_type ?? 'application/octet-stream',
        size: message.document.file_size,
      }
    : message.photo?.length
      ? {
          id: message.photo.at(-1)!.file_id,
          filename: 'photo.jpg',
          mediaType: 'image/jpeg',
          size: message.photo.at(-1)!.file_size,
        }
      : undefined
  if (!file) return undefined
  const tooLarge = file.size !== undefined && file.size > TELEGRAM_MAX_DOWNLOAD_BYTES
  return {
    platform: 'telegram',
    ...file,
    ...(tooLarge && { unavailable: "It is over the 20 MB limit for bots, so you can't open it." }),
  }
}

// Hosted inbound webhook. The Hono webhook forwards updates here with this shared secret in
// the header; Trigger.dev rejects deliveries without it. update_id de-duplicates retries.
export const telegramEndpoint = webhooks.endpoint.define({
  id: 'telegram',
  source: webhooks.custom<TelegramUpdate>({
    scheme: 'shared-secret',
    placement: 'header',
    fieldName: 'x-telegram-bot-api-secret-token',
    idempotencyField: { from: 'body', name: 'update_id' },
  }),
})

// Makes Telegram a chat frontend for the agent: each message becomes a turn on the user's
// Telegram session, and the reply is posted back to their chat.
export const telegramChannel = chat.channels.custom({
  id: 'telegram',
  endpoint: telegramEndpoint,
  // Only new messages from linked users start turns; anything else is recorded as FILTERED.
  // Without a Clerk user id the key below would collapse into one shared session.
  filter: "event.message != null && event.clerk_user_id startsWith 'user_'",
  // One durable session (one transcript, one workspace) per Clerk user on Telegram. Each
  // channel needs its own: a session answers through the channel it was first bound to.
  key: 'telegram-{event.clerk_user_id}',
  // A message with neither text nor a file (a sticker, a location...) maps to an empty
  // message, which runs no turn.
  inbound: (event) => {
    const message = event.message
    if (!message) return { message: '' }
    const attachment = attachmentOf(message)
    return {
      message: toInbound(
        `telegram-${message.chat.id}-${message.message_id}`,
        message.text ?? message.caption ?? '',
        attachment ? [attachment] : [],
      ),
      externalUserId: message.from ? String(message.from.id) : undefined,
      externalMessageId: String(message.message_id),
    }
  },
  bind: (event) => (event.message ? { chatId: event.message.chat.id } : null),
  download: downloaderFor('telegram'),
  outbound: replyWithFiles,
  // Show "typing..." while the model works.
  lifecycle: async (state, ctx) => {
    const chatId = ctx.handle?.chatId ?? ctx.event?.message?.chat.id
    if (state === 'working' && chatId) {
      // Best effort: a missing typing indicator shouldn't affect the reply.
      await callTelegram('sendChatAction', { chat_id: chatId, action: 'typing' }).catch(() => {})
    }
  },
  send: async (message, ctx) => {
    const chatId = ctx.handle?.chatId ?? ctx.event?.message?.chat.id
    if (!chatId) return {}
    let ref: string | undefined
    if (message.text) {
      const sent = await callTelegram<{ message_id: number }>('sendMessage', {
        chat_id: chatId,
        text: message.text.slice(0, TELEGRAM_MAX_TEXT),
      })
      ref = String(sent.message_id)
    }
    for (const file of (message.files as SharedFile[] | undefined) ?? []) {
      try {
        const data = await readSharedFile(file)
        const sent = await sendTelegramDocument(chatId, { data, filename: file.filename, caption: file.caption })
        ref = String(sent.message_id)
        Sentry.logger.info('File sent', { platform: 'telegram', bytes: data.byteLength })
      } catch (err) {
        console.error(`Sending ${file.filename} failed: ${(err as Error).message}`)
        Sentry.captureException(err, { tags: { platform: 'telegram', operation: 'send_file' } })
        await callTelegram('sendMessage', {
          chat_id: chatId,
          text: `Sorry, I couldn't send ${file.filename}. Please ask me again.`,
        }).catch(() => {})
      }
    }
    return { ref }
  },
  errorMessage: 'Sorry, something went wrong. Please try again.',
})
