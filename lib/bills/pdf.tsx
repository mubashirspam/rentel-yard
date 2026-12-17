/**
 * Bill PDFs (§09) — A4 for the file, 80mm for the thermal printer at the gate.
 *
 * Deterministic by construction: every figure comes from the bill's frozen
 * JSONB, and `creationDate` is pinned to the bill's own `issuedAt` rather than
 * left to default to now. Re-render the same bill id next year and the bytes
 * match, which is what makes a PDF worth arguing from.
 *
 * No headless browser — §09 rules it out as too heavy for the free tier.
 */

import {
  Document,
  Image,
  Page,
  StyleSheet,
  Text,
  View,
  renderToBuffer,
} from '@react-pdf/renderer';

import { formatDay, formatDayFull } from '../format';
import { formatPaise } from '../money';
import type { BillPayInfo } from './pay-info';
import { PDF_FONT, pinFontTags, registerPdfFonts } from './pdf-fonts';
import { ADJUSTMENT_SECTIONS, adjustmentText, billedDays, daysText, displayTotals, netAmount } from './display';
import type { BillDetail } from './service';

export type BillFormat = 'a4' | 'thermal';

/** 80mm at 72dpi ≈ 226pt. Height grows with the content. */
const THERMAL_WIDTH = 226;

const styles = StyleSheet.create({
  page: { paddingVertical: 28, paddingHorizontal: 32, fontSize: 9, fontFamily: PDF_FONT },
  thermalPage: { paddingVertical: 12, paddingHorizontal: 10, fontSize: 7, fontFamily: PDF_FONT },

  header: { flexDirection: 'row', justifyContent: 'space-between', marginBottom: 14 },
  yardName: { fontSize: 13, fontWeight: 700 },
  muted: { color: '#4a545e' },
  invoiceNo: { fontSize: 11, fontWeight: 700, textAlign: 'right' },

  block: { marginBottom: 10 },
  row: { flexDirection: 'row' },
  headRow: {
    flexDirection: 'row',
    borderBottomWidth: 1,
    borderBottomColor: '#15181c',
    paddingBottom: 3,
    marginBottom: 3,
    fontWeight: 700,
  },
  lineRow: { flexDirection: 'row', paddingVertical: 2 },

  item: { flex: 3 },
  qty: { flex: 1, textAlign: 'right' },
  date: { flex: 1.4, textAlign: 'right' },
  days: { flex: 1, textAlign: 'right' },
  rate: { flex: 1.2, textAlign: 'right' },
  amount: { flex: 1.6, textAlign: 'right' },

  totalRow: { flexDirection: 'row', justifyContent: 'flex-end', paddingVertical: 2 },
  totalLabel: { width: 120, textAlign: 'right', paddingRight: 10 },
  totalValue: { width: 80, textAlign: 'right' },
  grand: { fontWeight: 700, fontSize: 11 },
  rule: { borderTopWidth: 1, borderTopColor: '#15181c', marginTop: 4, paddingTop: 4 },
  terms: { marginTop: 18, fontSize: 7, color: '#4a545e' },
  minimumNote: { fontSize: 6.5, color: '#4a545e' },

  // "Pay this bill" (D70)
  pay: {
    marginTop: 16,
    padding: 10,
    borderWidth: 1,
    borderColor: '#d8dcec',
    borderRadius: 6,
    backgroundColor: '#f6f7ff',
    flexDirection: 'row',
  },
  payThermal: { marginTop: 10, paddingTop: 6, borderTopWidth: 1, borderTopColor: '#15181c' },
  payTitle: { fontWeight: 700, fontSize: 11, marginBottom: 4 },
  payLine: { marginBottom: 2 },
});

/**
 * True when this lot's whole run is shorter than its minimum hire period, so
 * the rent on the line is the floor rather than the calendar.
 *
 * Read from `rawDays`, the lot's full run, not from `days`, which is only the
 * slice this bill charges — a later bill on the same lot charges fewer days
 * without the floor having anything to do with it.
 */
