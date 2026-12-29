import {
  pgTable,
  text,
  timestamp,
  boolean,
  integer,
  json,
  uuid,
  unique,
  index,
} from 'drizzle-orm/pg-core';
import { relations } from 'drizzle-orm';

/**
 * Better Auth core tables (required by the Drizzle adapter).
 * See: https://www.better-auth.com/docs/concepts/database#core-schema
 */
export const user = pgTable('user', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  email: text('email').notNull().unique(),
  emailVerified: boolean('email_verified').notNull().default(false),
  image: text('image'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const session = pgTable('session', {
  id: text('id').primaryKey(),
  userId: text('user_id')
    .notNull()
    .references(() => user.id, { onDelete: 'cascade' }),
  token: text('token').notNull().unique(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  ipAddress: text('ip_address'),
  userAgent: text('user_agent'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const account = pgTable('account', {
  id: text('id').primaryKey(),
  userId: text('user_id')
    .notNull()
    .references(() => user.id, { onDelete: 'cascade' }),
  accountId: text('account_id').notNull(),
  providerId: text('provider_id').notNull(),
  accessToken: text('access_token'),
  refreshToken: text('refresh_token'),
  accessTokenExpiresAt: timestamp('access_token_expires_at', { withTimezone: true }),
  refreshTokenExpiresAt: timestamp('refresh_token_expires_at', { withTimezone: true }),
  scope: text('scope'),
  idToken: text('id_token'),
  password: text('password'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const verification = pgTable('verification', {
  id: text('id').primaryKey(),
  identifier: text('identifier').notNull(),
  value: text('value').notNull(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

// User profiles - our extension of neon_auth users
export const userProfiles = pgTable('user_profiles', {
  id: text('id')
    .primaryKey()
    .references(() => user.id, { onDelete: 'cascade' }),
  stripeCustomerId: text('stripe_customer_id'),
  locale: text('locale'), // 'en' | 'es' | null — null means no preference set
  // Marketing email opt-out. null = subscribed; timestamp = when they unsubscribed.
  marketingUnsubscribedAt: timestamp('marketing_unsubscribed_at', { withTimezone: true }),
  // Opaque per-user token used in unsubscribe links (no auth needed to act on it).
  unsubscribeToken: text('unsubscribe_token').unique(),
  // When OpenAI blocked this user's safety_identifier. The block is permanent
  // on OpenAI's side, so no AI call is made for them once this is set.
  openaiBlockedAt: timestamp('openai_blocked_at', { withTimezone: true }),
  // When the admin banned this user. null = not banned. A banned user can't
  // sign in, has no sessions, and gets no generation jobs. See lib/user-ban.ts.
  bannedAt: timestamp('banned_at', { withTimezone: true }),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

import type { BoardStyleOptions, PhotoMode } from '@/lib/themes/presets';
import type { ImageCategory } from '@/lib/image-category';
export type { BoardStyleOptions } from '@/lib/themes/presets';

// Crop rectangle in pixels of the stored (downscaled) original image.
export interface CropData {
  x: number;
  y: number;
  width: number;
  height: number;
}

// Generation limits
export const IMAGE_GENERATION_LIMIT_FREE = 4;
export const IMAGE_GENERATION_LIMIT_PAID = 100;
// Redos allowed on a paid board past IMAGE_GENERATION_LIMIT_PAID. New photos stop
// at that limit, so a paid board can't be emptied and reused for a second set.
export const EXTRA_REILLUSTRATIONS_PAID = 50;

// Per-board override (set by an admin) wins over the free/paid default.
export function getGenerationLimit(board: {
  isUnlocked: boolean;
  generationLimitOverride: number | null;
}): number {
  return (
    board.generationLimitOverride ??
    (board.isUnlocked ? IMAGE_GENERATION_LIMIT_PAID : IMAGE_GENERATION_LIMIT_FREE)
  );
}

// Redos share the board's generation counter but may run past the new-photo
// limit. An admin override is an exact cap for both.
export function getReillustrationLimit(board: {
  isUnlocked: boolean;
  generationLimitOverride: number | null;
}): number {
  const extra =
    board.isUnlocked && board.generationLimitOverride === null ? EXTRA_REILLUSTRATIONS_PAID : 0;
  return getGenerationLimit(board) + extra;
}

// Boards table
export const boards = pgTable('boards', {
  id: uuid('id').primaryKey().defaultRandom(),
  userId: text('user_id')
    .notNull()
    .references(() => user.id, { onDelete: 'cascade' }),
  name: text('name').notNull().default('My Loteria Board'),
  isUnlocked: boolean('is_unlocked').notNull().default(false),
  stripePaymentId: text('stripe_payment_id'),
  unlockedAt: timestamp('unlocked_at'),
  // What the customer actually paid, captured from the Checkout Session at
  // unlock. Null on boards unlocked before these columns existed and not yet
  // backfilled (scripts/backfill-payments.ts), and on admin-unlocked boards.
  amountPaidCents: integer('amount_paid_cents'),
  amountDiscountCents: integer('amount_discount_cents'),
  amountRefundedCents: integer('amount_refunded_cents').notNull().default(0),
  currency: text('currency'),
  promotionCode: text('promotion_code'),
  imageGenerationsUsed: integer('image_generations_used').notNull().default(0),
  generationLimitOverride: integer('generation_limit_override'),
  previewUrl: text('preview_url'),
  styleOptions: json('style_options').$type<BoardStyleOptions>(),
  photoMode: text('photo_mode').$type<PhotoMode>().notNull().default('illustrated'),
  sheetCardsFound: integer('sheet_cards_found'),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
  // Set when the owner deletes the board. The row, its cards and images are
  // kept so an admin can restore it; users never see a deleted board.
  deletedAt: timestamp('deleted_at'),
});

// Card status enum values
export type CardStatus = 'pending' | 'processing' | 'completed' | 'error';

// Cards table
export const cards = pgTable('cards', {
  id: uuid('id').primaryKey().defaultRandom(),
  boardId: uuid('board_id')
    .notNull()
    .references(() => boards.id, { onDelete: 'cascade' }),
  userId: text('user_id')
    .notNull()
    .references(() => user.id, { onDelete: 'cascade' }),
  number: integer('number').notNull(),
  label: text('label').notNull().default(''),
  riddle: text('riddle'),
  originalImageUrl: text('original_image_url'), // Vercel Blob URL - private
  // The uploaded photo's file name. Blob paths don't keep it, and the label only
  // does when file names were chosen as card names. Null for cards made before
  // this column, classic cards, and cards split off a sheet.
  originalFilename: text('original_filename'),
  illustrationUrl: text('illustration_url'), // Vercel Blob URL - private
  // Retain the drawing while illustrationUrl points at the original photo.
  savedIllustrationUrl: text('saved_illustration_url'),
  status: text('status').$type<CardStatus>().notNull().default('pending'),
  errorMessage: text('error_message'),
  // Set when an admin dismisses the error from the overview. Kept rather than
  // clearing errorMessage so the history survives; reset when the card errors again.
  errorDismissedAt: timestamp('error_dismissed_at'),
  promptOverlay: text('prompt_overlay'),
  isDefault: boolean('is_default').notNull().default(false),
  defaultCardId: text('default_card_id'),
  preserveOriginal: boolean('preserve_original').notNull().default(false),
  cropData: json('crop_data').$type<CropData>(),
  fromSheet: boolean('from_sheet').notNull().default(false),
  // Which illustration prompt the card uses (lib/image-category.ts). Set by the
  // classifier on first illustration, or by an admin; null means classify.
  imageCategory: text('image_category').$type<ImageCategory>(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

// Lifecycle / marketing emails — one row per (user, type). Claim-first for idempotency.
export const lifecycleEmails = pgTable(
  'lifecycle_emails',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    type: text('type').notNull(),
    discountCode: text('discount_code'),
    stripePromotionCodeId: text('stripe_promotion_code_id'),
    resendMessageId: text('resend_message_id'),
    status: text('status').notNull().default('pending'), // pending | sent | skipped | failed
    createdAt: timestamp('created_at').defaultNow().notNull(),
    sentAt: timestamp('sent_at'),
  },
  (table) => [unique('lifecycle_emails_user_id_type_unique').on(table.userId, table.type)]
);

// One row per PDF export. Exports render in the browser, so the client reports
// each one after the download succeeds (POST /api/boards/[boardId]/exports).
export type BoardExportSource = 'user' | 'admin' | 'posthog_backfill';

export const boardExports = pgTable(
  'board_exports',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    boardId: uuid('board_id')
      .notNull()
      .references(() => boards.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    source: text('source').$type<BoardExportSource>().notNull(),
    boardCount: integer('board_count'),
    cardCount: integer('card_count'),
    wasUnlocked: boolean('was_unlocked'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    index('board_exports_board_id_idx').on(table.boardId),
    index('board_exports_user_id_idx').on(table.userId),
  ]
);

// Relations
export const userProfilesRelations = relations(userProfiles, ({ many }) => ({
  boards: many(boards),
}));

export const boardsRelations = relations(boards, ({ one, many }) => ({
  userProfile: one(userProfiles, {
    fields: [boards.userId],
    references: [userProfiles.id],
  }),
  cards: many(cards),
}));

export const cardsRelations = relations(cards, ({ one }) => ({
  board: one(boards, {
    fields: [cards.boardId],
    references: [boards.id],
  }),
  userProfile: one(userProfiles, {
    fields: [cards.userId],
    references: [userProfiles.id],
  }),
}));

// Type exports for use in application
export type UserProfile = typeof userProfiles.$inferSelect;
export type NewUserProfile = typeof userProfiles.$inferInsert;
export type Board = typeof boards.$inferSelect;
export type NewBoard = typeof boards.$inferInsert;
export type Card = typeof cards.$inferSelect;
export type NewCard = typeof cards.$inferInsert;
export type BoardExport = typeof boardExports.$inferSelect;
