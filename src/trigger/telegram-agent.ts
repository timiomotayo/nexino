import { openai } from '@ai-sdk/openai'
import { webhooks } from '@trigger.dev/sdk'
import { chat, defaultStorage } from '@trigger.dev/sdk/ai'
import { stepCountIs } from 'ai'
import { WEB_TOOLS_INSTRUCTIONS, webTools } from './web-tools.js'

// Only the fields this agent reads. Full shape: https://core.telegram.org/bots/api#update
type TelegramUpdate = {
  update_id: number
  message?: {
    message_id: number
    chat: { id: number }
    from?: { id: number }
    text?: string
  }
}

const TELEGRAM_API = 'https://api.telegram.org'
// Telegram rejects sendMessage text longer than this.
const TELEGRAM_MAX_TEXT = 4096

// Hosted inbound webhook. Telegram sends the secret_token given to setWebhook in this
// header on every request; Trigger.dev rejects deliveries without it. update_id
// de-duplicates Telegram's retries.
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
  // Only new messages start turns; edits, joins and other updates are recorded as FILTERED.
  filter: 'event.message != null',
  // One durable session (and one transcript) per Telegram chat.
  key: 'telegram-{event.message.chat.id}',
  // A message without text (sticker, photo...) maps to an empty message, which runs no turn.
  inbound: (event) => ({
    message: event.message?.text ?? '',
    externalUserId: event.message?.from ? String(event.message.from.id) : undefined,
    externalMessageId: event.message ? String(event.message.message_id) : undefined,
  }),
  bind: (event) => (event.message ? { chatId: event.message.chat.id } : null),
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
    const sent = await callTelegram<{ message_id: number }>('sendMessage', {
      chat_id: chatId,
      text: message.text.slice(0, TELEGRAM_MAX_TEXT),
    })
    return { ref: sent ? String(sent.message_id) : undefined }
  },
  errorMessage: 'Sorry, something went wrong. Please try again.',
})

export const telegramAgent = chat.agent({
  id: 'telegram-agent',
  system:
    'You are Nexino, a friendly assistant chatting on Telegram. ' +
    'Reply concisely in plain text, without Markdown.\n\n' +
    WEB_TOOLS_INSTRUCTIONS,
  channels: [telegramChannel],
  // Declared here (not only on streamText) so tool results survive across turns.
  tools: webTools,
  // Conversation memory without a database: the platform keeps each chat's transcript
  // as a snapshot and reloads it when a new run continues the conversation.
  // (This is also the default; it's set here to make the choice explicit.)
  storage: defaultStorage,
  run: async ({ messages, tools, signal, streamText }) =>
    streamText({
      model: openai(process.env.OPENAI_MODEL || 'gpt-5.6-sol'),
      messages,
      tools,
      // Room for search -> data lookup -> a retry or two, then the final answer.
      stopWhen: stepCountIs(8),
      abortSignal: signal,
    }),
})

async function callTelegram<T>(method: string, body: Record<string, unknown>) {
  const token = process.env.TELEGRAM_BOT_TOKEN
  if (!token) {
    throw new Error('TELEGRAM_BOT_TOKEN is not set in this Trigger.dev environment')
  }
  const res = await fetch(`${TELEGRAM_API}/bot${token}/${method}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  const result = (await res.json()) as { ok: boolean; result?: T; description?: string }
  if (!result.ok) {
    // Don't log the URL: it contains the bot token.
    throw new Error(`Telegram ${method} failed: ${result.description}`)
  }
  return result.result
}
