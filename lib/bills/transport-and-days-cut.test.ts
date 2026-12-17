/**
 * D73, end to end against a real Postgres:
 *
 * 1. Transport out, transport back, and other expenses are charges with a
 *    category and a date of their own, and a bill totals each separately.
 * 2. A bill can cut days off a rent line ("cutting"): out 15 days, billed 12.
 *    The cut is a credit, so the bill and the account balance come down
 *    together, and the next bill does not charge the cut days again.
 * 3. A charge written up after its period was billed lands on the next bill.
 */

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { openAccount } from '../accounts/service';
import type { StaffSession } from '../auth/guard';
import { __setTestDatabase } from '../db/client';
import { createTestDatabase, type TestDatabase } from '../db/harness';
import { isLedgerError } from '../errors';
import { recordMovementBatch } from '../movements/service';
import { addAdjustment, getMoneySummary } from '../payments/service';
import { addAdjustmentSchema } from '../validation/money';
import { getBill, issueBill, previewBill } from './service';

const RATE = 10_000; // ₹100 per unit per day
const OUT = '2026-11-01';
const BACK = '2026-11-15'; // 15 days, both ends charged
const TODAY = '2026-11-20';

let db: TestDatabase;
let session: StaffSession;
let customerId: string;
let itemId: string;

let uuidCounter = 0;
const nextUuid = () => `d72-test-${String((uuidCounter += 1)).padStart(4, '0')}`;

async function siteOutAndBack(name: string): Promise<string> {
  const account = await openAccount(session, { customerId, siteName: name, openedOn: OUT });
  await recordMovementBatch(
    session,
    {
      accountId: account.id,
      type: 'ISSUE',
      movedAt: OUT,
      lines: [{ itemId, qty: 2, clientUuid: nextUuid() }],
    },
    OUT,
  );
  await recordMovementBatch(
    session,
    {
      accountId: account.id,
      type: 'RETURN',
      movedAt: BACK,
      lines: [{ itemId, qty: 2, clientUuid: nextUuid() }],
    },
    BACK,
  );
  return account.id;
}

async function charge(
  accountId: string,
  category: 'transport_issue' | 'transport_return' | 'expense',
  amount: number,
  appliedOn: string,
  reason?: string,
) {
  return addAdjustment(
    session,
    { accountId, kind: 'charge', category, amount, reason, appliedOn, clientUuid: nextUuid() },
    TODAY,
  );
}

beforeAll(async () => {
  db = await createTestDatabase();
  __setTestDatabase(db.orm);

  const [org] = await db.query<{ id: string }>(
    `insert into orgs (name) values ('Cutting Yard') returning id`,
  );
  const [user] = await db.query<{ id: string }>(
    `insert into users (org_id, email, name, role)
     values ($1, 'owner@cutting.test', 'Yard Owner', 'super_admin') returning id`,
    [org.id],
  );
  const [customer] = await db.query<{ id: string }>(
    `insert into customers (org_id, name, mobile) values ($1, 'Faisal', '+919961100001')
     returning id`,
    [org.id],
  );
  customerId = customer.id;
  const [item] = await db.query<{ id: string }>(
    `insert into items (org_id, name, code, rate_per_day, replacement_rate, qty_owned, minimum_days)
     values ($1, 'Jack', 'JCK', $2, 0, 100, 1) returning id`,
    [org.id, RATE],
  );
  itemId = item.id;

  session = {
    userId: user.id,
    orgId: org.id,
    role: 'super_admin',
    email: 'owner@cutting.test',
    name: 'Yard Owner',
  };
}, 60_000);

afterAll(async () => {
  __setTestDatabase(null);
  await db?.close();
});

describe('transport and other expenses', () => {
  let accountId: string;

  beforeAll(async () => {
    accountId = await siteOutAndBack('Transport');
    await charge(accountId, 'transport_issue', 150_000, OUT);
    await charge(accountId, 'transport_return', 120_000, BACK);
    await charge(accountId, 'expense', 50_000, BACK, 'Loading labour');
  });

  it('names a blank reason after its category', async () => {
    const preview = await previewBill(session, accountId, { periodTo: BACK }, TODAY);
    expect(preview.adjustments.map((a) => [a.category, a.reason])).toEqual([
      ['transport_issue', 'Transport — issue'],
      ['transport_return', 'Transport — return'],
      ['expense', 'Loading labour'],
    ]);
  });

  it('totals transport and expenses separately, inside the charges', async () => {
    const preview = await previewBill(session, accountId, { periodTo: BACK }, TODAY);
    expect(preview.rentTotal).toBe(300_000); // 2 × ₹100 × 15 days
    expect(preview.transportTotal).toBe(270_000);
    expect(preview.expensesTotal).toBe(50_000);
    expect(preview.chargesTotal).toBe(320_000);
    expect(preview.grandTotal).toBe(620_000);
  });

  it('only takes transport and expenses as charges, and a general one needs a reason', () => {
    const base = {
      accountId: '00000000-0000-4000-8000-000000000000',
      amount: 100,
      appliedOn: OUT,
      clientUuid: 'd72-schema-1',
    };
    expect(addAdjustmentSchema.safeParse({ ...base, kind: 'charge', category: 'transport_issue' }).success).toBe(true);
    expect(addAdjustmentSchema.safeParse({ ...base, kind: 'credit', category: 'transport_issue' }).success).toBe(false);
    expect(addAdjustmentSchema.safeParse({ ...base, kind: 'credit', category: 'days_cut' }).success).toBe(false);
    expect(addAdjustmentSchema.safeParse({ ...base, kind: 'charge' }).success).toBe(false);
    expect(addAdjustmentSchema.safeParse({ ...base, kind: 'charge', reason: 'Penalty' }).success).toBe(true);
  });
});

