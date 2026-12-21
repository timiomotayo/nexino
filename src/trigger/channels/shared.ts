import type { UIMessage } from 'ai'
import { downloadUserFile, fileRef, type Platform } from '../../messaging/index.js'
import { sendLinqTextTo } from '../../messaging/linq.js'
import { callTelegram } from '../../messaging/telegram.js'
import type { SharedFile } from '../sandbox-tools.js'

// Pieces every chat channel of the agent shares: turning a platform message into a turn
// for the model, fetching the files in it, and collecting the files to send back.

// File types the model can read directly. Others are still described in the message, and
// the agent can open them in its workspace.
const MODEL_READABLE_TYPES = new Set(['application/pdf', 'image/jpeg', 'image/png', 'image/webp', 'image/gif'])

// File parts in the transcript point here instead of at the platform's real file URL, which
// can carry credentials (Telegram's contains the bot token). Each channel's download() turns
// URLs for its platform back into the file.
const FILE_URL_PREFIX = 'https://files.nexino.invalid/'

export type InboundAttachment = {
  platform: Platform
  // The file's id on the platform.
  id: string
  filename: string
  mediaType: string
  size?: number
  // Why the agent can't open it, if it can't (too large for the platform, for example).
  unavailable?: string
}

// A text message passes through as text. A message with files becomes a user message with
// a note per file the agent can act on (name, type, file ref) and, for PDFs and images, the
// file itself for the model to read.
export function toInbound(messageId: string, text: string, attachments: InboundAttachment[]): string | UIMessage {
  if (attachments.length === 0) return text

  const parts: UIMessage['parts'] = []
  const notes = attachments.map((file) => {
    const sizeLabel = file.size !== undefined ? `, ${Math.ceil(file.size / 1024)} KB` : ''
    const ref = fileRef(file.platform, file.id)
    if (MODEL_READABLE_TYPES.has(file.mediaType) && !file.unavailable) {
      parts.push({
        type: 'file',
        mediaType: file.mediaType,
        filename: file.filename,
        url: FILE_URL_PREFIX + encodeURIComponent(ref),
      })
    }
    return (
      `[Attachment: ${file.filename} (${file.mediaType}${sizeLabel}), file ref: ${ref}]` +
      (file.unavailable ? ` ${file.unavailable}` : '')
    )
  })
  const note = notes.join('\n')
  parts.unshift({ type: 'text', text: text ? `${text}\n\n${note}` : note })
  return { id: messageId, role: 'user', parts }
}

// A channel's download(): fetches the files of its own platform in the conversation for the
// model, and leaves the rest (null) to their channel.
export function downloaderFor(platform: Platform) {
  return async (url: URL) => {
    if (!url.href.startsWith(FILE_URL_PREFIX)) return null
    const ref = decodeURIComponent(url.href.slice(FILE_URL_PREFIX.length))
    if (!ref.startsWith(`${platform}:`)) return null
    return { data: await downloadUserFile(ref) }
  }
}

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

// A channel's outbound(): the reply text plus any files the agent shared.
export function replyWithFiles(reply: { text: string; message: UIMessage }) {
  const files = sharedFilesOf(reply.message)
  return reply.text || files.length > 0 ? { text: reply.text, files } : null
}

// Sends a message to the person behind a channel-delivered user message, outside a reply
// (the "/new" confirmation). The runtime stamps each such message with the channel's id and
// the externalUserId its inbound() returned: the Telegram user id (which is also their
// private chat's id), or the handle they iMessage from.
export async function notifySender(message: UIMessage | undefined, text: string) {
  const meta = message?.metadata as { connectorId?: string; externalUserId?: string } | undefined
  if (!meta?.externalUserId) return
  switch (meta.connectorId) {
    case 'telegram':
      await callTelegram('sendMessage', { chat_id: Number(meta.externalUserId), text })
      return
    case 'linq':
      await sendLinqTextTo(meta.externalUserId, text)
      return
  }
}
