import fs from "fs";
import path from "path";
import { db } from "../db.js";
import type { Invoice, PaymentProofMeta } from "../types.js";
import { requirePermission } from "./authorization.js";
import { assertClientOwnsInvoice, isClientPortalUser } from "./clientPortal.js";
import { getWorkspaceStorageDir } from "./workspacePaths.js";
import { validateMoney, validatePaymentNote, validatePaymentProofUpload } from "../validation/common.js";
import { assertValid } from "../validation/errors.js";

export type PaymentMethod = "wire" | "ach" | "card" | "check" | "cash" | "other";
export type InvoicePaymentKind = "payment" | "refund";

export interface InvoicePaymentRow {
  id: string;
  workspace_id: string;
  invoice_id: string;
  kind: InvoicePaymentKind;
  amount: number;
  method: PaymentMethod;
  reference: string;
  note: string;
  paid_at: string;
  proof_filename: string | null;
  proof_mime: string | null;
  proof_size: number | null;
  proof_path: string | null;
  recorded_by: string;
  created_at: string;
  username?: string;
  invoice_number?: string;
  client_name?: string;
}

const PAYMENT_METHODS = new Set<PaymentMethod>(["wire", "ach", "card", "check", "cash", "other"]);

export function validatePaymentMethod(method: unknown): PaymentMethod {
  const value = typeof method === "string" ? method.trim().toLowerCase() : "";
  assertValid(PAYMENT_METHODS.has(value as PaymentMethod), "Invalid payment method");
  return value as PaymentMethod;
}

function money(value: number): number {
  return Math.round(value * 100) / 100;
}

function sanitizeFilename(name: string): string {
  return path.basename(name).replace(/[^a-zA-Z0-9._-]+/g, "_").slice(0, 200) || "proof";
}

function removeProof(filePath: string | null | undefined): void {
  if (filePath && fs.existsSync(filePath)) fs.unlinkSync(filePath);
}

export function sumInvoicePayments(invoiceId: string): number {
  const row = db.prepare(`
    SELECT COALESCE(SUM(
      CASE WHEN COALESCE(kind, 'payment') = 'refund' THEN -amount ELSE amount END
    ), 0) AS total
    FROM invoice_payments WHERE invoice_id = ?
  `).get(invoiceId) as { total: number };
  return money(row.total);
}

export function syncInvoicePaidState(invoice: Invoice): void {
  const paidTotal = sumInvoicePayments(invoice.id);
  const balance = money(Math.max(0, invoice.amount - paidTotal));
  let status = invoice.status;
  let paidAt = invoice.paid_at;

  if (invoice.status === "void") return;

  if (paidTotal <= 0) {
    if (status === "paid") status = "sent";
    paidAt = null;
  } else if (paidTotal + 0.009 >= invoice.amount) {
    status = "paid";
    paidAt = paidAt ?? new Date().toISOString();
  } else {
    status = "sent";
    paidAt = null;
  }

  db.prepare(`
    UPDATE invoices
    SET amount_paid = ?, status = ?, paid_at = ?, updated_at = datetime('now')
    WHERE id = ?
  `).run(paidTotal, status, paidAt, invoice.id);
}

export function listInvoicePayments(userId: string, workspaceId: string, invoiceId: string): InvoicePaymentRow[] {
  requirePermission(userId, workspaceId, "billing.view");
  const invoice = db.prepare(`
    SELECT * FROM invoices WHERE id = ? AND workspace_id = ?
  `).get(invoiceId, workspaceId) as Invoice | undefined;
  if (!invoice) throw new Error("Invoice not found");
  if (isClientPortalUser(userId, workspaceId)) {
    assertClientOwnsInvoice(userId, workspaceId, invoice.client_id);
  }
  return db.prepare(`
    SELECT p.*, u.username
    FROM invoice_payments p
    INNER JOIN users u ON u.id = p.recorded_by
    WHERE p.invoice_id = ?
    ORDER BY p.paid_at DESC, p.created_at DESC
  `).all(invoiceId) as InvoicePaymentRow[];
}