function atMinimumHire(line: BillDetail['frozen']['lines'][number]): boolean {
  // Bills frozen before per-item minimums existed carry neither field. Their
  // JSONB is read back verbatim and never recomputed (§02), so the honest
  // answer for them is "no floor was applied", which is what they charged.
  if (line.minimumDays === undefined || line.rawDays === undefined) return false;
  return line.rawDays < line.minimumDays;
}

export function BillDocument({
  bill,
  format,
  pay,
}: {
  bill: BillDetail;
  format: BillFormat;
  /** Where to pay, with the QR as a PNG data URL (D70). Omitted: no block. */
  pay?: { info: BillPayInfo; qr: string | null };
}) {
  const thermal = format === 'thermal';

  return (
    <Document
      title={`${bill.invoiceNo} — ${bill.customer.name}`}
      author={bill.org.name}
      creator={bill.org.name}
      producer="Yard Ledger"
      // Pinned, so the same bill renders byte-identically every time.
      creationDate={new Date(bill.issuedAt)}
      modificationDate={new Date(bill.issuedAt)}
    >
      <Page
        size={thermal ? { width: THERMAL_WIDTH } : 'A4'}
        style={thermal ? styles.thermalPage : styles.page}
      >
        <Header bill={bill} thermal={thermal} />
        <RentTable bill={bill} thermal={thermal} />
        <Totals bill={bill} />
        {pay && pay.info.amount > 0 && pay.info.hasDetails && (
          <PayBlock info={pay.info} qr={pay.qr} thermal={thermal} />
        )}
        {bill.org.termsText && !thermal && <Text style={styles.terms}>{bill.org.termsText}</Text>}
      </Page>
    </Document>
  );
}

function Header({ bill, thermal }: { bill: BillDetail; thermal: boolean }) {
  const period = `${formatDay(bill.periodFrom)} – ${formatDayFull(bill.periodTo)}`;

  if (thermal) {
    return (
      <View style={styles.block}>
        <Text style={styles.yardName}>{bill.org.name}</Text>
        {bill.org.phone && <Text style={styles.muted}>{bill.org.phone}</Text>}
        <Text style={{ marginTop: 4, fontWeight: 700 }}>{bill.invoiceNo}</Text>
        <Text style={styles.muted}>{period}</Text>
        <Text style={{ marginTop: 4 }}>{bill.customer.name}</Text>
        <Text style={styles.muted}>
          {bill.customer.mobile} · {bill.account.siteName}
        </Text>
      </View>
    );
  }

  return (
    <>
      <View style={styles.header}>
        <View>
          <Text style={styles.yardName}>{bill.org.name}</Text>
          {bill.org.address && <Text style={styles.muted}>{bill.org.address}</Text>}
          {bill.org.phone && <Text style={styles.muted}>{bill.org.phone}</Text>}
        </View>
        <View>
          <Text style={styles.invoiceNo}>{bill.invoiceNo}</Text>
          <Text style={[styles.muted, { textAlign: 'right' }]}>Period: {period}</Text>
          {bill.dueOn && (
            <Text style={[styles.muted, { textAlign: 'right' }]}>
              Due {formatDayFull(bill.dueOn)}
            </Text>
          )}
        </View>
      </View>

      <View style={styles.block}>
        <Text style={{ fontWeight: 700 }}>{bill.customer.name}</Text>
        <Text style={styles.muted}>{bill.customer.mobile}</Text>
        <Text style={styles.muted}>{bill.account.siteName}</Text>
      </View>
    </>
  );
}

