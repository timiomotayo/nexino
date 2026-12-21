import type { Platform } from '../db/schema.js'
import { downloadLinqAttachment, sendLinqText } from './linq.js'
import { callTelegram, downloadTelegramFile } from './telegram.js'

// Platform-neutral messaging for code that isn't tied to one channel (the webhook gate,
// the link task, the agent's tools). Adding a platform means adding a case to each function.

export type { Platform }

// Where to send a message: the chat id on that platform (Telegram's numeric chat id as a
// string, or Linq's chat UUID).
export type ChatTarget = { platform: Platform; chatId: string }

// Whether messages can carry a tappable button. iMessage can't, so links go in the text.
export function supportsButtons(platform: Platform) {
  return platform === 'telegram'
}

export async function sendNotice(
  { platform, chatId }: ChatTarget,
  text: string,
  button?: { text: string; url: string },
) {
  switch (platform) {
    case 'telegram':
      await callTelegram('sendMessage', {
        chat_id: Number(chatId),
        text,
        ...(button && { reply_markup: { inline_keyboard: [[button]] } }),
      })
      return
    case 'linq':
      await sendLinqText(chatId, text)
      return
  }
}

// A reference to a file a user sent, as "<platform>:<platform file id>". It appears in the
// attachment note the agent sees, and its loadFile tool passes it back here.
export function fileRef(platform: Platform, id: string) {
  return `${platform}:${id}`
}

export async function downloadUserFile(ref: string) {
  const separator = ref.indexOf(':')
  const platform = ref.slice(0, separator)
  const id = ref.slice(separator + 1)
  if (!id) throw new Error(`Not a file reference: ${ref}`)
  switch (platform) {
    case 'telegram':
      return downloadTelegramFile(id)
    case 'linq':
      return downloadLinqAttachment(id)
    default:
      throw new Error(`Unknown platform in file reference: ${ref}`)
  }
}
