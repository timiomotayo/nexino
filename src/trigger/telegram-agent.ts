import { openai } from '@ai-sdk/openai'
import { webhooks } from '@trigger.dev/sdk'
import { chat, defaultStorage } from '@trigger.dev/sdk/ai'
import { stepCountIs, type UIMessage } from 'ai'
import {
  readSharedFile,
  SANDBOX_TOOLS_INSTRUCTIONS,
  sandboxTools,
  type SharedFile,
} from './sandbox-tools.js'
import {
  callTelegram,
  downloadTelegramFile,
  sendTelegramDocument,
  TELEGRAM_MAX_DOWNLOAD_BYTES,
} from './telegram-api.js'
import { WEB_TOOLS_INSTRUCTIONS, webTools } from './web-tools.js'

// Only the fields this agent reads. Full shape: https://core.telegram.org/bots/api#update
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

// The Hono webhook (src/telegram.ts) forwards only updates from private chats with people
// who linked their account, and adds the Clerk user they linked to.
type TelegramUpdate = { update_id: number; message?: TelegramMessage; clerk_user_id?: string }

// Telegram rejects sendMessage text longer than this.
const TELEGRAM_MAX_TEXT = 4096

// File parts in the transcript point here instead of at Telegram's real file URL, which
// contains the bot token. The channel's download() turns them back into the file.
const FILE_URL_PREFIX = 'https://api.telegram.org/nexino-file/'

// File types the model can read directly. Others are still described in the message, and
// the agent can open them in its workspace.
const MODEL_READABLE_TYPES = new Set(['application/pdf', 'image/jpeg', 'image/png', 'image/webp', 'image/gif'])

type Attachment = { fileId: string; filename: string; mediaType: string; size?: number }

function attachmentOf(message: TelegramMessage): Attachment | undefined {
  if (message.document) {
    const doc = message.document
    return {
      fileId: doc.file_id,
      filename: doc.file_name ?? 'file',
      mediaType: doc.mime_type ?? 'application/octet-stream',
      size: doc.file_size,
    }
  }
  const largest = message.photo?.at(-1)
  if (largest) {
    return { fileId: largest.file_id, filename: 'photo.jpg', mediaType: 'image/jpeg', size: largest.file_size }
  }
  return undefined
}

// A text message passes through as text. A message with a file or photo becomes a user
// message with a note the agent can act on (name, type, file id) and, for PDFs and images,
// the file itself for the model to read.
function toInbound(message: TelegramMessage): string | UIMessage {
  const text = message.text ?? message.caption ?? ''
  const attachment = attachmentOf(message)
  if (!attachment) return text

  const { fileId, filename, mediaType, size } = attachment
  const tooLarge = size !== undefined && size > TELEGRAM_MAX_DOWNLOAD_BYTES
  const sizeLabel = size !== undefined ? `, ${Math.ceil(size / 1024)} KB` : ''
  const note =
    `[Attachment: ${filename} (${mediaType}${sizeLabel}), telegram file id: ${fileId}]` +
    (tooLarge ? " It is over the 20 MB limit for bots, so you can't open it." : '')

  const parts: UIMessage['parts'] = [{ type: 'text', text: text ? `${text}\n\n${note}` : note }]
  if (MODEL_READABLE_TYPES.has(mediaType) && !tooLarge) {
    parts.push({ type: 'file', mediaType, filename, url: FILE_URL_PREFIX + encodeURIComponent(fileId) })
  }
  return { id: `telegram-${message.chat.id}-${message.message_id}`, role: 'user', parts }
}

// "/new" (or "/new@BotName" in groups) wipes the chat's memory so the next message starts fresh.
const NEW_CHAT_COMMAND = /^\/new(@\w+)?$/i

function isNewChatCommand(message: UIMessage | undefined) {
  if (message?.role !== 'user') return false
  const text = message.parts.map((part) => (part.type === 'text' ? part.text : '')).join('')
  return NEW_CHAT_COMMAND.test(text.trim())
}

// The Telegram chat a channel message came from. The runtime stamps each channel message
// with the externalUserId inbound() returned (the sender's Telegram id), and in a private
// chat, the only kind the Hono webhook forwards, the chat id is the sender's id.
function telegramChatIdOf(message: UIMessage | undefined) {
  const id = (message?.metadata as { externalUserId?: string } | undefined)?.externalUserId
  return id && /^\d+$/.test(id) ? Number(id) : undefined
}

// Chats whose current turn is a "/new" command, so run() skips the model.
const resettingChats = new Set<string>()