function RentTable({ bill, thermal }: { bill: BillDetail; thermal: boolean }) {
  const { lines } = bill.frozen;

  return (
    <View style={styles.block}>
      {!thermal && (
        <View style={styles.headRow}>
          <Text style={styles.item}>Item</Text>
          <Text style={styles.qty}>Qty</Text>
          <Text style={styles.date}>From</Text>
          <Text style={styles.date}>To</Text>
          <Text style={styles.days}>Days</Text>
          <Text style={styles.rate}>Rate/day</Text>
          <Text style={styles.amount}>Amount</Text>
        </View>
      )}

      {lines.map((line, index) => {
        // The floor bit on this line: it is charged for more days than the
        // calendar gave. Saying so on the invoice is the difference between a
        // rule the contractor agreed to and a number that looks like an error.
        const atMinimum = atMinimumHire(line);

        return thermal ? (
          <View key={`${line.lotId}-${index}`} style={{ paddingVertical: 1 }}>
            <Text>{line.itemName}</Text>
            <View style={styles.row}>
              <Text style={{ flex: 2 }}>
                {line.qty} × {billedDays(line)}d @ {formatPaise(line.ratePerDay, { paiseDigits: true })}
              </Text>
              <Text style={styles.amount}>{formatPaise(netAmount(line))}</Text>
            </View>
            {(line.daysCut ?? 0) > 0 && (
              <Text style={styles.minimumNote}>
                {line.days}d out, {line.daysCut}d cut
              </Text>
            )}
            {atMinimum && (
              <Text style={styles.minimumNote}>
                {line.minimumDays}-day minimum ({line.rawDays}d held)
              </Text>
            )}
          </View>
        ) : (
          <View key={`${line.lotId}-${index}`} style={styles.lineRow}>
            <Text style={styles.item}>
              {line.itemName}
              {atMinimum && (
                <Text style={styles.minimumNote}> · {line.minimumDays}-day minimum</Text>
              )}
            </Text>
            <Text style={styles.qty}>{line.qty}</Text>
            <Text style={styles.date}>{formatDay(line.from)}</Text>
            <Text style={styles.date}>{line.to ? formatDay(line.to) : '(open)'}</Text>
            <Text style={styles.days}>
              {daysText(line)}
              {atMinimum ? '*' : ''}
            </Text>
            <Text style={styles.rate}>{formatPaise(line.ratePerDay, { paiseDigits: true })}</Text>
            <Text style={styles.amount}>{formatPaise(netAmount(line))}</Text>
          </View>
        );
      })}

      {/* One footnote for the table, not one per line. */}
      {!thermal && lines.some(atMinimumHire) && (
        <Text style={[styles.minimumNote, { marginTop: 4 }]}>
          * Billed at the item&apos;s minimum hire period, which is charged whether or not the
          equipment comes back sooner.
        </Text>
      )}

      {lines.length === 0 && <Text style={styles.muted}>No rent accrued in this period.</Text>}

      {bill.frozen.damageLines.map((line) => (
        <View key={line.movementId} style={styles.lineRow}>
          <Text style={{ flex: 4 }}>
            {line.type === 'LOST' ? 'Lost' : 'Damaged'}: {line.itemName} × {line.qty} @{' '}
            {formatPaise(line.unitCharge)}
          </Text>
          <Text style={styles.amount}>{formatPaise(line.amount)}</Text>
        </View>
      ))}

      {ADJUSTMENT_SECTIONS.map(({ title, pick }) => {
        const rows = bill.frozen.adjustments.filter(pick);
        if (rows.length === 0) return null;
        return (
          <View key={title} style={{ marginTop: 6 }}>
            <Text style={{ fontWeight: 700 }}>{title}</Text>
            {rows.map((adjustment) => (
              <View key={adjustment.id} style={styles.lineRow}>
                <Text style={{ flex: 4 }}>
                  {adjustmentText(adjustment)} · {formatDay(adjustment.appliedOn)}
                  {adjustment.category ? '' : ` (${adjustment.kind})`}
                </Text>
                <Text style={styles.amount}>
                  {adjustment.kind === 'credit' ? '−' : ''}
                  {formatPaise(adjustment.amount)}
                </Text>
              </View>
            ))}
          </View>
        );
      })}
    </View>
  );
}

