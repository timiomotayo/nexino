import Linq from '@linqapp/sdk'

// Linq API helpers for iMessage, used by the webhook route, the link task, the agent's channel
// and its tools. Auth comes from LINQ_API_V3_API_KEY.
// Docs: https://docs.linqapp.com/channel/imessage

// Pre-uploaded attachments can be up to 100 MB; keep to the same 50 MB cap as Telegram so
// the agent's file limits are the same on every channel.
export const LINQ_MAX_UPLOAD_BYTES = 50 * 1024 * 1024

let client: Linq | undefined
export function linq() {
  if (!process.env.LINQ_API_V3_API_KEY) throw new Error('LINQ_API_V3_API_KEY is not set')
  client ??= new Linq()
  return client
}

// Only the fields this app reads from a message.received event (webhook_version 2026-02-03).
// Full shape: https://docs.linqapp.com/channel/imessage/guides/webhooks/events
export type LinqMediaPart = {
  type: 'media'
  id: string
  filename: string
  mime_type: string
  size_bytes: number
}
export type LinqMessageEvent = {
  event_id: string
  event_type: string
  data?: {
    id: string
    direction: 'inbound' | 'outbound'
    chat: { id: string; is_group: boolean }
    sender_handle: { handle: string; is_me?: boolean | null }
    parts: ({ type: 'text'; value: string } | LinqMediaPart | { type: string })[]
  }
}

// Linq's own opt-out keywords. Linq blocks every send to someone who texts one, so the app
// must not answer them. https://docs.linqapp.com/channel/imessage/guides/opt-outs
const OPT_OUT_KEYWORDS = new Set(['STOP', 'UNSUBSCRIBE', 'OPTOUT', 'CANCEL', 'END', 'QUIT'])
export function isLinqOptOut(text: string) {
  const trimmed = text.trim()
  return OPT_OUT_KEYWORDS.has(trimmed) || /^opt[\s-]?out$/i.test(trimmed)
}

export function linqTextOf(event: LinqMessageEvent) {
  return (event.data?.parts ?? [])
    .map((part) => (part.type === 'text' ? (part as { value: string }).value : ''))
    .filter(Boolean)
    .join('\n')
}

export function linqMediaOf(event: LinqMessageEvent) {
  return (event.data?.parts ?? []).filter((part): part is LinqMediaPart => part.type === 'media')
}

export async function sendLinqText(chatId: string, text: string) {
  const sent = await linq().chats.messages.send(chatId, {
    message: { parts: [{ type: 'text', value: text }] },
  })
  return sent.message.id
}

// Sends to a person by their handle, when the chat id isn't at hand. Linq reuses the
// existing one-to-one chat with them.
export async function sendLinqTextTo(handle: string, text: string) {
  await linq().messages.create({ to: [handle], message: { parts: [{ type: 'text', value: text }] } })
}

// Uploads a file as a Linq attachment, then sends it into the chat.
export async function sendLinqFile(chatId: string, file: { data: Uint8Array; filename: string }) {
  const upload = await linq().attachments.create({
    filename: file.filename,
    content_type: contentTypeOf(file.filename),
    size_bytes: file.data.byteLength,
  })
  const res = await fetch(upload.upload_url, {
    method: upload.http_method,
    headers: upload.required_headers,
    body: new Uint8Array(file.data),
  })
  if (!res.ok) throw new Error(`Linq attachment upload failed with HTTP ${res.status}`)
  const sent = await linq().chats.messages.send(chatId, {
    message: { parts: [{ type: 'media', attachment_id: upload.attachment_id }] },
  })
  return sent.message.id
}

// Shows "typing..." for about 90 seconds, or until the next message is sent.
export async function startLinqTyping(chatId: string) {
  await linq().chats.typing.start(chatId)
}

// Downloads a file the user sent, by its attachment id.
export async function downloadLinqAttachment(attachmentId: string) {
  const attachment = await linq().attachments.retrieve(attachmentId)
  if (!attachment.download_url) throw new Error('Linq returned no download URL for this attachment')
  const res = await fetch(attachment.download_url)
  if (!res.ok) throw new Error(`Linq attachment download failed with HTTP ${res.status}`)
  return new Uint8Array(await res.arrayBuffer())
}

// Linq needs a content type for every upload; derive it from the file extension. Only types
// Linq accepts are listed.
type LinqContentType = Parameters<Linq['attachments']['create']>[0]['content_type']
const CONTENT_TYPES: Record<string, LinqContentType> = {
  pdf: 'application/pdf',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  heic: 'image/heic',
  svg: 'image/svg+xml',
  txt: 'text/plain',
  md: 'text/markdown',
  csv: 'text/csv',
  rtf: 'text/rtf',
  html: 'text/html',
  json: 'application/json',
  xml: 'text/xml',
  ics: 'text/calendar',
  vcf: 'text/vcard',
  zip: 'application/zip',
  gz: 'application/x-gzip',
  epub: 'application/epub+zip',
  mp3: 'audio/mpeg',
  m4a: 'audio/mp4',
  wav: 'audio/x-wav',
  aac: 'audio/aac',
  mp4: 'video/mp4',
  mov: 'video/quicktime',
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  ppt: 'application/vnd.ms-powerpoint',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
}
function contentTypeOf(filename: string) {
  const ext = filename.split('.').pop()?.toLowerCase() ?? ''
  const type = CONTENT_TYPES[ext]
  if (!type) throw new Error(`iMessage can't send .${ext} files; convert it (e.g. to PDF or ZIP) first`)
  return type
}
