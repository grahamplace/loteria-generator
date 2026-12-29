export const FREE_CARD_LIMIT = 4;
export const TOTAL_CARD_COUNT = 54;

// Most free (never-unlocked) boards a user can ever create. Deleted boards still
// count: their free generations were already spent, so delete-and-recreate must
// not hand out fresh ones. Unlocked boards never count.
export const FREE_BOARD_LIMIT = 2;

// Default name for an auto-created board (new-user first board + dashboard "New Board").
export const DEFAULT_BOARD_NAME = 'My Loteria Board';

// Single source of truth for board unlock pricing. Update both values together.
export const BOARD_UNLOCK_PRICE_CENTS = 2000;
export const BOARD_UNLOCK_PRICE_DISPLAY = '$20';

/**
 * The unlock price as shown in a given locale. In Mexico a bare "$" reads as
 * pesos (US$20 would look like ~US$1), so es-MX spells out the currency.
 * Derived from BOARD_UNLOCK_PRICE_DISPLAY, so it never needs editing.
 */
export function unlockPriceDisplay(locale: string): string {
  return locale === 'es-MX' ? `US${BOARD_UNLOCK_PRICE_DISPLAY}` : BOARD_UNLOCK_PRICE_DISPLAY;
}

// Single source of truth for export board counts. Never hardcode these elsewhere.
/** Cards a board needs before its Lotería set can be generated. */
export const MIN_EXPORT_CARD_COUNT = 16;
export const DEFAULT_EXPORT_BOARD_COUNT = 50;
export const MIN_EXPORT_BOARD_COUNT = 1;
export const MAX_EXPORT_BOARD_COUNT = 100;
/** Admin set exports must fit Etsy's 80 MB digital-file limit. */
export const ADMIN_EXPORT_MAX_BYTES = 80_000_000;

// Signup nudge lifecycle email + discount
export const SIGNUP_NUDGE_COUPON_ID = 'signup-nudge-25';
export const SIGNUP_NUDGE_DISCOUNT_PERCENT = 25;
export const SIGNUP_NUDGE_CODE_PREFIX = 'LOTERIA';
export const SIGNUP_NUDGE_EXPIRY_DAYS = 7;
export const LIFECYCLE_EMAIL_TYPE_SIGNUP_NUDGE = 'signup_nudge';

/**
 * When both nudge emails go out: 10am Pacific, once a day, so nobody is emailed
 * overnight. They share one time on purpose. The two audiences cannot overlap
 * within a run, and one run wakes the production database once, not twice.
 */
export const NUDGE_EMAIL_CRON = 'TZ=America/Los_Angeles 0 10 * * *';
/**
 * How far back a daily run looks, in hours since signup. Two hours wider than
 * the day between runs, so the 25-hour autumn clock change or a late start
 * skips nobody. `lifecycle_emails` stops the overlap from sending twice.
 */
export const NUDGE_EMAIL_MIN_AGE_HOURS = 24;
export const NUDGE_EMAIL_MAX_AGE_HOURS = 50;

// Password reset. Must stay in sync with better-auth's own `minPasswordLength`
// default (1.6.9) — we duplicate it here only to share one value across pages.
export const MIN_PASSWORD_LENGTH = 8;

// Re-engagement lifecycle email + discount
export const REENGAGEMENT_COUPON_ID = 'reengagement-25';
export const REENGAGEMENT_DISCOUNT_PERCENT = 25;
export const REENGAGEMENT_EXPIRY_DAYS = 30;
export const LIFECYCLE_EMAIL_TYPE_REENGAGEMENT = 'reengagement';

// Empty-board nudge lifecycle email (signed up, has a board, made zero cards).
//
// The discount is carried by the *manual* campaign only. The daily cron mails
// people a day or two after signup, where the ask is still "try it", not "buy it" —
// and minting a Stripe promo code for every stalled new signup, daily, buys
// nothing. Manual sends chase a much older backlog, who need the incentive.
export const LIFECYCLE_EMAIL_TYPE_EMPTY_BOARD_NUDGE = 'empty_board_nudge';
export const EMPTY_BOARD_COUPON_ID = 'empty-board-25';
export const EMPTY_BOARD_DISCOUNT_PERCENT = 25;
export const EMPTY_BOARD_EXPIRY_DAYS = 30;

// No-board nudge campaign + discount (signed up, never created a board at all).
// These users predate the auto-created first board, so they never saw the editor.
// Its own Stripe coupon rather than sharing the re-engagement one, so redemptions
// stay attributable per campaign in the Stripe dashboard.
export const NO_BOARD_COUPON_ID = 'no-board-25';
export const NO_BOARD_DISCOUNT_PERCENT = 25;
export const NO_BOARD_EXPIRY_DAYS = 30;
export const LIFECYCLE_EMAIL_TYPE_NO_BOARD = 'no_board_nudge';

// Themes-launch campaign + discount: announces live preview and themed sets.
// Codes carry their own prefix so a redemption in Stripe is attributable to
// this email at a glance, not just by coupon id.
export const THEMES_LAUNCH_COUPON_ID = 'themes-launch-25';
export const THEMES_LAUNCH_DISCOUNT_PERCENT = 25;
export const THEMES_LAUNCH_CODE_PREFIX = 'THEMES';
export const THEMES_LAUNCH_EXPIRY_DAYS = 30;
export const LIFECYCLE_EMAIL_TYPE_THEMES_LAUNCH = 'themes_launch';

// Reply-to for lifecycle email that invites a human reply. Replies land in a real
// inbox, so this must stay an address someone actually reads.
export const SUPPORT_REPLY_TO_EMAIL = 'graham@stonecutterlabs.com';

// Extra print-safe margin, in inches, added to every edge of every generated
// PDF page. Consumer inkjets have an unprintable border (often ~0.25"+ at the
// bottom, where the paper feed grips), so a layout that runs closer than that
// to the paper edge gets clipped. Reported by a customer whose board bottoms
// were cut off; raise this if more printers turn out to need it.
export const PRINT_SAFE_MARGIN_IN = 0.125;

/** Same margin in canvas pixels. Pages render at 300 DPI (2550×3300 = 8.5"×11"). */
export const PRINT_SAFE_MARGIN_PX = PRINT_SAFE_MARGIN_IN * 300;

/** Max characters for a card's illustration notes (client input + server validation). */
export const REILLUSTRATE_NOTES_MAX = 500;
