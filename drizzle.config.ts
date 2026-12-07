import { existsSync } from 'node:fs'
import { defineConfig } from 'drizzle-kit'

// drizzle-kit doesn't read .env itself.
if (existsSync('.env')) process.loadEnvFile()

if (!process.env.DATABASE_URL_UNPOOLED) {
  throw new Error('DATABASE_URL_UNPOOLED is not set')
}

export default defineConfig({
  schema: './src/db/schema.ts',
  dialect: 'postgresql',
  // Schema changes are applied with `drizzle-kit push` (no migration files). They need the
  // direct connection: the pooled one (PgBouncer) can't hold the session state they rely on.
  dbCredentials: { url: process.env.DATABASE_URL_UNPOOLED },
})
