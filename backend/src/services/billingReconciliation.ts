import { db } from "../db.js";
import { requirePermission } from "./authorization.js";
import { isClientPortalUser, linkedClientSql } from "./clientPortal.js";
import { sumInvoicePayments } from "./billingPayments.js";
import { reimbursementTotals } from "./reimbursements.js";

function money(value: number): number {
  return Math.round(value * 100) / 100;
}

export interface ReconciliationIssue {
  code: string;
  severity: "warning" | "error";
  message: string;
  invoice_id?: string;
  invoice_number?: string;
  amount?: number;
}

export interface BillingReconciliationReport {
  unbilledHours: number;
  unbilledValueEstimate: number;
  invoicedTotal: number;
  outstandingAmount: number;
  collectedOnInvoices: number;
  paymentsRecorded: number;
  partialInvoices: number;
  reimbursementSubmitted: number;
  reimbursementApproved: number;
  reimbursementPaid: number;
  issues: ReconciliationIssue[];
}

export function getBillingReconciliation(userId: string, workspaceId: string): BillingReconciliationReport {
  requirePermission(userId, workspaceId, "billing.reconcile");
  if (isClientPortalUser(userId, workspaceId)) {
    throw new Error("Reconciliation is not available for client portal users");
  }

  const unbilled = db.prepare(`
    SELECT COALESCE(SUM(te.hours), 0) AS hours
    FROM time_entries te
    WHERE te.workspace_id = ?
      AND te.billing_status = 'accepted'
      AND te.id NOT IN (
        SELECT ite.time_entry_id
        FROM invoice_time_entries ite
        INNER JOIN invoices inv ON inv.id = ite.invoice_id
        WHERE inv.status != 'void'
      )
  `).get(workspaceId) as { hours: number };

  const avgRate = db.prepare(`
    SELECT COALESCE(AVG(hourly_rate), 0) AS rate FROM workspace_clients
    WHERE workspace_id = ? AND status = 'active' AND hourly_rate > 0
  `).get(workspaceId) as { rate: number };

  const scope = linkedClientSql(userId, workspaceId, "client_id");
  const invoiceAgg = db.prepare(`
    SELECT
      COALESCE(SUM(amount), 0) AS invoicedTotal,
      COALESCE(SUM(CASE WHEN status IN ('sent', 'draft') THEN amount ELSE 0 END), 0) AS outstandingAmount,
      COALESCE(SUM(CASE WHEN status = 'paid' THEN amount ELSE 0 END), 0) AS collectedOnInvoices,
      COALESCE(SUM(amount_paid), 0) AS amountPaidColumn
    FROM invoices
    WHERE workspace_id = ? AND status != 'void'${scope.sql}
  `).get(workspaceId, ...scope.params) as {
    invoicedTotal: number;
    outstandingAmount: number;
    collectedOnInvoices: number;
    amountPaidColumn: number;
  };

  const paymentsRecorded = db.prepare(`
    SELECT COALESCE(SUM(
      CASE WHEN COALESCE(p.kind, 'payment') = 'refund' THEN -p.amount ELSE p.amount END
    ), 0) AS total
    FROM invoice_payments p
    INNER JOIN invoices inv ON inv.id = p.invoice_id
    WHERE p.workspace_id = ? AND inv.status != 'void'${scope.sql.replace("client_id", "inv.client_id")}
  `).get(workspaceId, ...scope.params) as { total: number };

  const partialInvoices = db.prepare(`
    SELECT COUNT(*) AS count FROM invoices
    WHERE workspace_id = ? AND status != 'void' AND amount_paid > 0 AND amount_paid + 0.009 < amount${scope.sql}
  `).get(workspaceId, ...scope.params) as { count: number };

  const reimbursements = reimbursementTotals(workspaceId);

  const openInvoices = db.prepare(`
    SELECT id, number, amount, amount_paid, status
    FROM invoices
    WHERE workspace_id = ? AND status != 'void'${scope.sql}
  `).all(workspaceId, ...scope.params) as {
    id: string;
    number: string;
    amount: number;
    amount_paid: number;
    status: string;
  }[];

  const issues: ReconciliationIssue[] = [];

  if (Math.abs(paymentsRecorded.total - invoiceAgg.amountPaidColumn) > 0.05) {
    issues.push({
      code: "payments_column_mismatch",
      severity: "warning",
      message: `Payment ledger (${money(paymentsRecorded.total)}) does not match invoice amount_paid totals (${money(invoiceAgg.amountPaidColumn)}).`,
      amount: money(paymentsRecorded.total - invoiceAgg.amountPaidColumn),
    });
  }

  for (const inv of openInvoices) {
    const ledger = sumInvoicePayments(inv.id);
  if (Math.abs(ledger - inv.amount_paid) > 0.05) {
      issues.push({
        code: "invoice_ledger_mismatch",
        severity: "warning",
        message: `Invoice ${inv.number} amount_paid (${inv.amount_paid}) differs from ledger (${ledger}).`,
        invoice_id: inv.id,
        invoice_number: inv.number,
        amount: money(ledger - inv.amount_paid),
      });
    }
    if (inv.status === "paid" && inv.amount_paid + 0.009 < inv.amount) {
      issues.push({
        code: "paid_underpaid",
        severity: "error",
        message: `Invoice ${inv.number} is marked paid but only ${inv.amount_paid} of ${inv.amount} was recorded.`,
        invoice_id: inv.id,
        invoice_number: inv.number,
        amount: money(inv.amount - inv.amount_paid),
      });
    }
    if (inv.status === "sent" && inv.amount_paid >= inv.amount - 0.009) {
      issues.push({
        code: "sent_fully_paid",
        severity: "warning",
        message: `Invoice ${inv.number} is fully paid on the ledger but still marked sent.`,
        invoice_id: inv.id,
        invoice_number: inv.number,
      });
    }
  }

  if (reimbursements.approvedCount > 0) {
    issues.push({
      code: "reimbursements_pending_payout",
      severity: "warning",
      message: `${reimbursements.approvedCount} approved reimbursement(s) (${money(reimbursements.approvedAmount)}) await payout.`,
      amount: reimbursements.approvedAmount,
    });
  }

  return {
    unbilledHours: money(unbilled.hours),
    unbilledValueEstimate: money(unbilled.hours * avgRate.rate),
    invoicedTotal: money(invoiceAgg.invoicedTotal),
    outstandingAmount: money(invoiceAgg.outstandingAmount),
    collectedOnInvoices: money(invoiceAgg.collectedOnInvoices),
    paymentsRecorded: money(paymentsRecorded.total),
    partialInvoices: partialInvoices.count,
    reimbursementSubmitted: reimbursements.submittedAmount,
    reimbursementApproved: reimbursements.approvedAmount,
    reimbursementPaid: reimbursements.paidAmount,
    issues,
  };
}