function Totals({ bill }: { bill: BillDetail }) {
  // The days cut is already taken off the rent line above, so it is not a
  // second credit here; transport and expenses have lines of their own.
  const { otherCharges, otherCredits } = displayTotals(bill);

  return (
    <View>
      <TotalLine label="Rent" value={bill.rentTotal - bill.daysCutTotal} />
      {bill.damageTotal > 0 && <TotalLine label="Damages" value={bill.damageTotal} />}
      {bill.transportTotal > 0 && <TotalLine label="Transport" value={bill.transportTotal} />}
      {bill.expensesTotal > 0 && <TotalLine label="Other expenses" value={bill.expensesTotal} />}
      {otherCharges > 0 && <TotalLine label="Charges" value={otherCharges} />}
      {otherCredits > 0 && <TotalLine label="Credits" value={-otherCredits} />}

      <View style={[styles.totalRow, styles.rule]}>
        <Text style={[styles.totalLabel, styles.grand]}>Total</Text>
        <Text style={[styles.totalValue, styles.grand]}>{formatPaise(bill.grandTotal)}</Text>
      </View>

      {bill.allocated > 0 && <TotalLine label="Less: received" value={-bill.allocated} />}

      <View style={[styles.totalRow, styles.rule]}>
        <Text style={[styles.totalLabel, styles.grand]}>Due</Text>
        <Text style={[styles.totalValue, styles.grand]}>{formatPaise(bill.outstanding)}</Text>
      </View>
    </View>
  );
}

function TotalLine({ label, value }: { label: string; value: number }) {
  return (
    <View style={styles.totalRow}>
      <Text style={styles.totalLabel}>{label}</Text>
      <Text style={styles.totalValue}>{formatPaise(value)}</Text>
    </View>
  );
}

/**
 * QR + UPI ID + bank details. No pay link on the PDF: the link goes in the
 * WhatsApp message, where it can be tapped. Nothing here collects money.
 */
export function PayBlock({
  info,
  qr,
  thermal,
}: {
  info: BillPayInfo;
  qr: string | null;
  thermal: boolean;
}) {
  const d = info.details;
  const lines = [
    d.upiId ? `UPI: ${d.upiId}` : null,
    d.bankAccountNumber ? `A/c: ${d.bankAccountNumber}` : null,
    d.bankIfsc ? `IFSC: ${d.bankIfsc}` : null,
    d.bankAccountName ? `Name: ${d.bankAccountName}` : null,
    d.bankName ? `Bank: ${d.bankName}` : null,
  ].filter((line): line is string => line !== null);

  const text = (
    <View style={{ flex: 1 }}>
      <Text style={styles.payTitle}>Pay {formatPaise(info.amount)}</Text>
      {qr && <Text style={styles.payLine}>Scan the QR with any UPI app.</Text>}
      {lines.map((line) => (
        <Text key={line} style={styles.payLine}>
          {line}
        </Text>
      ))}
    </View>
  );

  if (thermal) {
    return (
      <View style={styles.payThermal}>
        {/* eslint-disable-next-line jsx-a11y/alt-text -- react-pdf's Image has no alt */}
        {qr && <Image src={qr} style={{ width: 110, height: 110, alignSelf: 'center' }} />}
        {text}
      </View>
    );
  }
  return (
    <View style={styles.pay} wrap={false}>
      {/* eslint-disable-next-line jsx-a11y/alt-text -- react-pdf's Image has no alt */}
      {qr && <Image src={qr} style={{ width: 96, height: 96, marginRight: 12 }} />}
      {text}
    </View>
  );
}

export async function renderBillPdf(
  bill: BillDetail,
  format: BillFormat,
  pay?: { info: BillPayInfo; qr: string | null },
): Promise<Buffer> {
  registerPdfFonts();
  return pinFontTags(await renderToBuffer(<BillDocument bill={bill} format={format} pay={pay} />));
}
