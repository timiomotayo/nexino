import { integer, pgTable, text, timestamp, uniqueIndex } from 'drizzle-orm/pg-core'

// The chat platforms the bot runs on: Telegram, and iMessage through Linq.
export const PLATFORMS = ['telegram', 'linq'] as const
export type Platform = (typeof PLATFORMS)[number]

// Links a user's account on a chat platform to their Clerk user, so the bot can tell who
// it's talking to and only serve linked users.
export const channelIdentifiers = pgTable(
  'channel_identifiers',
  {
    id: integer('id').primaryKey().generatedAlwaysAsIdentity(),
    // Typed as a union so adding a platform is a code change.
    platform: text('platform', { enum: PLATFORMS }).notNull(),
    // The user's id on that platform: their Telegram user id, or for Linq the phone number
    // (or Apple ID email) they text from. Text, since platforms use different id formats.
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
