/**
 * Bills, payments, and adjustments (§06, §09).
 *
 * No payment gateway exists in this product: money changes hands in the yard,
 * in cash or by UPI on somebody's own phone, and these schemas describe the
 * *record* of that — not a transaction anyone can initiate here.
 */

import { z } from 'zod';

import { clientUuid, isoDate, longText, paise, positivePaise, shortText, uuid } from './common';

export const PAYMENT_METHODS = ['cash', 'upi', 'bank', 'cheque', 'other'] as const;

/**
 * `returned` bills only lots that have come back; `all` includes open ones.
 *
 * `returned` is the default the product ships with, and this is where that
 * decision lives. A bill is for finished hire: equipment still standing on a
 * site has no final figure yet, and charging it now means the next invoice has
 * to unpick what this one already took. A site can be busy and still have a
 * load that came back last week — that load is invoiceable today, the rest
 * when it follows.
 *
 * The engine underneath stays neutral (`buildBillDraft` defaults to `all`) so
 * the arithmetic tests can pin whole runs without restating the mode.
 */
export const billScope = z.enum(['all', 'returned']);

const scopeWithDefault = billScope.default('returned');

/**
 * Discount off the bill's total, in paise. Zero or absent means none. Issuing
 * records it as a credit dated on the bill's last day, so the bill and the
 * account balance both come down by it.
 */
const billDiscount = paise.nonnegative('A discount cannot be negative.').optional();

/**
 * Days taken off one rent line ("cutting", D73): the line is identified by its
 * lot and the day that slice came back (`null` while still out). The cut is
 * recorded as a credit, so the account balance comes down with the bill.
 */
export const daysCutSchema = z.object({
  lotId: z.string().trim().min(1).max(80),
  to: isoDate.nullable(),
  days: z.number().int().positive('Cut at least one day.'),
});

export type DaysCutInput = z.infer<typeof daysCutSchema>;

const daysCutList = z.array(daysCutSchema).max(200).optional();

/** The preview takes the cuts as one JSON query parameter. */
const daysCutQuery = z
  .string()
  .optional()
  .transform((raw, ctx) => {
    if (!raw) return undefined;
    try {
      return z.array(daysCutSchema).max(200).parse(JSON.parse(raw));
    } catch {
      ctx.addIssue({ code: 'custom', message: 'The days cut could not be read.' });
      return z.NEVER;
    }
  });

export const previewBillSchema = z.object({
  accountId: uuid,
  periodFrom: isoDate.optional(),
  periodTo: isoDate.optional(),
  scope: scopeWithDefault,
  discount: z.coerce.number().int().nonnegative('A discount cannot be negative.').optional(),
  daysCut: daysCutQuery,
});

export const issueBillSchema = z
  .object({
    accountId: uuid,
    periodFrom: isoDate,
    periodTo: isoDate,
    /** Omit to take `settings.payment_terms_days` from the issue date. */
    dueOn: isoDate.optional().nullable(),
    /** Defaults to `returned` — finished hire only. See `billScope`. */
    scope: scopeWithDefault,
    discount: billDiscount,
    /** Reason printed on the credit line. Defaults to "Discount". */
    discountReason: shortText.optional().nullable(),
    /** Days taken off rent lines. See `daysCutSchema`. */
    daysCut: daysCutList,
  })
  .refine((bill) => bill.periodFrom <= bill.periodTo, {
    message: 'The period ends before it starts.',
    path: ['periodTo'],
  });

/**
 * The *input* side of the schema, so `scope` stays optional on the type.
 *
 * `z.default()` fills the value but marks it required on the output type, which
 * would force every direct caller of `issueBill` — the lifecycle tests, mainly —
 * to name a scope it does not care about. Requests coming through the route are
 * parsed first and therefore always arrive carrying one; a caller that skips the
 * boundary falls through to `buildBillDraft`'s own neutral default.
 */
export type IssueBillInput = z.input<typeof issueBillSchema>;

export const recordPaymentSchema = z.object({
  accountId: uuid,
  /** Integer paise. The form converts from rupees before it gets here. */
  amount: paise,
  /**
   * Paise let off with this payment. Settles bills and lowers the balance, but
   * is not counted as money received. Zero or absent means none.
   */
  discount: paise.optional(),
  method: z.enum(PAYMENT_METHODS),
  paidOn: isoDate,
  /** UPI reference, cheque number, whatever the yard writes in the book. */
  reference: z.string().trim().max(80).optional().nullable(),
  remarks: longText.optional().nullable(),
  clientUuid,
}).refine((p) => p.amount + (p.discount ?? 0) > 0, {
  message: 'Enter an amount or a discount above zero.',
  path: ['amount'],
});

export type RecordPaymentInput = z.infer<typeof recordPaymentSchema>;

/** Categories staff can pick. `days_cut` is written only by issuing a bill. */
export const STAFF_ADJUSTMENT_CATEGORIES = ['transport_issue', 'transport_return', 'expense'] as const;

/** Printed when the admin leaves the reason blank on a categorised charge. */
export const CATEGORY_DEFAULT_REASON: Record<(typeof STAFF_ADJUSTMENT_CATEGORIES)[number], string> = {
  transport_issue: 'Transport — issue',
  transport_return: 'Transport — return',
  expense: 'Other expense',
};

export const addAdjustmentSchema = z
  .object({
    accountId: uuid,
    kind: z.enum(['charge', 'credit']),
    amount: positivePaise,
    /**
     * Transport out, transport back, or another expense — each prints in its
     * own section of the bill. Absent or null is a general charge or credit.
     */
    category: z.enum(STAFF_ADJUSTMENT_CATEGORIES).optional().nullable(),
    /**
     * Required for a general adjustment: one with no reason is an argument
     * waiting to happen. A categorised one already says what it is, so the
     * category's name stands in when this is blank.
     */
    reason: z.string().trim().max(200).optional().nullable(),
    appliedOn: isoDate,
    clientUuid,
  })
  .refine((a) => !a.category || a.kind === 'charge', {
    message: 'Transport and expenses are charges.',
    path: ['kind'],
  })
  .refine((a) => Boolean(a.category) || Boolean(a.reason && a.reason.length > 0), {
    message: 'Give a reason — it is printed on the bill.',
    path: ['reason'],
  });

export type AddAdjustmentInput = z.infer<typeof addAdjustmentSchema>;