describe('cutting days off a bill', () => {
  let accountId: string;
  let lotId: string;

  beforeAll(async () => {
    accountId = await siteOutAndBack('Cutting');
    const preview = await previewBill(session, accountId, { periodTo: BACK }, TODAY);
    lotId = preview.lines[0].lotId;
  });

  it('shows 15 days, and with 3 cut charges for 12', async () => {
    const preview = await previewBill(
      session,
      accountId,
      { periodTo: BACK, daysCut: [{ lotId, to: BACK, days: 3 }] },
      TODAY,
    );
    expect(preview.lines[0]).toMatchObject({ days: 15, daysCut: 3, amount: 300_000, cutAmount: 60_000 });
    expect(preview.daysCutTotal).toBe(60_000);
    expect(preview.grandTotal).toBe(240_000); // 2 × ₹100 × 12 days
  });

  it('refuses to cut more days than the line has', async () => {
    const failure = await previewBill(
      session,
      accountId,
      { periodTo: BACK, daysCut: [{ lotId, to: BACK, days: 16 }] },
      TODAY,
    ).catch((error: unknown) => error);
    expect(isLedgerError(failure)).toBe(true);
  });

  it('refuses a cut on a line that is not on the bill', async () => {
    const failure = await previewBill(
      session,
      accountId,
      { periodTo: BACK, daysCut: [{ lotId, to: null, days: 1 }] },
      TODAY,
    ).catch((error: unknown) => error);
    expect(isLedgerError(failure)).toBe(true);
  });

  it('issues with the cut as a credit, and the balance comes down with it', async () => {
    const bill = await issueBill(
      session,
      {
        accountId,
        periodFrom: OUT,
        periodTo: BACK,
        scope: 'returned',
        daysCut: [{ lotId, to: BACK, days: 3 }],
        discount: 10_000,
      },
      TODAY,
    );
    expect(bill.rentTotal).toBe(300_000);
    expect(bill.creditsTotal).toBe(70_000);
    expect(bill.grandTotal).toBe(230_000);

    const detail = await getBill(session, bill.id, TODAY);
    expect(detail.frozen.lines[0]).toMatchObject({ days: 15, daysCut: 3, cutAmount: 60_000 });
    expect(detail.frozen.adjustments).toEqual([
      expect.objectContaining({ kind: 'credit', amount: 60_000, category: 'days_cut' }),
      expect.objectContaining({ kind: 'credit', amount: 10_000, reason: 'Discount' }),
    ]);
    expect(detail.frozen.adjustments.some((a) => a.id.startsWith('pending'))).toBe(false);

    const money = await getMoneySummary(session, accountId, TODAY);
    expect(money.balance).toBe(230_000);
    expect(money.unbilled).toBe(0);
  });

  it('does not charge the cut days again on the next bill', async () => {
    const next = await previewBill(session, accountId, { periodTo: TODAY, scope: 'all' }, TODAY);
    expect(next.lines).toEqual([]);
    expect(next.adjustments).toEqual([]);
    expect(next.grandTotal).toBe(0);
  });
});

describe('a charge written up after its period was billed', () => {
  it('lands on the next bill, once', async () => {
    const accountId = await siteOutAndBack('Late transport');
    await issueBill(
      session,
      { accountId, periodFrom: OUT, periodTo: BACK, scope: 'returned' },
      TODAY,
    );

    // The lorry's bill turned up a week later, dated the day it ran.
    await charge(accountId, 'transport_return', 120_000, BACK);

    const next = await previewBill(session, accountId, { periodTo: TODAY }, TODAY);
    expect(next.periodFrom).toBe('2026-11-16');
    expect(next.transportTotal).toBe(120_000);
    expect(next.grandTotal).toBe(120_000);

    await issueBill(
      session,
      { accountId, periodFrom: next.periodFrom, periodTo: TODAY, scope: 'returned' },
      TODAY,
    );
    const after = await getMoneySummary(session, accountId, TODAY);
    expect(after.unbilled).toBe(0);
  });
});
