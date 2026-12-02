import fs from "fs";
import { db } from "../db.js";
import type { BillingClient, Invoice, InvoiceStatus, PaymentProofMeta, TimeEntry } from "../types.js";
import { logBillingActivity, notifyBillingAudience } from "./billingEvents.js";
import * as billingPayments from "./billingPayments.js";
import { requirePermission } from "./authorization.js";
import { ConflictError } from "./authorizationService.js";
import { getClient } from "./clients.js";
import { assertClientOwnsInvoice, isClientPortalUser, linkedClientSql } from "./clientPortal.js";
import {
  validateDescription,
  validateHourlyRate,
  validateIdList,
  validateInvoiceStatus,
  validateMoney,
  validateWorkDate,
} from "../validation/common.js";
import { assertValid } from "../validation/errors.js";

function requireBillingCreateOrManage(userId: string, workspaceId: string): void {
  try {
    requirePermission(userId, workspaceId, "billing.create");
    return;
  } catch {
    requirePermission(userId, workspaceId, "billing.manage");
  }
}

export interface UnbilledEntry extends TimeEntry {
  username: string;
  entity_title: string;
}

export interface InvoiceSummary extends Omit<Invoice, "payment_proof_path"> {
  client_name: string;
  entry_count: number;
}

export interface InvoiceLine {
  time_entry_id: string;
  hours: number;
  work_date: string;
  description: string;
  entity_type: TimeEntry["entity_type"];
  entity_id: string;
  entity_title: string;
  username: string;
}

export interface InvoiceDetail extends InvoiceSummary {
  client: BillingClient;
  lines: InvoiceLine[];
  payment_proof: PaymentProofMeta | null;
  balance_due: number;
  payments: billingPayments.InvoicePaymentRow[];
}

function money(value: number): number {
  return Math.round(value * 100) / 100;
}

function entityTitleSql(alias = "te"): string {
  return `
    CASE ${alias}.entity_type
      WHEN 'task' THEN COALESCE((SELECT title FROM tasks WHERE id = ${alias}.entity_id), ${alias}.entity_id)
      WHEN 'issue' THEN COALESCE((SELECT title FROM issues WHERE id = ${alias}.entity_id), ${alias}.entity_id)
      ELSE COALESCE((SELECT title FROM subtasks WHERE id = ${alias}.entity_id), ${alias}.entity_id)
    END
  `;
}

function nextInvoiceNumber(workspaceId: string): string {
  const now = new Date();
  const ym = `${now.getUTCFullYear()}${String(now.getUTCMonth() + 1).padStart(2, "0")}`;
  const prefix = `INV-${ym}-`;
  const row = db.prepare(`
    SELECT number FROM invoices
    WHERE workspace_id = ? AND number LIKE ?
    ORDER BY number DESC
    LIMIT 1
  `).get(workspaceId, `${prefix}%`) as { number: string } | undefined;
  const last = row?.number?.slice(prefix.length) ?? "0000";
  const seq = Number.parseInt(last, 10);
  const next = Number.isFinite(seq) ? seq + 1 : 1;
  return `${prefix}${String(next).padStart(4, "0")}`;
}

function getInvoiceRow(workspaceId: string, invoiceId: string): Invoice | undefined {
  return db.prepare(`
    SELECT * FROM invoices WHERE id = ? AND workspace_id = ?
  `).get(invoiceId, workspaceId) as Invoice | undefined;
}

function mapSummary(row: Invoice & { client_name: string; entry_count: number }): InvoiceSummary {
  const { payment_proof_path: _path, ...rest } = row;
  return rest;
}

function paymentProofMeta(invoice: Invoice): PaymentProofMeta | null {
  if (!invoice.payment_proof_filename) return null;
  return {
    filename: invoice.payment_proof_filename,
    mime_type: invoice.payment_proof_mime ?? "",
    size: invoice.payment_proof_size ?? 0,
  };
}