export function listWorkspacePayments(
  userId: string,
  workspaceId: string,
  limit = 100
): InvoicePaymentRow[] {
  requirePermission(userId, workspaceId, "billing.view");
  const scope = isClientPortalUser(userId, workspaceId)
    ? db.prepare(`
        SELECT client_id FROM workspace_client_contacts WHERE workspace_id = ? AND user_id = ?
      `).all(workspaceId, userId) as { client_id: string }[]
    : null;
  if (scope && scope.length === 0) return [];

  let sql = `
    SELECT p.*, u.username, inv.number AS invoice_number, c.name AS client_name
    FROM invoice_payments p
    INNER JOIN users u ON u.id = p.recorded_by
    INNER JOIN invoices inv ON inv.id = p.invoice_id
    INNER JOIN workspace_clients c ON c.id = inv.client_id
    WHERE p.workspace_id = ?
  `;
  const params: unknown[] = [workspaceId];
  if (scope) {
    const ids = scope.map((r) => r.client_id);
    sql += ` AND inv.client_id IN (${ids.map(() => "?").join(",")})`;
    params.push(...ids);
  }
  sql += " ORDER BY p.paid_at DESC, p.created_at DESC LIMIT ?";
  params.push(limit);
  return db.prepare(sql).all(...params) as InvoicePaymentRow[];
}

