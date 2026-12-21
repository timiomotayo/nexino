// Telegram Bot API helpers, used by the webhook route, the link task, the agent's channel and
// its tools.
// Never log request URLs here: they contain the bot token.

const TELEGRAM_API = 'https://api.telegram.org'

// Bots can download files up to 20 MB with getFile, and send files up to 50 MB.
export const TELEGRAM_MAX_DOWNLOAD_BYTES = 20 * 1024 * 1024
export const TELEGRAM_MAX_UPLOAD_BYTES = 50 * 1024 * 1024

function botToken() {
  const token = process.env.TELEGRAM_BOT_TOKEN
  if (!token) throw new Error('TELEGRAM_BOT_TOKEN is not set')
  return token
}

async function parseResult<T>(method: string, res: Response) {
  const result = (await res.json()) as { ok: boolean; result?: T; description?: string }
  if (!result.ok) throw new Error(`Telegram ${method} failed: ${result.description}`)
  return result.result as T
}

export async function callTelegram<T>(method: string, body: Record<string, unknown>) {
  const res = await fetch(`${TELEGRAM_API}/bot${botToken()}/${method}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  return parseResult<T>(method, res)
}

// Downloads a file the user sent, by its file_id.
export async function downloadTelegramFile(fileId: string) {
  const file = await callTelegram<{ file_path?: string; file_size?: number }>('getFile', {
    file_id: fileId,
  })
  if (!file.file_path) throw new Error('Telegram returned no file path (the file may be over 20 MB)')
  const res = await fetch(`${TELEGRAM_API}/file/bot${botToken()}/${file.file_path}`)
  if (!res.ok) throw new Error(`Telegram file download failed with HTTP ${res.status}`)
  return new Uint8Array(await res.arrayBuffer())
}

export async function sendTelegramDocument(
  chatId: number,
  file: { data: Uint8Array; filename: string; caption?: string },
) {
  const form = new FormData()
  form.append('chat_id', String(chatId))
  // Copy into a plain ArrayBuffer-backed array, which Blob requires.
  form.append('document', new Blob([new Uint8Array(file.data)]), file.filename)
  if (file.caption) form.append('caption', file.caption.slice(0, 1024))
  const res = await fetch(`${TELEGRAM_API}/bot${botToken()}/sendDocument`, { method: 'POST', body: form })
  return parseResult<{ message_id: number }>('sendDocument', res)
}
