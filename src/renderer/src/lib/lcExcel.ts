import { exportRowsToExcel } from './excel'
import { formatDate } from './format'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Row = Record<string, any>

const n = (v: unknown): number => (Number.isFinite(Number(v)) ? Number(v) : 0)
const round2 = (v: number): number => Math.round(v * 100) / 100

function todayISO(): string {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

// Signed day count (positive = due in future, 0 = due today, negative =
// overdue) as a real number — paired with the column's "D" custom format
// below so Excel shows e.g. "45D" / "0D" / "-4D" while staying sortable and
// filterable, unlike a hardcoded "45d left" string.
function daysLeftValue(date: unknown): number | '' {
  const s = String(date || '').slice(0, 10)
  if (!s) return ''
  return Math.round((new Date(`${s}T00:00:00`).getTime() - new Date(`${todayISO()}T00:00:00`).getTime()) / 86400000)
}

const STAGE_LABEL: Record<string, string> = {
  application: 'Application',
  open: 'Open',
  payment_received: 'Payment received'
}

const PURPOSE_LABEL: Record<string, string> = {
  trading: 'Trading',
  manufacturing: 'Manufacturing'
}

// One flat row per LC, per the client's suggested format — every stage date
// and the FD/margin/interest/charges breakdown each in their own column.
export async function exportLcRegister(lcs: Row[], filename: string, repayments: Row[] = []): Promise<void> {
  const rows: Row[] = lcs.map((l) => {
    const marginAmount = round2((n(l.amount) * n(l.margin_pct)) / 100)
    const interestAmount = l.interest_upfront && n(l.upfront_debited) > 0 ? round2(n(l.interest_amount)) : round2((n(l.amount) * n(l.interest_pct) * n(l.usance_days)) / (100 * 365))
    return {
      lc_no: l.lc_no || 'Pending LC no',
      bank: l.bank_name || l.bank || '',
      supplier: l.supplier_name || '—',
      fd_no: l.fd_no || '',
      purpose: PURPOSE_LABEL[String(l.purpose || '')] || l.purpose || '',
      stage: STAGE_LABEL[String(l.stage || 'application')] || l.stage || '',
      application_date: formatDate(l.open_date),
      open_date: formatDate(l.opened_date),
      payment_received_date: formatDate(l.payment_received_date),
      maturity_date: formatDate(l.expiry_date),
      // A preclosed LC never reached its maturity: the date it actually closed
      // on, and the interest for the stretch that never happened.
      closed_date: l.preclosed_date ? formatDate(l.preclosed_date) : '',
      premature_interest: l.premature_masked ? '****' : n(l.preclose_premature_interest) || '',
      premature_route: l.preclosed_date
        ? String(l.preclose_interest_route || '') === 'pay_to_party'
          ? 'Paid to party'
          : 'Credited to us'
        : '',
      days_left: daysLeftValue(l.expiry_date),
      interest_days: n(l.usance_days) || '',
      margin_pct: n(l.margin_pct) || '',
      margin_amount: marginAmount,
      interest_pct: n(l.interest_pct) || '',
      interest_upfront: l.interest_upfront ? 'Yes' : 'No',
      interest_amount: interestAmount,
      charges: n(l.charges),
      // What the bank is HOLDING against the facility, which is not always
      // what it opened: where the bill came in under the request the two part
      // company, and the limit and the exposure outstanding are measured on
      // this one. Interest and margin are not — they run on the open amount
      // beside it, which is exactly why both belong in the sheet.
      //
      // Falls back to the open amount the same way lc.ts does, so an LC where
      // the bank blocked precisely what it opened reads the same in both
      // columns rather than blank in one.
      blocked_amount: n(l.blocked_effective) || n(l.blocked_amount) || n(l.amount),
      open_amount: n(l.amount),
      // What the beneficiary was ACTUALLY paid — the bill the bank honoured —
      // falling back to the expectation only while no bill exists. This used
      // to export lc_net_available, which is the back-calculation (open amount
      // less what the fees ought to be), so on any LC whose bill did not match
      // that formula the sheet and the register disagreed: six of thirty-two
      // here, LC-9 by ₹1,74,474.58. lc.ts settled this question already —
      // "a recorded amount beats a formula, every time" — and the register
      // follows it. The export now does too.
      receipt_amount: l.paid_to_party == null ? n(l.paid_expected) : n(l.paid_to_party),
      linked_invoices: l.linked_invoice_nos || '',
      // The note typed on the LC. It was not in the sheet at all, so anything
      // recorded against a facility could not leave the app.
      note: l.note || ''
    }
  })

  // The repayments, each with its own note and charges. The register carries
  // one row per LC and no repayment detail, so a note written on a repayment —
  // which is where they actually get written — had nowhere to appear. Mirrors
  // the Bill Discounting sheet.
  const lcNos = new Set(lcs.map((l) => String(l.lc_no || '')))
  const repayRows: Row[] = repayments
    .filter((r) => lcNos.has(String(r.lc_no || '')))
    .map((r) => ({
      lc_no: r.lc_no || '',
      bank: r.bank || '',
      supplier: r.supplier_name || '—',
      repay_date: formatDate(r.repay_date),
      amount: n(r.amount),
      maturity_charges: n(r.maturity_charges) || '',
      comm_charges: n(r.comm_charges) || '',
      bank_charges: n(r.bank_charges) || '',
      posted: n(r.posted) ? 'Posted' : 'Logged only',
      note: r.note || ''
    }))

  await exportRowsToExcel({
    filename,
    sheetName: 'LC register',
    title: 'Letters of Credit — register with bills and repayments',
    columns: [
      { header: 'LC no', key: 'lc_no' },
      { header: 'Discounting Bank', key: 'bank', width: 18 },
      { header: 'Supplier', key: 'supplier', width: 24 },
      { header: 'FD No', key: 'fd_no', width: 14 },
      { header: 'Purpose', key: 'purpose' },
      { header: 'Stage / Ref.', key: 'stage', width: 20 },
      { header: 'Application date', key: 'application_date', headerFill: 'FFDBEEF4', headerTextColor: 'FF1F2937' },
      { header: 'Open date', key: 'open_date', headerFill: 'FFDBEEF4', headerTextColor: 'FF1F2937' },
      { header: 'Payment received date', key: 'payment_received_date', width: 18, headerFill: 'FFDBEEF4', headerTextColor: 'FF1F2937' },
      { header: 'Maturity date', key: 'maturity_date', width: 17, headerFill: 'FFDBEEF4', headerTextColor: 'FF1F2937' },
      { header: 'Closed date', key: 'closed_date', width: 15, headerFill: 'FFDBEEF4', headerTextColor: 'FF1F2937' },
      { header: 'Premature int. (₹)', key: 'premature_interest', align: 'right', numFmt: '#,##0.00', width: 16 },
      { header: 'Premature int. to', key: 'premature_route', width: 14 },
      { header: 'Days left', key: 'days_left', align: 'right', numFmt: '0"D"' },
      { header: 'Int. days', key: 'interest_days', align: 'right' },
      { header: 'Margin %', key: 'margin_pct', align: 'right' },
      { header: 'Margin amount (₹)', key: 'margin_amount', align: 'right', numFmt: '#,##0.00', width: 16 },
      { header: 'Interest % (ROI)', key: 'interest_pct', align: 'right', width: 14 },
      { header: 'Interest upfront?', key: 'interest_upfront', width: 14, headerFill: 'FFF2DCDB', headerTextColor: 'FF1F2937' },
      { header: 'Blocked Amount (₹)', key: 'blocked_amount', align: 'right', numFmt: '#,##0.00', width: 18, headerFill: 'FFF2DCDB', headerTextColor: 'FF1F2937' },
      { header: 'LC Open Amount (₹)', key: 'open_amount', align: 'right', numFmt: '#,##0.00', width: 18, headerFill: 'FFF2DCDB', headerTextColor: 'FF1F2937' },
      { header: 'Interest amount (₹)', key: 'interest_amount', align: 'right', numFmt: '#,##0.00', width: 16, headerFill: 'FFF2DCDB', headerTextColor: 'FF1F2937' },
      { header: 'LC charges (₹)', key: 'charges', align: 'right', numFmt: '#,##0.00', width: 14, headerFill: 'FFF2DCDB', headerTextColor: 'FF1F2937' },
      { header: 'LC Receipt Amount (₹)', key: 'receipt_amount', align: 'right', numFmt: '#,##0.00', width: 18, headerFill: 'FFF2DCDB', headerTextColor: 'FF1F2937' },
      { header: 'Linked invoices', key: 'linked_invoices', width: 24 },
      { header: 'Note', key: 'note', width: 28 }
    ],
    rows,
    extraSheets: repayRows.length
      ? [
          {
            sheetName: 'Repayments',
            title: 'Letters of Credit — repayments, with charges and notes',
            subtitle: `${repayRows.length} repayment${repayRows.length === 1 ? '' : 's'} across ${new Set(repayRows.map((r) => r.lc_no)).size} LC(s)`,
            columns: [
              { header: 'LC no', key: 'lc_no', width: 12 },
              { header: 'Bank', key: 'bank', width: 20 },
              { header: 'Supplier', key: 'supplier', width: 24 },
              { header: 'Repaid on', key: 'repay_date', width: 15 },
              { header: 'Amount (₹)', key: 'amount', align: 'right', numFmt: '#,##0.00', width: 17 },
              { header: 'Maturity charges (₹)', key: 'maturity_charges', align: 'right', numFmt: '#,##0.00', width: 18 },
              { header: 'Commission (₹)', key: 'comm_charges', align: 'right', numFmt: '#,##0.00', width: 16 },
              { header: 'Bank charges (₹)', key: 'bank_charges', align: 'right', numFmt: '#,##0.00', width: 16 },
              { header: 'Status', key: 'posted', width: 14 },
              { header: 'Note', key: 'note', width: 30 }
            ],
            rows: repayRows
          }
        ]
      : undefined
  })
}
