import * as Sentry from '@sentry/node'
import { Daytona, type DaytonaV0Client } from '@daytona/sdk'
import { tool } from 'ai'
import { z } from 'zod'
import { downloadUserFile } from '../messaging/index.js'
import { platformIn } from '../observability/run-context.js'

// A per-chat Daytona sandbox (an isolated Linux computer) where the agent works on files:
// it loads what the user sent, runs commands and scripts, and shares results back.

type Sandbox = Awaited<ReturnType<DaytonaV0Client['get']>>

const HOME = '/home/daytona'
// Keeps one tool result from flooding the model's context.
const MAX_OUTPUT_CHARS = 8000
// The sandbox stops after this many idle minutes and is deleted as soon as it stops
// (autoDeleteInterval 0), so an abandoned chat never leaves a sandbox running.
const IDLE_STOP_MINUTES = 15
// Largest file shareFile sends; Telegram's bot upload limit, and well within iMessage's.
const MAX_SHARE_BYTES = 50 * 1024 * 1024

let client: Daytona | undefined
function daytona() {
  if (!process.env.DAYTONA_API_KEY) {
    throw new Error('DAYTONA_API_KEY is not set in this Trigger.dev environment')
  }
  client ??= new Daytona()
  return client.v0
}

// One sandbox per chat, reused across tool calls and turns while this worker is alive.
const sandboxes = new Map<string, Promise<Sandbox>>()

function createSandbox(chatId: string) {
  return daytona().create({
    language: 'python',
    autoStopInterval: IDLE_STOP_MINUTES,
    autoDeleteInterval: 0,
    labels: { app: 'nexino', chat: chatId },
  })
}

// The cached sandbox if it is still running; undefined if it stopped, was deleted after
// idling, or its creation failed.
async function liveSandbox(chatId: string) {
  const cached = sandboxes.get(chatId)
  if (!cached) return undefined
  try {
    const sandbox = await cached
    await sandbox.refreshData()
    if (sandbox.state === 'started') return sandbox
  } catch {
    // Deleted or never created: fall through and replace it.
  }
  sandboxes.delete(chatId)
  return undefined
}

// Runs `work` in the chat's sandbox, starting one if needed. `fresh` is true when an
// earlier sandbox had to be replaced, since its files are gone. Errors from `work`
// itself are passed through; they never discard the sandbox.
async function withSandbox<T>(chatId: string, work: (sandbox: Sandbox) => Promise<T>) {
  const hadSandbox = sandboxes.has(chatId)
  let sandbox = await liveSandbox(chatId)
  const fresh = hadSandbox && !sandbox
  if (!sandbox) {
    const created = createSandbox(chatId)
    sandboxes.set(chatId, created)
    try {
      sandbox = await created
    } catch (err) {
      sandboxes.delete(chatId)
      throw err
    }
    Sentry.logger.info('Workspace started', { platform: platformIn(chatId), replaced: fresh })
  }
  return { result: await work(sandbox), fresh }
}

const RESET_NOTE = 'Note: the workspace was reset, so files from earlier steps are gone.'

function truncate(text: string) {
  return text.length > MAX_OUTPUT_CHARS
    ? `${text.slice(0, MAX_OUTPUT_CHARS)}\n[truncated: ${text.length - MAX_OUTPUT_CHARS} more characters]`
    : text
}

// The message goes back to the model only. Sentry gets the tool name and error type: the
// message can repeat file names or command output.
function errorResult(tool: string, err: unknown) {
  Sentry.logger.warn('Tool failed', { tool, error_type: (err as Error)?.name ?? typeof err })
  return { ok: false as const, error: (err as Error).message }
}

// What shareFile returns; the chat channel reads it from the reply and sends the file.
export type SharedFile = { ok: true; sandboxId: string; path: string; filename: string; caption?: string }

