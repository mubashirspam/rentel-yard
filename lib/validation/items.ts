import { z } from 'zod';

import { DEFAULT_ITEM_MINIMUM_DAYS } from '../accrual';
import { paise, shortText } from './common';

/** The yard's usual overdue limit: on rent for more than 15 days. */
export const DEFAULT_ITEM_OVERDUE_DAYS = 15;

/**
 * The shape of an item, with no defaults on it.
 *
 * Defaults belong to `createItemSchema` alone, deliberately. `.partial()` does
 * **not** strip a Zod default: `createItemSchema.partial().parse({ ratePerDay })`
 * still returns `{ unit: 'nos', replacementRate: 0, purchaseCost: 0, qtyOwned: 0,
 * sortOrder: 0 }`, and `updateItem` writes every key it is handed. So a PATCH
 * that changed only the rate silently zeroed the replacement rate, the purchase
 * cost, and the quantity owned — which is exactly what it did to two rows in
 * the first real database this met.
 *
 * A partial update therefore has to be built from a schema that never carried
 * defaults in the first place.
 */
const itemFields = z.object({
  name: shortText,
  /** Short code for fast entry in the yard. */
  code: z.string().trim().min(1).max(16).toUpperCase().optional().nullable(),
  unit: z.string().trim().min(1).max(16),
  /** Paise per unit per day. */
  ratePerDay: paise,
  /** Paise per unit, charged on damage or loss. */
  replacementRate: paise,
  purchaseCost: paise,
  /**
   * Minimum hire days. One means "bill the days actually held" — `dayCount`
   * already floors at one, so zero would behave identically while reading as
   * something different, and the database rejects it.
   *
   * Capped at a year because the only way past it is a typo, and a typo here
   * silently multiplies every bill the item appears on.
   */
  minimumDays: z.number().int().min(1).max(365),
  /** Days on rent before the item shows as overdue. Day N is fine, day N + 1 is overdue. */
  overdueDays: z.number().int().min(1).max(365),
  qtyOwned: z.number().int().nonnegative(),
  sortOrder: z.number().int(),
});

export const createItemSchema = itemFields.extend({
  unit: z.string().trim().min(1).max(16).default('nos'),
  replacementRate: paise.default(0),
  purchaseCost: paise.default(0),
  minimumDays: z.number().int().min(1).max(365).default(DEFAULT_ITEM_MINIMUM_DAYS),
  overdueDays: z.number().int().min(1).max(365).default(DEFAULT_ITEM_OVERDUE_DAYS),
  qtyOwned: z.number().int().nonnegative().default(0),
  sortOrder: z.number().int().default(0),
});

export type CreateItemInput = z.infer<typeof createItemSchema>;

export const updateItemSchema = itemFields.partial().extend({
  isActive: z.boolean().optional(),
});

export type UpdateItemInput = z.infer<typeof updateItemSchema>;