export function listUnbilledEntries(
  userId: string,
  workspaceId: string,
  filters?: { from?: string; to?: string }
): UnbilledEntry[] {
  requirePermission(userId, workspaceId, "billing.view");
  if (isClientPortalUser(userId, workspaceId)) return [];
  const params: unknown[] = [workspaceId];
  let sql = `
    SELECT te.*, u.username, ${entityTitleSql("te")} AS entity_title
    FROM time_entries te
    INNER JOIN users u ON u.id = te.user_id
    WHERE te.workspace_id = ?
      AND te.billing_status = 'accepted'
      AND te.id NOT IN (
        SELECT ite.time_entry_id
        FROM invoice_time_entries ite
        INNER JOIN invoices inv ON inv.id = ite.invoice_id
        WHERE inv.status != 'void'
      )
  `;
  if (filters?.from) {
    sql += " AND te.work_date >= ?";
    params.push(validateWorkDate(filters.from));
  }
  if (filters?.to) {
    sql += " AND te.work_date <= ?";
    params.push(validateWorkDate(filters.to));
  }
  sql += " ORDER BY te.work_date ASC, te.created_at ASC";
  return db.prepare(sql).all(...params) as UnbilledEntry[];
}

export function listInvoices(userId: string, workspaceId: string): InvoiceSummary[] {
  requirePermission(userId, workspaceId, "billing.view");
  const scope = linkedClientSql(userId, workspaceId, "inv.client_id");
  const rows = db.prepare(`
    SELECT inv.*, c.name AS client_name,
      (SELECT COUNT(*) FROM invoice_time_entries ite WHERE ite.invoice_id = inv.id) AS entry_count
    FROM invoices inv
    INNER JOIN workspace_clients c ON c.id = inv.client_id
    WHERE inv.workspace_id = ?${scope.sql}
    ORDER BY inv.issued_at DESC, inv.created_at DESC
  `).all(workspaceId, ...scope.params) as (Invoice & { client_name: string; entry_count: number })[];
  return rows.map(mapSummary);
}

export function getInvoice(userId: string, workspaceId: string, invoiceId: string): InvoiceDetail {
  requirePermission(userId, workspaceId, "billing.view");
  const invoice = db.prepare(`
    SELECT inv.*, c.name AS client_name,
      (SELECT COUNT(*) FROM invoice_time_entries ite WHERE ite.invoice_id = inv.id) AS entry_count
    FROM invoices inv
    INNER JOIN workspace_clients c ON c.id = inv.client_id
    WHERE inv.id = ? AND inv.workspace_id = ?
  `).get(invoiceId, workspaceId) as (Invoice & { client_name: string; entry_count: number }) | undefined;
  if (!invoice) throw new Error("Invoice not found");
  if (isClientPortalUser(userId, workspaceId)) {
    assertClientOwnsInvoice(userId, workspaceId, invoice.client_id);
  }

  const client = getClient(userId, workspaceId, invoice.client_id);
  const lines = db.prepare(`
    SELECT
      ite.time_entry_id,
      ite.hours,
      te.work_date,
      te.description,
      te.entity_type,
      te.entity_id,
      ${entityTitleSql("te")} AS entity_title,
      u.username
    FROM invoice_time_entries ite
    INNER JOIN time_entries te ON te.id = ite.time_entry_id
    INNER JOIN users u ON u.id = te.user_id
    WHERE ite.invoice_id = ?
    ORDER BY te.work_date ASC, te.created_at ASC
  `).all(invoiceId) as InvoiceLine[];

  const amountPaid = money(invoice.amount_paid ?? billingPayments.sumInvoicePayments(invoiceId));
  const balanceDue = money(Math.max(0, invoice.amount - amountPaid));
  const payments = billingPayments.listInvoicePayments(userId, workspaceId, invoiceId);
  return {
    ...mapSummary(invoice),
    amount_paid: amountPaid,
    client,
    lines,
    payment_proof: paymentProofMeta(invoice),
    balance_due: balanceDue,
    payments,
  };
}

