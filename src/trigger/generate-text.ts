import { openai } from '@ai-sdk/openai'
import { logger, task } from '@trigger.dev/sdk'
import { generateText } from 'ai'

// Temporary: backs the public GET /test/ai route. Remove together with src/test-ai.ts.
export const generateTextTask = task({
  id: 'generate-text',
  maxDuration: 60,
  run: async (payload: { prompt: string }) => {
    const { text, usage } = await generateText({
      model: openai(process.env.OPENAI_MODEL || 'gpt-5.4-nano'),
      instructions: 'Reply concisely in plain text, without Markdown.',
      prompt: payload.prompt,
    })

    logger.info('Generated text', { usage })

    return { text }
  },
})
