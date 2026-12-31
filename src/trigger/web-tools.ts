import * as Sentry from '@sentry/node'
import Firecrawl, { type SearchResultWeb } from '@mendable/firecrawl-js'
import { tool } from 'ai'
import { z } from 'zod'

// Live web tools for the Telegram agent, backed by Firecrawl (web search, page reading)
// and its Alexandria catalogue (ready-made data tools for sites like Amazon, Zillow, Resy).
// Tool names and descriptions stay brand-neutral: users never see "Firecrawl" or "Alexandria".

// Caps what a single tool result adds to the model's context (and the OpenAI bill).
const MAX_RESULT_CHARS = 12_000

let client: Firecrawl | undefined
function firecrawl() {
  const apiKey = process.env.FIRECRAWL_API_KEY
  if (!apiKey) throw new Error('FIRECRAWL_API_KEY is not set in this Trigger.dev environment')
  client ??= new Firecrawl({ apiKey })
  return client
}

function truncate(value: unknown) {
  const text = typeof value === 'string' ? value : JSON.stringify(value)
  return text.length > MAX_RESULT_CHARS
    ? `${text.slice(0, MAX_RESULT_CHARS)}\n[truncated: ${text.length - MAX_RESULT_CHARS} more characters]`
    : text
}

// Tool errors go back to the model (so it can retry or explain), never to the user verbatim.
// Sentry gets the tool name and error type only: the message can repeat the query or URL.
async function safely(tool: string, run: () => Promise<unknown>) {
  try {
    return truncate(await run())
  } catch (err) {
    Sentry.logger.warn('Tool failed', { tool, error_type: (err as Error)?.name ?? typeof err })
    return `Error: ${(err as Error).message}`
  }
}

export const webTools = {
  webSearch: tool({
    description:
      'Search the live web. Returns matching pages (title, url, snippet) and, when available, ' +
      'live data sources that can return structured, up-to-date records (prices, listings, ' +
      'availability, reviews, ratings, odds, filings...). Use for anything current, local, ' +
      'priced, or that you are not sure about.',
    inputSchema: z.object({
      query: z
        .string()
        .describe("The user's need as a natural search query; keep their location, budget, dates and size."),
      limit: z.number().int().min(1).max(5).optional().describe('Number of web pages to return (default 5).'),
    }),
    execute: ({ query, limit }) =>
      safely('webSearch', async () => {
        const data = await firecrawl().search(query, { limit: limit ?? 5, toolDetail: 'full' })
        return {
          // Without scrape options, web results are plain search hits.
          pages: ((data.web ?? []) as SearchResultWeb[]).map((page) => ({
            title: page.title,
            url: page.url,
            snippet: page.description,
          })),
          // Contracts for getLiveData, without the bulky recorded examples.
          dataSources: (data.tools ?? []).map((t) => ({
            source: t.provider,
            capability: t.capability,
            description: t.description,
            inputs: (t.options ?? []).map((o) => ({
              name: o.name,
              type: o.type,
              required: o.required ?? false,
              default: o.default,
              enum: o.enum,
              about: o.about,
            })),
            requiresOneOf: t.requiresOneOf,
          })),
        }
      }),
  }),

  readPage: tool({
    description:
      'Read the content of a web page as text. Use for a URL the user shared or a page from ' +
      'webSearch whose snippet is not enough.',
    inputSchema: z.object({ url: z.string().url() }),
    execute: ({ url }) =>
      safely('readPage', async () => {
        const doc = await firecrawl().scrape(url, { formats: ['markdown'], onlyMainContent: true })
        return doc.markdown ?? ''
      }),
  }),

  getLiveData: tool({
    description:
      'Fetch structured live data from a data source that webSearch returned. Pass its ' +
      '`source` and `capability` exactly, and inputs matching its `inputs` list ' +
      '(all required ones, and at least one from each requiresOneOf group). Never invent IDs: ' +
      'get them from an earlier result.',
    inputSchema: z.object({
      source: z.string().describe('The `source` value from webSearch.'),
      capability: z.string().describe('The `capability` value from webSearch.'),
      inputs: z.record(z.string(), z.unknown()).describe('Inputs for that capability.'),
    }),
    execute: ({ source, capability, inputs }) =>
      safely('getLiveData', async () => {
        const res = await firecrawl().scrape({
          alexandria: { provider: source, capability, options: inputs },
        })
        const result = res.alexandria[0]
        if (!result) return 'Error: no result'
        if (result.error) return `Error: ${result.error.message}`
        return result.data
      }),
  }),
}

// Agent instructions for when and how to use the tools above.
export const WEB_TOOLS_INSTRUCTIONS = `
You can look things up live with your tools. Use them whenever the answer depends on current or
real-world data you can't know for sure, for example:
- Prices and deals: where something is cheapest, whether a sale is real, resale value (sneakers,
  records, used cars), ticket prices, crypto yields.
- Money: stock analyst ratings, insider trades, company revenue and profit, prediction market odds.
- Local and going out: restaurant tables, gym or yoga classes with spots, apartments, homes for
  sale, flood zones, contractor ratings, recent earthquakes, reviews of local businesses.
- Travel: flights, hotels, campsites for given dates.
- Work and business: new job postings, startups that raised money, company briefs, competitor
  ads and complaints, local business leads, software reviews and pricing.
- Media and tech: what to watch, trending TikToks or creators, app comparisons, trending or
  best-value AI models.
- Laws and rules that the user names a place for, news, and anything after your training data.
Don't use tools for general knowledge, opinions, writing, maths or casual chat.

How to look things up:
1. Call webSearch with the user's need, keeping their location, dates, budget and other details.
2. If a returned data source fits, call getLiveData with exactly the inputs it lists. Prefer it
   over reading pages: it returns structured live data. Use IDs (like ASINs or SKUs) only from
   earlier results.
3. Otherwise use the page snippets, or readPage for the most relevant page.
4. Keep it to a few calls. If a step fails, try another route once, then answer with what you have.
If you need a detail you can't guess (like the city), ask the user first instead of searching.

How to answer:
- Lead with the answer: the key numbers, names and times, best options first.
- Include a link for each item or source, as a plain URL.
- Say when data was missing or partial. Never invent prices, availability or links.
- Never mention your tools or their providers (no "Firecrawl", "Alexandria", "webSearch",
  "getLiveData", "data source"). Just say you checked or looked it up.
`.trim()
