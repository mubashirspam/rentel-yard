/**
 * How a bill's lines read once days are cut and charges are categorised
 * (D73). Shared by the PDFs and the screens so they cannot disagree.
 */

import { CATEGORY_DEFAULT_REASON } from '../validation/money';
import type { BillAdjustmentCategory, BillAdjustmentDraft, BillLineDraft } from './draft';

type Line = Pick<BillLineDraft, 'days' | 'amount' | 'daysCut' | 'cutAmount'>;
type Adjustment = Pick<BillAdjustmentDraft, 'kind' | 'category'>;

/** Days the customer pays for on a line, after any cut. */
export function billedDays(line: Line): number {
  return line.days - (line.daysCut ?? 0);
}

/** What a line charges, after any cut. */
export function netAmount(line: Line): number {
  return line.amount - (line.cutAmount ?? 0);
}

/** "15 − 3 = 12" when days were cut, otherwise just the days. */
export function daysText(line: Line): string {
  return (line.daysCut ?? 0) > 0 ? `${line.days} − ${line.daysCut} = ${billedDays(line)}` : `${line.days}`;
}

export const CATEGORY_LABEL: Record<BillAdjustmentCategory, string> = {
  transport_issue: 'Transport · issue',
  transport_return: 'Transport · return',
  expense: 'Other expense',
  days_cut: 'Days cut',
};

/**
 * "Transport · issue: Lorry KL-07" — the category, then the reason when the
 * admin wrote one of their own.
 */
export function adjustmentText(a: Adjustment & { reason: string }): string {
  if (!a.category) return a.reason;
  const label = CATEGORY_LABEL[a.category];
  const defaults: string[] = Object.values(CATEGORY_DEFAULT_REASON);
  return defaults.includes(a.reason) || a.category === 'days_cut' ? label : `${label}: ${a.reason}`;
}

/**
 * Transport, other expenses, then everything else — each in its own block.
 * The days cut is not listed: it is already on the rent lines.
 */
export const ADJUSTMENT_SECTIONS: ReadonlyArray<{
  title: string;
  pick: (a: Adjustment) => boolean;
}> = [
  {
    title: 'Transport',
    pick: (a) => a.category === 'transport_issue' || a.category === 'transport_return',
  },
  { title: 'Other expenses', pick: (a) => a.category === 'expense' },
  { title: 'Charges and credits', pick: (a) => !a.category },
];

/** Bill totals as printed: rent after the cut, then each kind of charge. */
export function displayTotals(bill: {
  rentTotal: number;
  chargesTotal: number;
  creditsTotal: number;
  transportTotal: number;
  expensesTotal: number;
  daysCutTotal: number;
}) {
  return {
    rent: bill.rentTotal - bill.daysCutTotal,
    transport: bill.transportTotal,
    expenses: bill.expensesTotal,
    otherCharges: bill.chargesTotal - bill.transportTotal - bill.expensesTotal,
    otherCredits: bill.creditsTotal - bill.daysCutTotal,
  };
}