export function recordInvoicePaymentEntry(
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
): InvoicePaymentRow {
  try {
    requirePermission(userId, workspaceId, "billing.manage");
  } catch {
    requirePermission(userId, workspaceId, "billing.pay");
  }

  const invoice = db.prepare(`
    SELECT * FROM invoices WHERE id = ? AND workspace_id = ?
  `).get(invoiceId, workspaceId) as Invoice | undefined;
  if (!invoice) throw new Error("Invoice not found");
  if (invoice.status === "void") throw new Error("Voided invoices cannot accept payments");
  if (isClientPortalUser(userId, workspaceId)) {
    assertClientOwnsInvoice(userId, workspaceId, invoice.client_id);
  }

  const alreadyPaid = sumInvoicePayments(invoiceId);
  const balance = money(Math.max(0, invoice.amount - alreadyPaid));

  if (balance < 0.01) {
    const paymentNote = validatePaymentNote(data.note);
    if (!data.file && !paymentNote) {
      throw new Error("Invoice is already fully paid");
    }
    let proofFilename = invoice.payment_proof_filename;
    let proofMime = invoice.payment_proof_mime;
    let proofSize = invoice.payment_proof_size;
    let proofPath = invoice.payment_proof_path;
    if (data.file) {
      const checked = validatePaymentProofUpload({
        filename: data.file.filename,
        mimeType: data.file.mimeType,
        size: data.file.content.length,
      });
      const dir = path.join(getWorkspaceStorageDir(workspaceId), "invoice-payments", invoiceId);
      fs.mkdirSync(dir, { recursive: true });
      const stored = path.join(dir, `${crypto.randomUUID()}-${sanitizeFilename(checked.filename)}`);
      fs.writeFileSync(stored, data.file.content);
      removeProof(proofPath);
      proofFilename = checked.filename;
      proofMime = checked.mimeType;
      proofSize = data.file.content.length;
      proofPath = stored;
    }
    db.prepare(`
      UPDATE invoices
      SET payment_note = ?, payment_proof_filename = ?, payment_proof_mime = ?, payment_proof_size = ?,
          payment_proof_path = ?, updated_at = datetime('now')
      WHERE id = ?
    `).run(paymentNote, proofFilename, proofMime, proofSize, proofPath, invoiceId);

    const last = db.prepare(`
      SELECT p.*, u.username FROM invoice_payments p
      INNER JOIN users u ON u.id = p.recorded_by
      WHERE p.invoice_id = ? ORDER BY p.created_at DESC LIMIT 1
    `).get(invoiceId) as InvoicePaymentRow | undefined;
    if (last) return last;
    throw new Error("Invoice is already fully paid");
  }

  const amount = data.amount !== undefined ? validateMoney(data.amount, "Amount") : balance;
  assertValid(amount >= 0.01, "Payment amount must be at least 0.01");
  assertValid(amount <= balance + 0.009, "Payment cannot exceed the invoice balance");

  const method = validatePaymentMethod(data.method ?? "other");
  const reference = typeof data.reference === "string" ? data.reference.trim().slice(0, 120) : "";
  const note = validatePaymentNote(data.note);
  const paidAt =
    typeof data.paid_at === "string" && data.paid_at.trim() !== ""
      ? data.paid_at.trim()
      : new Date().toISOString();

  let proofFilename: string | null = null;
  let proofMime: string | null = null;
  let proofSize: number | null = null;
  let proofPath: string | null = null;

  if (data.file) {
    const checked = validatePaymentProofUpload({
      filename: data.file.filename,
      mimeType: data.file.mimeType,
      size: data.file.content.length,
    });
    const dir = path.join(getWorkspaceStorageDir(workspaceId), "invoice-payments", invoiceId);
    fs.mkdirSync(dir, { recursive: true });
    const stored = path.join(dir, `${crypto.randomUUID()}-${sanitizeFilename(checked.filename)}`);
    fs.writeFileSync(stored, data.file.content);
    proofFilename = checked.filename;
    proofMime = checked.mimeType;
    proofSize = data.file.content.length;
    proofPath = stored;
  }

  const paymentId = crypto.randomUUID();
  db.prepare(`
    INSERT INTO invoice_payments (
      id, workspace_id, invoice_id, kind, amount, method, reference, note, paid_at,
      proof_filename, proof_mime, proof_size, proof_path, recorded_by
    ) VALUES (?, ?, ?, 'payment', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    paymentId,
    workspaceId,
    invoiceId,
    amount,
    method,
    reference,
    note,
    paidAt,
    proofFilename,
    proofMime,
    proofSize,
    proofPath,
    userId
  );

  db.prepare(`
    UPDATE invoices
    SET payment_note = ?,
        payment_proof_filename = COALESCE(?, payment_proof_filename),
        payment_proof_mime = COALESCE(?, payment_proof_mime),
        payment_proof_size = COALESCE(?, payment_proof_size),
        payment_proof_path = COALESCE(?, payment_proof_path),
        updated_at = datetime('now')
    WHERE id = ?
  `).run(note, proofFilename, proofMime, proofSize, proofPath, invoiceId);

  const updated = db.prepare(`SELECT * FROM invoices WHERE id = ?`).get(invoiceId) as Invoice;
  syncInvoicePaidState(updated);

  return db.prepare(`
    SELECT p.*, u.username FROM invoice_payments p
    INNER JOIN users u ON u.id = p.recorded_by WHERE p.id = ?
  `).get(paymentId) as InvoicePaymentRow;
}

export function readPaymentProof(
  userId: string,
  workspaceId: string,
  paymentId: string
): { filename: string; mimeType: string; buffer: Buffer } {
  requirePermission(userId, workspaceId, "billing.view");
  const row = db.prepare(`
    SELECT p.*, inv.client_id
    FROM invoice_payments p
    INNER JOIN invoices inv ON inv.id = p.invoice_id
    WHERE p.id = ? AND p.workspace_id = ?
  `).get(paymentId, workspaceId) as InvoicePaymentRow & { client_id: string } | undefined;
  if (!row) throw new Error("Payment not found");
  if (isClientPortalUser(userId, workspaceId)) {
    assertClientOwnsInvoice(userId, workspaceId, row.client_id);
  }
  if (!row.proof_path || !row.proof_filename) throw new Error("Payment proof not found");
  if (!fs.existsSync(row.proof_path)) throw new Error("Payment proof missing on disk");
  return {
    filename: row.proof_filename,
    mimeType: row.proof_mime || "application/octet-stream",
    buffer: fs.readFileSync(row.proof_path),
  };
}

export function paymentProofMeta(row: InvoicePaymentRow): PaymentProofMeta | null {
  if (!row.proof_filename) return null;
  return {
    filename: row.proof_filename,
    mime_type: row.proof_mime ?? "",
    size: row.proof_size ?? 0,
  };
}

export function ensureFullPaymentForMarkedPaid(invoiceId: string, userId: string): void {
  const invoice = db.prepare(`SELECT * FROM invoices WHERE id = ?`).get(invoiceId) as Invoice | undefined;
  if (!invoice) return;
  const total = sumInvoicePayments(invoiceId);
  if (total + 0.009 >= invoice.amount) {
    syncInvoicePaidState(invoice);
    return;
  }
  const remainder = money(invoice.amount - total);
  if (remainder < 0.01) return;
  db.prepare(`
    INSERT INTO invoice_payments (
      id, workspace_id, invoice_id, kind, amount, method, reference, note, paid_at, recorded_by
    ) VALUES (?, ?, ?, 'payment', ?, 'other', '', '', datetime('now'), ?)
  `).run(crypto.randomUUID(), invoice.workspace_id, invoiceId, remainder, userId);
  syncInvoicePaidState(invoice);
}

export function recordInvoiceRefundEntry(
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
): InvoicePaymentRow {
  requirePermission(userId, workspaceId, "billing.manage");
  if (isClientPortalUser(userId, workspaceId)) {
    throw new Error("Clients cannot record refunds. Contact your workspace billing manager.");
  }

  const invoice = db.prepare(`
    SELECT * FROM invoices WHERE id = ? AND workspace_id = ?
  `).get(invoiceId, workspaceId) as Invoice | undefined;
  if (!invoice) throw new Error("Invoice not found");
  if (invoice.status === "void") throw new Error("Voided invoices cannot be refunded");

  const paidNet = sumInvoicePayments(invoiceId);
  assertValid(paidNet >= 0.01, "No payments to refund on this invoice");

  const amount = data.amount !== undefined ? validateMoney(data.amount, "Refund amount") : paidNet;
  assertValid(amount >= 0.01, "Refund amount must be at least 0.01");
  assertValid(amount <= paidNet + 0.009, "Refund cannot exceed collected amount on this invoice");

  const method = validatePaymentMethod(data.method ?? "other");
  const reference = typeof data.reference === "string" ? data.reference.trim().slice(0, 120) : "";
  const note = validatePaymentNote(data.note);
  const paidAt =
    typeof data.paid_at === "string" && data.paid_at.trim() !== ""
      ? data.paid_at.trim()
      : new Date().toISOString();

  const refundId = crypto.randomUUID();
  db.prepare(`
    INSERT INTO invoice_payments (
      id, workspace_id, invoice_id, kind, amount, method, reference, note, paid_at, recorded_by
    ) VALUES (?, ?, ?, 'refund', ?, ?, ?, ?, ?, ?)
  `).run(refundId, workspaceId, invoiceId, amount, method, reference, note, paidAt, userId);

  const updated = db.prepare(`SELECT * FROM invoices WHERE id = ?`).get(invoiceId) as Invoice;
  syncInvoicePaidState(updated);

  return db.prepare(`
    SELECT p.*, u.username FROM invoice_payments p
    INNER JOIN users u ON u.id = p.recorded_by WHERE p.id = ?
  `).get(refundId) as InvoicePaymentRow;
}

export function clearInvoicePayments(invoiceId: string): void {
  const rows = db.prepare(`SELECT proof_path FROM invoice_payments WHERE invoice_id = ?`).all(invoiceId) as {
    proof_path: string | null;
  }[];
  for (const row of rows) removeProof(row.proof_path);
  db.prepare(`DELETE FROM invoice_payments WHERE invoice_id = ?`).run(invoiceId);
  db.prepare(`
    UPDATE invoices SET amount_paid = 0, payment_note = '', payment_proof_filename = NULL,
      payment_proof_mime = NULL, payment_proof_size = NULL, payment_proof_path = NULL
    WHERE id = ?
  `).run(invoiceId);
}