// Files the agent shared with shareFile during this reply.
function sharedFilesOf(message: UIMessage): SharedFile[] {
  const files: SharedFile[] = []
  for (const part of message.parts) {
    if (part.type !== 'tool-shareFile' || !('state' in part) || part.state !== 'output-available') continue
    const output = part.output as SharedFile | { ok: false }
    if (output.ok) files.push(output)
  }
  return files
}

// Hosted inbound webhook. The Hono webhook forwards linked users' updates here with this
// shared secret in the header; Trigger.dev rejects deliveries without it. update_id
// de-duplicates retries.
export const telegramEndpoint = webhooks.endpoint.define({
  id: 'telegram',
  source: webhooks.custom<TelegramUpdate>({
    scheme: 'shared-secret',
    placement: 'header',
    fieldName: 'x-telegram-bot-api-secret-token',
    idempotencyField: { from: 'body', name: 'update_id' },
  }),
})

// Makes Telegram a chat frontend for the agent: each message becomes a turn on the
// session for its chat, and the reply is posted back to that chat.
const telegramChannel = chat.channels.custom({
  id: 'telegram',
  endpoint: telegramEndpoint,
  // Only new messages from linked users start turns; anything else is recorded as FILTERED.
  // Without a Clerk user id the key below would collapse into one shared session.
  filter: "event.message != null && event.clerk_user_id startsWith 'user_'",
  // One durable session (one transcript, one workspace) per Clerk user.
  key: 'clerk-{event.clerk_user_id}',
  // A message with neither text nor a file (a sticker, a location...) maps to an empty
  // message, which runs no turn.
  inbound: (event) => ({
    message: event.message ? toInbound(event.message) : '',
    externalUserId: event.message?.from ? String(event.message.from.id) : undefined,
    externalMessageId: event.message ? String(event.message.message_id) : undefined,
  }),
  bind: (event) => (event.message ? { chatId: event.message.chat.id } : null),
  // Fetches the files in the conversation for the model, cached for the run.
  download: async (url) => {
    if (!url.href.startsWith(FILE_URL_PREFIX)) return null
    const fileId = decodeURIComponent(url.href.slice(FILE_URL_PREFIX.length))
    return { data: await downloadTelegramFile(fileId) }
  },
  // The reply text plus any files the agent shared.
  outbound: (reply) => {
    const files = sharedFilesOf(reply.message)
    return reply.text || files.length > 0 ? { text: reply.text, files } : null
  },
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
      } catch (err) {
        console.error(`Sending ${file.filename} failed: ${(err as Error).message}`)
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

export const telegramAgent = chat.agent({
  id: 'telegram-agent',
  system:
    'You are Nexino, a friendly assistant chatting on Telegram. ' +
    'Reply concisely in plain text, without Markdown.\n\n' +
    WEB_TOOLS_INSTRUCTIONS +
    '\n\n' +
    SANDBOX_TOOLS_INSTRUCTIONS,
  channels: [telegramChannel],
  // Declared here (not only on streamText) so tool results survive across turns. Resolved
  // per turn because the workspace tools are scoped to the session, i.e. the Clerk user.
  tools: ({ chatId }) => ({ ...webTools, ...sandboxTools(chatId) }),
  // Conversation memory without a database: the platform keeps each chat's transcript
  // as a snapshot and reloads it when a new run continues the conversation.
  // (This is also the default; it's set here to make the choice explicit.)
  storage: defaultStorage,
  // "/new": clear the whole history (including the command itself) before run(), and
  // confirm directly, since no model reply is generated for it.
  onTurnStart: async ({ chatId, uiMessages }) => {
    if (!isNewChatCommand(uiMessages.at(-1))) return
    chat.history.set([])
    resettingChats.add(chatId)
    const telegramChatId = telegramChatIdOf(uiMessages.at(-1))
    if (telegramChatId) {
      await callTelegram('sendMessage', {
        chat_id: telegramChatId,
        text: "Memory cleared. Let's start fresh!",
      }).catch(() => {})
    }
  },
  run: async ({ chatId, messages, tools, signal, streamText }) => {
    // Returning nothing skips the model: no reply and nothing added to the history.
    if (resettingChats.delete(chatId)) return
    return streamText({
      model: openai(process.env.OPENAI_MODEL || 'gpt-5.6-sol'),
      messages,
      tools,
      // File work takes several steps (load, install, write a script, run it, fix it,
      // share the result), so allow more than a web lookup needs.
      stopWhen: stepCountIs(20),
      abortSignal: signal,
    })
  },
})
