## Hono CLI

Run `npx hono --help` first, and use the CLI instead of a dev server.

## Railway environment variables

Never copy the local `TRIGGER_SECRET_KEY` to Railway. The value in `.env` is a development key (`tr_dev_...`) and must not reach production.

- When syncing environment variables from `.env` to Railway (for example with the Railway skill), exclude `TRIGGER_SECRET_KEY`: don't set, overwrite, or delete it on Railway, and don't report it as out of sync.
- Railway's `TRIGGER_SECRET_KEY` is a production key (`tr_prod_...`) that the user manages separately. Change it only when the user explicitly asks to change that variable on Railway.

## Database schema changes

Don't use migrations. Apply schema changes with Drizzle's push instead: edit `src/db/schema.ts`, then run `npm run db:push` (`drizzle-kit push`).

- Don't run `drizzle-kit generate` or `drizzle-kit migrate`, and don't add migration files.
- Push uses `DATABASE_URL_UNPOOLED` (the direct connection), set in `drizzle.config.ts`.
- Review the changes push prints before confirming, especially ones that drop columns or tables.

<!-- TRIGGER.DEV SKILLS START -->
## Trigger.dev agent skills

This project has Trigger.dev agent skills installed in `.agents/skills/`. Before writing or changing Trigger.dev code (background tasks, scheduled tasks, realtime, or chat.agent AI agents), load the most relevant skill: `trigger-authoring-chat-agent`, `trigger-authoring-tasks`, `trigger-chat-agent-advanced`, `trigger-cost-savings`, `trigger-getting-started`, `trigger-realtime-and-frontend`.
<!-- TRIGGER.DEV SKILLS END -->
