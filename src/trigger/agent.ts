import { openai } from '@ai-sdk/openai'
import * as Sentry from '@sentry/node'
import { chat, defaultStorage } from '@trigger.dev/sdk/ai'
import { stepCountIs, type UIMessage } from 'ai'
import { linqChannel } from './channels/linq.js'
import { notifySender } from './channels/shared.js'
import { telegramChannel } from './channels/telegram.js'
import { clerkUserIdIn, platformIn, runContext } from '../observability/run-context.js'
import { SANDBOX_TOOLS_INSTRUCTIONS, sandboxTools } from './sandbox-tools.js'
import { WEB_TOOLS_INSTRUCTIONS, webTools } from './web-tools.js'

// Nexino: one agent, reachable on every chat channel. Each channel (src/trigger/channels/)
// turns its platform's messages into turns and posts the replies back; a user gets a
// separate session (transcript and workspace) on each channel.

// "/new" (or "/new@BotName" in Telegram groups) wipes the chat's memory so the next message
// starts fresh.
const NEW_CHAT_COMMAND = /^\/new(@\w+)?$/i

function isNewChatCommand(message: UIMessage | undefined) {
  if (message?.role !== 'user') return false
  const text = message.parts.map((part) => (part.type === 'text' ? part.text : '')).join('')
  return NEW_CHAT_COMMAND.test(text.trim())
}

// Chats whose current turn is a "/new" command, so run() skips the model.
const resettingChats = new Set<string>()

export const nexinoAgent = chat.agent({
  id: 'nexino-agent',
  system:
    'You are Nexino, a friendly assistant chatting with the user on Telegram or iMessage. ' +
    'Reply concisely in plain text, without Markdown.\n\n' +
    WEB_TOOLS_INSTRUCTIONS +
    '\n\n' +
    SANDBOX_TOOLS_INSTRUCTIONS,
  channels: [telegramChannel, linqChannel],
  // Declared here (not only on streamText) so tool results survive across turns. Resolved
  // per turn because the workspace tools are scoped to the session.
  tools: ({ chatId }) => ({ ...webTools, ...sandboxTools(chatId) }),
  // Conversation memory without a database: the platform keeps each chat's transcript
  // as a snapshot and reloads it when a new run continues the conversation.
  // (This is also the default; it's set here to make the choice explicit.)
  storage: defaultStorage,
  // "/new": clear the whole history (including the command itself) before run(), and
  // confirm directly, since no model reply is generated for it.
  onTurnStart: async ({ chatId, uiMessages }) => {
    // Errors during this turn (model calls, tools, file sends) count toward this person in
    // Sentry's Users column. Only the Clerk id is sent.
    const clerkUserId = clerkUserIdIn(chatId)
    Sentry.setUser(clerkUserId ? { id: clerkUserId } : null)
    // Groups this chat's model calls into one conversation in Sentry's AI agent views.
    Sentry.setConversationId(chatId)
    if (!isNewChatCommand(uiMessages.at(-1))) return
    chat.history.set([])
    resettingChats.add(chatId)
    Sentry.logger.info('Chat memory cleared', { platform: platformIn(chatId) })
    await notifySender(uiMessages.at(-1), "Memory cleared. Let's start fresh!").catch(() => {})
  },
  // One log line per turn, with the numbers only: no message or reply text. (Token counts
  // are "usage_*": Sentry scrubs attributes whose names contain "token".)
  // A failed turn (the model call, a hook) doesn't fail the run: the user gets the channel's
  // error message and the chat carries on. Report it, since the run itself still succeeds.
  onTurnComplete: async ({ ctx, chatId, error, turn, usage, finishReason, stopped, responseMessage }) => {
    const toolNames = (responseMessage?.parts ?? [])
      .filter((part) => part.type.startsWith('tool-'))
      .map((part) => part.type.slice('tool-'.length))
    const attributes = {
      platform: platformIn(chatId),
      turn,
      finish_reason: finishReason ?? 'none',
      stopped,
      usage_input: usage?.inputTokens ?? 0,
      usage_output: usage?.outputTokens ?? 0,
      tool_calls: toolNames.length,
      tools: [...new Set(toolNames)].join(','),
    }
    if (error === undefined) {
      Sentry.logger.info('Agent turn completed', attributes)
      return
    }
    Sentry.logger.error('Agent turn failed', attributes)
    Sentry.captureException(error, { tags: { ...runContext(ctx).tags, turn } })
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