export function sandboxTools(chatId: string) {
  return {
    loadFile: tool({
      description:
        'Copy a file the user sent in this chat into your workspace, so you can process it ' +
        'with runCommand. Use the file ref from the attachment note in their message.',
      inputSchema: z.object({
        fileRef: z.string().describe('The file ref from the attachment note, e.g. "telegram:AbC123".'),
        filename: z.string().describe('File name to save as, e.g. "contract.pdf".'),
      }),
      execute: async ({ fileRef, filename }) => {
        try {
          const data = await downloadUserFile(fileRef)
          // Keep only the base name so a path in `filename` can't escape files/.
          const path = `${HOME}/files/${filename.split(/[\\/]/).pop() || 'file'}`
          const { fresh } = await withSandbox(chatId, (sandbox) =>
            sandbox.fs.uploadFile(Buffer.from(data), path),
          )
          return { ok: true, path, bytes: data.byteLength, ...(fresh && { note: RESET_NOTE }) }
        } catch (err) {
          return errorResult('loadFile', err)
        }
      },
    }),

    runCommand: tool({
      description:
        `Run a shell command in your workspace (Linux, working directory ${HOME}). Python 3 ` +
        'with pip, Node.js and common CLI tools are available; install what you need, e.g. ' +
        '"pip install pypdf reportlab". Returns the exit code and combined output.',
      inputSchema: z.object({
        command: z.string(),
        timeoutSeconds: z.number().int().min(1).max(600).optional().describe('Default 120.'),
      }),
      execute: async ({ command, timeoutSeconds }) => {
        try {
          const { result, fresh } = await withSandbox(chatId, (sandbox) =>
            sandbox.process.executeCommand(command, HOME, undefined, timeoutSeconds ?? 120),
          )
          return {
            exitCode: result.exitCode,
            output: truncate(result.result),
            ...(fresh && { note: RESET_NOTE }),
          }
        } catch (err) {
          return errorResult('runCommand', err)
        }
      },
    }),

    writeFile: tool({
      description:
        'Write a text file (such as a script) in your workspace. Relative paths are inside ' +
        `${HOME}. Prefer this over shell heredocs for multi-line files.`,
      inputSchema: z.object({ path: z.string(), content: z.string() }),
      execute: async ({ path, content }) => {
        try {
          const { fresh } = await withSandbox(chatId, (sandbox) =>
            sandbox.fs.uploadFile(Buffer.from(content), path),
          )
          return { ok: true, path, ...(fresh && { note: RESET_NOTE }) }
        } catch (err) {
          return errorResult('writeFile', err)
        }
      },
    }),

    shareFile: tool({
      description:
        'Send a file from your workspace to the user in this chat. It is delivered right ' +
        'after your reply. Use it for every file the user should receive.',
      inputSchema: z.object({
        path: z.string().describe(`Path in the workspace, e.g. "${HOME}/output/signed.pdf".`),
        filename: z.string().optional().describe('Name the user sees; defaults to the file name.'),
        caption: z.string().optional().describe('Short caption shown under the file.'),
      }),
      execute: async ({ path, filename, caption }): Promise<SharedFile | { ok: false; error: string }> => {
        try {
          const { result: sandbox } = await withSandbox(chatId, async (sandbox) => {
            const info = await sandbox.fs.getFileDetails(path)
            if (info.isDir) throw new Error(`${path} is a folder; share a file (zip it first)`)
            if (info.size > MAX_SHARE_BYTES) throw new Error('File is over the 50 MB send limit')
            return sandbox
          })
          return {
            ok: true,
            sandboxId: sandbox.id,
            path,
            filename: filename || path.split('/').pop() || 'file',
            ...(caption && { caption }),
          }
        } catch (err) {
          return errorResult('shareFile', err)
        }
      },
    }),
  }
}

// Reads a shared file back out of its sandbox, for the channel to send to the user.
export async function readSharedFile(file: SharedFile) {
  const sandbox = await daytona().get(file.sandboxId)
  return new Uint8Array(await sandbox.fs.downloadFile(file.path))
}

export const SANDBOX_TOOLS_INSTRUCTIONS = `
You have a private workspace computer (Linux, Python, Node.js) for working with files.
- Files the user sends appear in their message as an attachment note with a file ref. PDFs and
  images are also shown to you directly, so you can read them without the workspace.
- To change, convert, analyse or create files: loadFile, then runCommand (install any
  libraries you need with pip or npm) and writeFile for scripts. Save results in output/.
- Do exactly what the user asked, and nothing more. Don't add labels, watermarks, disclaimers
  or other content to their files unless they ask for it.
- When filling in a blank (a line, underscores or a box), write on top of it and keep the blank
  visible, as a person would with a pen. Never remove or cover existing content in their file.
- To give the user a file, call shareFile; it is sent right after your reply. Never claim you sent
  a file unless shareFile succeeded.
- The workspace is temporary: it is deleted after ${IDLE_STOP_MINUTES} idle minutes. If a result
  says it was reset, load the user's files again.
`.trim()
