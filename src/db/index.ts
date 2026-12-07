import { drizzle } from 'drizzle-orm/node-postgres'
import { Pool } from 'pg'
import * as schema from './schema.js'

// Pooled Neon connection (DATABASE_URL, "-pooler" host) for app and agent queries.
// Migrations use the direct connection instead; see drizzle.config.ts.
const pool = new Pool({ connectionString: process.env.DATABASE_URL })

// Neon closes idle connections when the database scales to zero. Without a listener,
// that error on an idle client would crash the process; the pool reconnects on next use.
pool.on('error', (err) => console.error(`Postgres pool error: ${err.message}`))

export const db = drizzle({ client: pool, schema })
