import { integer, pgTable, text, timestamp, uniqueIndex } from 'drizzle-orm/pg-core'

// Links a user's account on a chat platform (Telegram) to their Clerk user, so the bot
// can tell who it's talking to and only serve linked users.
export const channelIdentifiers = pgTable(
  'channel_identifiers',
  {
    id: integer('id').primaryKey().generatedAlwaysAsIdentity(),
    // Typed as a union so adding a platform is a code change; only Telegram for now.
    platform: text('platform', { enum: ['telegram'] }).notNull(),
    // The user's id on that platform. Text, since platforms use different id formats.
    externalUserId: text('external_user_id').notNull(),
    clerkUserId: text('clerk_user_id').notNull(),
    linkedAt: timestamp('linked_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    // The lookup on every incoming message. Unique: one platform account links to one Clerk user.
    uniqueIndex('channel_identifiers_platform_external_user_id_idx').on(
      table.platform,
      table.externalUserId,
    ),
  ],
)

export type ChannelIdentifier = typeof channelIdentifiers.$inferSelect
export type NewChannelIdentifier = typeof channelIdentifiers.$inferInsert
