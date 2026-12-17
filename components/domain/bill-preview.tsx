'use client';

import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';

import { getJson, newClientUuid, postJson } from '@/lib/api/client';
import {
  ADJUSTMENT_SECTIONS,
  adjustmentText,
  billedDays,
  displayTotals,
  netAmount,
} from '@/lib/bills/display';
import type { BillPreview } from '@/lib/bills/service';
import { formatDay, formatDayFull, formatDays } from '@/lib/format';
import { rupeesToPaise } from '@/lib/money';

import { Button, FormError, Select, TextInput } from '../ui/field';
import { Segmented } from '../ui/segmented';
import { Card, Chip, SectionTitle } from '../ui/layout';
import { BigMoney, Money, Qty } from '../ui/money';

/**
 * §09 bill preview — "shows every line with an editable adjustments row".
 *
 * The preview is recomputed by the server on every change and again inside the
 * transaction that issues the bill: this screen sends a period and a due date,
 * never a total. A client that could name its own figure would be a client that
 * could bill a contractor whatever it liked.
 */
export function BillPreviewScreen({
  accountId,
  initial,
  today,
}: {
  accountId: string;
  initial: BillPreview;
  today: string;
}) {
  const router = useRouter();
  const [preview, setPreview] = useState(initial);
  const [scope, setScope] = useState<'all' | 'returned'>('returned');
  // Fixed (D71): the day after the last bill, or the first issue.
  const periodFrom = initial.periodFrom;
  const [periodTo, setPeriodTo] = useState(initial.periodTo);
  const [dueOn, setDueOn] = useState('');
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(false);
  /** Days cut per rent line ("cutting", D73), keyed by `lineKey`. */
  const [cuts, setCuts] = useState<Record<string, number>>({});

  const cutList = (from: Record<string, number>) =>
    Object.entries(from)
      .filter(([, days]) => days > 0)
      .map(([key, days]) => {
        const [lotId, to] = key.split('|');
        return { lotId, to: to === 'open' ? null : to, days };
      });

  const refresh = useCallback(
    async (
      from: string,
      to: string,
      billScope: 'all' | 'returned' = 'all',
      daysCut: Array<{ lotId: string; to: string | null; days: number }> = [],
    ) => {
      setLoading(true);
      setError(undefined);
      try {
        const cutParam =
          daysCut.length > 0 ? `&daysCut=${encodeURIComponent(JSON.stringify(daysCut))}` : '';
        const payload = await getJson<{ preview: BillPreview }>(
          `/api/bills?accountId=${accountId}&periodFrom=${from}&periodTo=${to}&scope=${billScope}${cutParam}`,
        );
        setPreview(payload.preview);
      } catch (failure) {
        setError((failure as Error).message);
      } finally {
        setLoading(false);
      }
    },
    [accountId],
  );

  // Re-price whenever the period changes, so what is on screen is always what
  // would be issued.
  useEffect(() => {
    if (periodFrom === preview.periodFrom && periodTo === preview.periodTo) return;
    if (periodFrom > periodTo) return;

    const timer = setTimeout(() => void refresh(periodFrom, periodTo, scope), 250);
    return () => clearTimeout(timer);
  }, [periodFrom, periodTo, scope, preview.periodFrom, preview.periodTo, refresh]);

  function setCut(key: string, days: number) {
    const next = { ...cuts, [key]: days };
    setCuts(next);
    void refresh(periodFrom, periodTo, scope, cutList(next));
  }

  async function issue() {
    setBusy(true);
    setError(undefined);

    try {
      const payload = await postJson<{ bill: { id: string } }>('/api/bills', {
        accountId,
        periodFrom,
        periodTo,
        scope,
        dueOn: dueOn === '' ? null : dueOn,
        daysCut: cutList(cuts),
      });
      router.push(`/bills/${payload.bill.id}`);
      router.refresh();
    } catch (failure) {
      setError((failure as Error).message);
      setBusy(false);
    }
  }

  const totals = displayTotals(preview);

  const empty =
    preview.lines.length === 0 &&
    preview.damageLines.length === 0 &&
    preview.adjustments.length === 0;

  return (
    <section>
      <FormError>{error}</FormError>

      {/* Returned first, and selected by default: a bill is for finished hire.
          A site can be busy and still have a load that came back last week, and
          that load is invoiceable now — the rest is charged in full when it
          follows. "Everything to date" stays for a yard that bills monthly
          whatever is standing, but it is now the deliberate choice. */}
      <div className="mb-4">
        <Segmented
          options={[
            {
              href: '#returned',
              label: 'Only what came back',
              active: scope === 'returned',
            },
            {
              href: '#all',
              label: 'Everything to date',
              active: scope === 'all',
            },
          ]}
          onSelect={(index) => {
            const next = index === 0 ? 'returned' : 'all';
            setScope(next);
            setCuts({});
            void refresh(periodFrom, periodTo, next);
          }}
        />
        <p className="mt-1.5 text-xs text-ink-2">
          {scope === 'returned'
            ? 'Equipment still out is left off — it is billed in full when it comes back.'
            : 'Includes rent running on equipment still at the site, which the next bill will not re-charge.'}
        </p>
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        {/* D71: "from" is fixed — the day after the last bill, or the first
            issue — so a bill can neither overlap nor skip days. */}
        <TextInput
          id="period-from"
          label={preview.lastPeriodTo ? 'Period from · day after last bill' : 'Period from · first issue'}
          type="date"
          value={periodFrom}
          readOnly
          aria-readonly
        />
        <TextInput
          id="period-to"
          label="Period to"
          type="date"
          value={periodTo}
          min={periodFrom}
          max={today}
          onChange={(event) => {
            // A new period means new lines; cuts made against the old ones go.
            setCuts({});
            setPeriodTo(event.target.value);
          }}
        />
      </div>

      {preview.lastPeriodTo && (
        <p className="-mt-1 mb-4 text-sm text-ink-2">
          This account is billed to {formatDayFull(preview.lastPeriodTo)}. The next period starts the
          day after, so no day is charged twice.
        </p>
      )}

      {/* The ledger changed after an earlier bill was issued. Neither that bill
          (immutable) nor this one (its period starts later) can absorb it, so
          it has to be said out loud. */}
      {preview.earlierPeriodGap !== 0 && (
        <Card
          className={`mb-4 p-4 ${preview.earlierPeriodGap > 0 ? 'border-amber/30 bg-amber-soft' : 'border-green/30 bg-green-soft'}`}
        >
          <p className="font-medium">
            {preview.earlierPeriodGap > 0
              ? 'Rent from earlier periods was never billed'
              : 'Earlier bills charged for entries since reversed'}
          </p>
          <p className="mt-1 text-sm text-ink-2">
            <Money paise={Math.abs(preview.earlierPeriodGap)} /> — something dated before{' '}
            {formatDayFull(periodFrom)} was recorded or reversed after that period was billed. Bills
            cannot be edited, so add {preview.earlierPeriodGap > 0 ? 'a charge' : 'a credit'}{' '}
            adjustment below to settle it on this one.
          </p>
        </Card>
      )}

      <SectionTitle aside={loading ? <span className="text-sm text-ink-3">pricing…</span> : undefined}>
        Rent
      </SectionTitle>

      {preview.lines.length === 0 ? (
        <Card className="p-4 text-sm text-ink-2">No rent accrued in this period.</Card>
      ) : (
        <Card className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-rule text-left text-xs uppercase tracking-wide text-ink-2">
                <th className="px-3 py-2 font-semibold">Item</th>
                <th className="px-2 py-2 text-right font-semibold">Qty</th>
                <th className="px-2 py-2 text-right font-semibold">From</th>
                <th className="px-2 py-2 text-right font-semibold">To</th>
                <th className="px-2 py-2 text-right font-semibold">Days</th>
                <th className="px-2 py-2 text-right font-semibold">Cut</th>
                <th className="px-2 py-2 text-right font-semibold">Rate</th>
                <th className="px-3 py-2 text-right font-semibold">Amount</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-rule">
              {preview.lines.map((line, index) => (
                <tr key={`${line.lotId}-${index}`}>
                  <td className="px-3 py-2">
                    {line.itemName}
                    {line.daysBilledEarlier > 0 && (
                      <span className="block text-xs text-ink-3">
                        {formatDays(line.daysBilledEarlier)} already billed
                      </span>
                    )}
                    {/* The same note the PDF carries — the admin should not
                        find out what the invoice says by printing it. */}
                    {line.rawDays < line.minimumDays && (
                      <span className="block text-xs text-amber">
                        {line.minimumDays}-day minimum · held {formatDays(line.rawDays)}
                      </span>
                    )}
                  </td>
                  <td className="px-2 py-2 text-right tabular">{line.qty}</td>
                  <td className="px-2 py-2 text-right tabular">{formatDay(line.from)}</td>
                  <td className="px-2 py-2 text-right tabular">
                    {line.to ? formatDay(line.to) : '(open)'}
                  </td>
                  <td className="px-2 py-2 text-right tabular">
                    {line.days}
                    {(line.daysCut ?? 0) > 0 && (
                      <span className="block text-xs text-green">bill {billedDays(line)}</span>
                    )}
                  </td>
                  <td className="px-2 py-2 text-right">
                    <input
                      aria-label={`Days to cut from ${line.itemName}`}
                      type="number"
                      inputMode="numeric"
                      min={0}
                      max={line.days}
                      className="w-14 rounded-md border border-rule bg-card px-1.5 py-1 text-right tabular"
                      value={cuts[`${line.lotId}|${line.to ?? 'open'}`] || ''}
                      placeholder="0"
                      onChange={(event) => {
                        const days = Math.max(0, Math.min(line.days, Number(event.target.value) || 0));
                        setCut(`${line.lotId}|${line.to ?? 'open'}`, days);
                      }}
                    />
                  </td>
                  <td className="px-2 py-2 text-right tabular">
                    <Money paise={line.ratePerDay} paiseDigits symbol={false} />
                  </td>
                  <td className="px-3 py-2 text-right">
                    <Money paise={netAmount(line)} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}

      {preview.damageLines.length > 0 && (
        <>
          <SectionTitle>Damage and loss</SectionTitle>
          <Card>
            <ul className="divide-y divide-rule">
              {preview.damageLines.map((line) => (
                <li key={line.movementId} className="flex justify-between gap-3 px-4 py-2 text-sm">
                  <span>
                    {line.type === 'LOST' ? 'Lost' : 'Damaged'}: {line.itemName} ×{' '}
                    <Qty qty={line.qty} /> @ <Money paise={line.unitCharge} />
                  </span>
                  <Money paise={line.amount} />
                </li>
              ))}
            </ul>
          </Card>
        </>
      )}

      <SectionTitle>Adjustments</SectionTitle>
      <AdjustmentsRow
        accountId={accountId}
        adjustments={preview.adjustments}
        periodTo={periodTo}
        today={today}
        onAdded={() => void refresh(periodFrom, periodTo, scope, cutList(cuts))}
      />

      <div className="sticky bottom-16 mt-4 rounded-2xl border border-rule bg-card p-4">
        <dl className="mb-3 grid grid-cols-2 gap-y-1 text-sm">
          <dt className="text-ink-2">
            Rent{preview.daysCutTotal > 0 ? ' (after days cut)' : ''}
          </dt>
          <dd className="text-right">
            <Money paise={totals.rent} />
          </dd>
          {preview.damageTotal > 0 && (
            <>
              <dt className="text-ink-2">Damages</dt>
              <dd className="text-right">
                <Money paise={preview.damageTotal} />
              </dd>
            </>
          )}
          {totals.transport > 0 && (
            <>
              <dt className="text-ink-2">Transport</dt>
              <dd className="text-right">
                <Money paise={totals.transport} />
              </dd>
            </>
          )}
          {totals.expenses > 0 && (
            <>
              <dt className="text-ink-2">Other expenses</dt>
              <dd className="text-right">
                <Money paise={totals.expenses} />
              </dd>
            </>
          )}
          {totals.otherCharges > 0 && (
            <>
              <dt className="text-ink-2">Charges</dt>
              <dd className="text-right">
                <Money paise={totals.otherCharges} />
              </dd>
            </>
          )}
          {totals.otherCredits > 0 && (
            <>
              <dt className="text-ink-2">Credits</dt>
              <dd className="text-right">
                <Money paise={-totals.otherCredits} />
              </dd>
            </>
          )}
        </dl>

        <div className="mb-3 flex items-end justify-between gap-3 border-t border-rule pt-3">
          <span className="text-sm font-medium text-ink-2">Invoice total</span>
          <BigMoney paise={preview.grandTotal} />
        </div>

        <TextInput
          id="due-on"
          label="Due date (blank uses the yard's payment terms)"
          type="date"
          value={dueOn}
          onChange={(event) => setDueOn(event.target.value)}
        />

        <Button onClick={issue} disabled={busy || loading || empty}>
          {busy ? 'Issuing…' : 'Issue this bill'}
        </Button>

        <p className="mt-2 text-xs text-ink-3">
          Once issued, a bill cannot be edited or deleted. Corrections are a credit adjustment and a
          new bill.
        </p>
      </div>
    </section>
  );
}

/** What the admin is adding: a D73 category, or a general charge or credit. */
type AdjustmentChoice = 'transport_issue' | 'transport_return' | 'expense' | 'charge' | 'credit';

/** §09's "editable adjustments row" — transport, a write-off, a correction. */
function AdjustmentsRow({
  accountId,
  adjustments,
  periodTo,
  today,
  onAdded,
}: {
  accountId: string;
  adjustments: BillPreview['adjustments'];
  periodTo: string;
  today: string;
  onAdded: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [kind, setKind] = useState<AdjustmentChoice>('transport_issue');
  const [amount, setAmount] = useState('');
  const [reason, setReason] = useState('');
  const [appliedOn, setAppliedOn] = useState(periodTo > today ? today : periodTo);
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(undefined);

    let paise: number;
    try {
      paise = rupeesToPaise(amount);
    } catch (failure) {
      setError((failure as Error).message);
      setBusy(false);
      return;
    }

    try {
      const category = kind === 'charge' || kind === 'credit' ? null : kind;
      await postJson('/api/adjustments', {
        accountId,
        kind: kind === 'credit' ? 'credit' : 'charge',
        category,
        amount: paise,
        reason: reason.trim() === '' ? null : reason,
        appliedOn,
        clientUuid: newClientUuid(),
      });
      setAmount('');
      setReason('');
      setOpen(false);
      onAdded();
    } catch (failure) {
      setError((failure as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card className="p-4">
      {adjustments.length === 0 ? (
        <p className="text-sm text-ink-2">Nothing added for this period.</p>
      ) : (
        <div className="mb-3">
          {ADJUSTMENT_SECTIONS.map(({ title, pick }) => {
            const rows = adjustments.filter(pick);
            if (rows.length === 0) return null;
            return (
              <div key={title}>
                <p className="mt-2 text-xs font-semibold uppercase tracking-wide text-ink-2">{title}</p>
                <ul className="divide-y divide-rule">
                  {rows.map((adjustment) => (
                    <li key={adjustment.id} className="flex justify-between gap-3 py-2 text-sm">
                      <span>
                        {adjustmentText(adjustment)}{' '}
                        {!adjustment.category && (
                          <Chip tone={adjustment.kind === 'credit' ? 'green' : 'neutral'}>
                            {adjustment.kind}
                          </Chip>
                        )}
                        <span className="block text-xs text-ink-3">
                          {formatDay(adjustment.appliedOn)}
                        </span>
                      </span>
                      <Money
                        paise={adjustment.kind === 'credit' ? -adjustment.amount : adjustment.amount}
                      />
                    </li>
                  ))}
                </ul>
              </div>
            );
          })}
        </div>
      )}

      <FormError>{error}</FormError>

      {open ? (
        <form onSubmit={submit} noValidate className="border-t border-rule pt-3">
          <div className="grid gap-3 sm:grid-cols-2">
            <Select
              id="adjustment-kind"
              label="Kind"
              value={kind}
              onChange={(event) => setKind(event.target.value as AdjustmentChoice)}
            >
              <option value="transport_issue">Transport — issue (lorry out)</option>
              <option value="transport_return">Transport — return (lorry back)</option>
              <option value="expense">Other expense — loading, labour</option>
              <option value="charge">Other charge — penalty, anything else</option>
              <option value="credit">Credit — discount, correction, write-off</option>
            </Select>
            <TextInput
              id="adjustment-amount"
              label="Amount ₹"
              inputMode="decimal"
              required
              value={amount}
              onChange={(event) => setAmount(event.target.value)}
            />
            <TextInput
              id="adjustment-reason"
              label={
                kind === 'charge' || kind === 'credit'
                  ? 'Reason (printed on the bill)'
                  : 'Note (optional, printed on the bill)'
              }
              required={kind === 'charge' || kind === 'credit'}
              value={reason}
              onChange={(event) => setReason(event.target.value)}
            />
            <TextInput
              id="adjustment-date"
              label={kind.startsWith('transport') ? 'Date the lorry ran' : 'Date'}
              type="date"
              max={today}
              value={appliedOn}
              onChange={(event) => setAppliedOn(event.target.value)}
            />
          </div>

          <div className="flex gap-3">
            <Button
              type="submit"
              disabled={
                busy || !amount.trim() || ((kind === 'charge' || kind === 'credit') && !reason.trim())
              }
            >
              {busy ? 'Adding…' : 'Add'}
            </Button>
            <Button type="button" variant="secondary" onClick={() => setOpen(false)}>
              Cancel
            </Button>
          </div>
        </form>
      ) : (
        <Button variant="secondary" onClick={() => setOpen(true)}>
          Add transport, expense or adjustment
        </Button>
      )}
    </Card>
  );
}