export function createInvoice(
  userId: string,
  workspaceId: string,
  data: {
    client_id: string;
    entry_ids: string[];
    hourly_rate?: number;
    discount_amount?: number;
    due_at?: string | null;
    notes?: string;
  }
): InvoiceDetail {
  requireBillingCreateOrManage(userId, workspaceId);
  assertValid(typeof data.client_id === "string" && data.client_id.trim() !== "", "Client is required");
  const entryIds = validateIdList(data.entry_ids, "Entries");
  const client = getClient(userId, workspaceId, data.client_id.trim());
  assertValid(client.status === "active", "Cannot invoice an archived client. Restore the client first.");
  const notes = validateDescription(data.notes, 2000);
  const dueAt = data.due_at ? validateWorkDate(data.due_at) : null;
  const discount = data.discount_amount !== undefined ? validateMoney(data.discount_amount, "Discount") : 0;

  const rateSource = data.hourly_rate ?? client.hourly_rate;
  const hourlyRate = validateHourlyRate(rateSource);

  const tx = db.transaction(() => {
    const placeholders = entryIds.map(() => "?").join(",");
    const rows = db.prepare(`
      SELECT te.*
      FROM time_entries te
      WHERE te.workspace_id = ? AND te.id IN (${placeholders})
    `).all(workspaceId, ...entryIds) as TimeEntry[];

    if (rows.length !== entryIds.length) throw new Error("One or more time entries were not found");

    for (const entry of rows) {
      if (entry.billing_status !== "accepted") {
        throw new Error("Only accepted timesheet entries can be invoiced");
      }
      const billed = db.prepare(`
        SELECT ite.invoice_id
        FROM invoice_time_entries ite
        INNER JOIN invoices inv ON inv.id = ite.invoice_id
        WHERE ite.time_entry_id = ? AND inv.status != 'void'
        LIMIT 1
      `).get(entry.id) as { invoice_id: string } | undefined;
      if (billed) throw new ConflictError("One or more entries are already billed on another invoice");
    }

    const billableHours = money(rows.reduce((sum, entry) => sum + entry.hours, 0));
    assertValid(billableHours >= 0.01, "Invoice must include at least 0.01 billable hours");
    const subtotal = money(billableHours * hourlyRate);
    assertValid(discount <= subtotal, "Discount cannot exceed subtotal");
    const amount = money(subtotal - discount);
    assertValid(amount >= 0.01, "Invoice total after discount must be at least 0.01");

    const id = crypto.randomUUID();
    const number = nextInvoiceNumber(workspaceId);
    db.prepare(`
      INSERT INTO invoices (
        id, workspace_id, client_id, number, status, hourly_rate, billable_hours,
        subtotal, discount_amount, amount, notes, due_at, created_by
      ) VALUES (?, ?, ?, ?, 'sent', ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      id,
      workspaceId,
      client.id,
      number,
      hourlyRate,
      billableHours,
      subtotal,
      discount,
      amount,
      notes,
      dueAt,
      userId
    );

    const insertLine = db.prepare(`
      INSERT INTO invoice_time_entries (invoice_id, time_entry_id, hours) VALUES (?, ?, ?)
    `);
    for (const entry of rows) {
      insertLine.run(id, entry.id, entry.hours);
    }
    return id;
  });

  const invoiceId = tx();
  const created = getInvoiceRow(workspaceId, invoiceId)!;
  logBillingActivity({
    userId,
    workspaceId,
    entityType: "invoice",
    entityId: invoiceId,
    action: "invoice_created",
    description: `Created invoice ${created.number} from ${entryIds.length} accepted timesheet ${entryIds.length === 1 ? "entry" : "entries"}`,
    metadata: { invoice_id: invoiceId, client_id: client.id, entry_count: entryIds.length, number: created.number },
  });
  notifyBillingAudience({
    actorUserId: userId,
    workspaceId,
    clientId: client.id,
    type: "info",
    title: "New invoice",
    message: `Invoice ${created.number} for ${client.name} (${money(created.amount)}) is ready.`,
    entityType: "workspace",
    entityId: workspaceId,
    metadata: { invoice_id: invoiceId, client_id: client.id, action: "view_invoice" },
  });
  return getInvoice(userId, workspaceId, invoiceId);
}

export function updateInvoiceStatus(
  userId: string,
  workspaceId: string,
  invoiceId: string,
  status: InvoiceStatus | string
): InvoiceDetail {
  requirePermission(userId, workspaceId, "billing.manage");
  const existing = getInvoiceRow(workspaceId, invoiceId);
  if (!existing) throw new Error("Invoice not found");
  const next = validateInvoiceStatus(status);
  if (existing.status === next) return getInvoice(userId, workspaceId, invoiceId);
  if (existing.status === "void") throw new Error("Voided invoices cannot be updated");

  if (next === "paid") {
    billingPayments.ensureFullPaymentForMarkedPaid(invoiceId, userId);
  } else if (next === "void") {
    const voidTx = db.transaction(() => {
      billingPayments.clearInvoicePayments(invoiceId);
      db.prepare("DELETE FROM invoice_time_entries WHERE invoice_id = ?").run(invoiceId);
      db.prepare(`
        UPDATE invoices SET status = 'void', updated_at = datetime('now') WHERE id = ?
      `).run(invoiceId);
    });
    voidTx();
  } else if (next === "sent") {
    if (existing.status !== "draft" && existing.status !== "paid") {
      throw new Error("Invoice cannot be marked sent from the current status");
    }
    billingPayments.clearInvoicePayments(invoiceId);
    db.prepare(`
      UPDATE invoices SET status = 'sent', paid_at = NULL, amount_paid = 0, updated_at = datetime('now') WHERE id = ?
    `).run(invoiceId);
  } else {
    throw new Error("Invoice status can only be changed to sent, paid, or void");
  }

  logBillingActivity({
    userId,
    workspaceId,
    entityType: "invoice",
    entityId: invoiceId,
    action: "invoice_status_changed",
    description: `Invoice ${existing.number} marked ${next}`,
    metadata: { invoice_id: invoiceId, from: existing.status, to: next },
  });
  if (next === "sent" || next === "void") {
    notifyBillingAudience({
      actorUserId: userId,
      workspaceId,
      clientId: existing.client_id,
      type: next === "void" ? "warning" : "info",
      title: next === "void" ? "Invoice voided" : "Invoice sent",
      message:
        next === "void"
          ? `Invoice ${existing.number} was voided; hours are unbilled again.`
          : `Invoice ${existing.number} was marked sent.`,
      entityType: "workspace",
      entityId: workspaceId,
      metadata: { invoice_id: invoiceId, client_id: existing.client_id, action: "view_invoice" },
    });
  }
  return getInvoice(userId, workspaceId, invoiceId);
}

export function recordInvoicePayment(
  userId: string,
  workspaceId: string,
  invoiceId: string,
  data: {
    amount?: number;
    method?: string;
    reference?: string;
    note?: string;
    paid_at?: string;
    file?: { filename: string; mimeType: string; content: Buffer };
  }
): InvoiceDetail {
  const existing = getInvoiceRow(workspaceId, invoiceId);
  if (!existing) throw new Error("Invoice not found");

  billingPayments.recordInvoicePaymentEntry(userId, workspaceId, invoiceId, data);

  const refreshed = getInvoiceRow(workspaceId, invoiceId)!;
  const fullyPaid = refreshed.status === "paid";
  logBillingActivity({
    userId,
    workspaceId,
    entityType: "invoice",
    entityId: invoiceId,
    action: fullyPaid ? "invoice_paid" : "invoice_payment_recorded",
    description: fullyPaid
      ? `Invoice ${existing.number} fully paid`
      : `Payment recorded on invoice ${existing.number}`,
    metadata: {
      invoice_id: invoiceId,
      amount: data.amount,
      has_proof: Boolean(data.file),
    },
  });
  notifyBillingAudience({
    actorUserId: userId,
    workspaceId,
    clientId: existing.client_id,
    type: "success",
    title: fullyPaid ? "Invoice paid" : "Payment recorded",
    message: fullyPaid
      ? `Invoice ${existing.number} is fully paid.`
      : `Payment recorded on invoice ${existing.number}.`,
    entityType: "workspace",
    entityId: workspaceId,
    metadata: { invoice_id: invoiceId, client_id: existing.client_id, action: "view_invoice" },
  });
  return getInvoice(userId, workspaceId, invoiceId);
}

export function recordInvoiceRefund(
  userId: string,
  workspaceId: string,
  invoiceId: string,
  data: {
    amount?: number;
    method?: string;
    reference?: string;
    note?: string;
    paid_at?: string;
  }
): InvoiceDetail {
  const existing = getInvoiceRow(workspaceId, invoiceId);
  if (!existing) throw new Error("Invoice not found");

  const refund = billingPayments.recordInvoiceRefundEntry(userId, workspaceId, invoiceId, data);
  const refreshed = getInvoiceRow(workspaceId, invoiceId)!;

  logBillingActivity({
    userId,
    workspaceId,
    entityType: "invoice",
    entityId: invoiceId,
    action: "invoice_refund_recorded",
    description: `Refund of ${refund.amount} recorded on invoice ${existing.number}`,
    metadata: { invoice_id: invoiceId, refund_id: refund.id, amount: refund.amount },
  });
  notifyBillingAudience({
    actorUserId: userId,
    workspaceId,
    clientId: existing.client_id,
    type: "warning",
    title: "Invoice refund",
    message: `A refund of ${refund.amount.toFixed(2)} was recorded on invoice ${existing.number}.`,
    entityType: "workspace",
    entityId: workspaceId,
    metadata: { invoice_id: invoiceId, client_id: existing.client_id, action: "view_invoice" },
  });
  return getInvoice(userId, workspaceId, refreshed.id);
}

export function readInvoicePaymentProof(
  userId: string,
  workspaceId: string,
  invoiceId: string
): { filename: string; mimeType: string; buffer: Buffer } {
  requirePermission(userId, workspaceId, "billing.view");
  const existing = getInvoiceRow(workspaceId, invoiceId);
  if (!existing) throw new Error("Invoice not found");
  if (isClientPortalUser(userId, workspaceId)) {
    assertClientOwnsInvoice(userId, workspaceId, existing.client_id);
  }
  if (!existing.payment_proof_path || !existing.payment_proof_filename) {
    throw new Error("Payment proof not found");
  }
  if (!fs.existsSync(existing.payment_proof_path)) throw new Error("Payment proof missing on disk");
  return {
    filename: existing.payment_proof_filename,
    mimeType: existing.payment_proof_mime || "application/octet-stream",
    buffer: fs.readFileSync(existing.payment_proof_path),
  };
}

export function getBillingSummary(userId: string, workspaceId: string): {
  unbilledHours: number;
  unbilledCount: number;
  acceptedHours: number;
  invoiceCount: number;
  outstandingAmount: number;
  paidAmount: number;
  paymentsRecorded: number;
  partialInvoices: number;
  reimbursementPending: number;
} {
  requirePermission(userId, workspaceId, "billing.view");
  const portalUser = isClientPortalUser(userId, workspaceId);
  const scope = linkedClientSql(userId, workspaceId, "client_id");
  const unbilled = portalUser
    ? { hours: 0, count: 0 }
    : db.prepare(`
    SELECT COALESCE(SUM(te.hours), 0) AS hours, COUNT(*) AS count
    FROM time_entries te
    WHERE te.workspace_id = ?
      AND te.billing_status = 'accepted'
      AND te.id NOT IN (
        SELECT ite.time_entry_id
        FROM invoice_time_entries ite
        INNER JOIN invoices inv ON inv.id = ite.invoice_id
        WHERE inv.status != 'void'
      )
  `).get(workspaceId) as { hours: number; count: number };
  const accepted = portalUser
    ? { hours: 0 }
    : db.prepare(`
    SELECT COALESCE(SUM(hours), 0) AS hours FROM time_entries WHERE workspace_id = ? AND billing_status = 'accepted'
  `).get(workspaceId) as { hours: number };
  const invoices = db.prepare(`
    SELECT
      COUNT(*) AS invoiceCount,
      COALESCE(SUM(CASE WHEN status IN ('sent', 'draft') THEN MAX(0, amount - amount_paid) ELSE 0 END), 0) AS outstandingAmount,
      COALESCE(SUM(amount_paid), 0) AS paidAmount,
      COALESCE(SUM(CASE WHEN amount_paid > 0 AND amount_paid + 0.009 < amount THEN 1 ELSE 0 END), 0) AS partialInvoices
    FROM invoices
    WHERE workspace_id = ? AND status != 'void'${scope.sql}
  `).get(workspaceId, ...scope.params) as {
    invoiceCount: number;
    outstandingAmount: number;
    paidAmount: number;
    partialInvoices: number;
  };

  const paymentsRecorded = db.prepare(`
    SELECT COALESCE(SUM(p.amount), 0) AS total
    FROM invoice_payments p
    INNER JOIN invoices inv ON inv.id = p.invoice_id
    WHERE p.workspace_id = ? AND inv.status != 'void'${scope.sql.replace("client_id", "inv.client_id")}
  `).get(workspaceId, ...scope.params) as { total: number };

  const reimbursementPending = portalUser
    ? { total: 0 }
    : db.prepare(`
      SELECT COALESCE(SUM(amount), 0) AS total
      FROM reimbursements
      WHERE workspace_id = ? AND status IN ('submitted', 'approved')
    `).get(workspaceId) as { total: number };

  return {
    unbilledHours: money(unbilled.hours),
    unbilledCount: unbilled.count,
    acceptedHours: money(accepted.hours),
    invoiceCount: invoices.invoiceCount,
    outstandingAmount: money(invoices.outstandingAmount),
    paidAmount: money(invoices.paidAmount),
    paymentsRecorded: money(paymentsRecorded.total),
    partialInvoices: invoices.partialInvoices,
    reimbursementPending: money(reimbursementPending.total),
  };
}
