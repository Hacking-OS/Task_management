import fs from "fs";
import path from "path";
import { db } from "../db.js";
import { logBillingActivity, notifyBillingAudience } from "./billingEvents.js";
import { requirePermission } from "./authorization.js";
import { getWorkspaceStorageDir } from "./workspacePaths.js";
import {
  validateDescription,
  validateMoney,
  validatePaymentProofUpload,
  validateWorkDate,
} from "../validation/common.js";
import { assertValid } from "../validation/errors.js";

export type ReimbursementStatus = "draft" | "submitted" | "approved" | "rejected" | "paid";
export type ReimbursementCategory = "travel" | "meals" | "supplies" | "software" | "other";

export interface Reimbursement {
  id: string;
  workspace_id: string;
  requester_id: string;
  title: string;
  category: ReimbursementCategory;
  amount: number;
  expense_date: string;
  status: ReimbursementStatus;
  notes: string;
  reviewer_id: string | null;
  reviewed_at: string | null;
  review_note: string;
  paid_at: string | null;
  receipt_filename: string | null;
  receipt_mime: string | null;
  receipt_size: number | null;
  receipt_path: string | null;
  created_at: string;
  updated_at: string;
  username?: string;
  reviewer_username?: string;
}

const CATEGORIES = new Set<ReimbursementCategory>(["travel", "meals", "supplies", "software", "other"]);
function row(id: string): Reimbursement | undefined {
  return db.prepare(`
    SELECT r.*, u.username, ru.username AS reviewer_username
    FROM reimbursements r
    INNER JOIN users u ON u.id = r.requester_id
    LEFT JOIN users ru ON ru.id = r.reviewer_id
    WHERE r.id = ?
  `).get(id) as Reimbursement | undefined;
}

function canViewAll(userId: string, workspaceId: string): boolean {
  try {
    requirePermission(userId, workspaceId, "reimbursement.manage");
    return true;
  } catch {
    return false;
  }
}

export function listReimbursements(userId: string, workspaceId: string): Reimbursement[] {
  requirePermission(userId, workspaceId, "reimbursement.view");
  const all = canViewAll(userId, workspaceId);
  const sql = all
    ? `
      SELECT r.*, u.username, ru.username AS reviewer_username
      FROM reimbursements r
      INNER JOIN users u ON u.id = r.requester_id
      LEFT JOIN users ru ON ru.id = r.reviewer_id
      WHERE r.workspace_id = ?
      ORDER BY r.updated_at DESC
    `
    : `
      SELECT r.*, u.username, ru.username AS reviewer_username
      FROM reimbursements r
      INNER JOIN users u ON u.id = r.requester_id
      LEFT JOIN users ru ON ru.id = r.reviewer_id
      WHERE r.workspace_id = ? AND r.requester_id = ?
      ORDER BY r.updated_at DESC
    `;
  return (all ? db.prepare(sql).all(workspaceId) : db.prepare(sql).all(workspaceId, userId)) as Reimbursement[];
}

export function getReimbursement(userId: string, workspaceId: string, id: string): Reimbursement {
  requirePermission(userId, workspaceId, "reimbursement.view");
  const item = row(id);
  if (!item || item.workspace_id !== workspaceId) throw new Error("Reimbursement not found");
  if (!canViewAll(userId, workspaceId) && item.requester_id !== userId) {
    throw new Error("Reimbursement not found");
  }
  return item;
}

function validateCategory(value: unknown): ReimbursementCategory {
  const raw = typeof value === "string" ? value.trim().toLowerCase() : "";
  assertValid(CATEGORIES.has(raw as ReimbursementCategory), "Invalid reimbursement category");
  return raw as ReimbursementCategory;
}

export function createReimbursement(
  userId: string,
  workspaceId: string,
  data: {
    title: string;
    category?: string;
    amount: number;
    expense_date: string;
    notes?: string;
    file?: { filename: string; mimeType: string; content: Buffer };
  }
): Reimbursement {
  requirePermission(userId, workspaceId, "reimbursement.submit");
  const title = validateDescription(data.title, 200);
  assertValid(title.length >= 2, "Title is required");
  const category = validateCategory(data.category ?? "other");
  const amount = validateMoney(data.amount, "Amount");
  const expenseDate = validateWorkDate(data.expense_date);
  const notes = validateDescription(data.notes, 2000);

  let receiptFilename: string | null = null;
  let receiptMime: string | null = null;
  let receiptSize: number | null = null;
  let receiptPath: string | null = null;

  const id = crypto.randomUUID();
  if (data.file) {
    const checked = validatePaymentProofUpload({
      filename: data.file.filename,
      mimeType: data.file.mimeType,
      size: data.file.content.length,
    });
    const dir = path.join(getWorkspaceStorageDir(workspaceId), "reimbursements", id);
    fs.mkdirSync(dir, { recursive: true });
    const stored = path.join(dir, path.basename(checked.filename).replace(/[^a-zA-Z0-9._-]+/g, "_"));
    fs.writeFileSync(stored, data.file.content);
    receiptFilename = checked.filename;
    receiptMime = checked.mimeType;
    receiptSize = data.file.content.length;
    receiptPath = stored;
  }

  db.prepare(`
    INSERT INTO reimbursements (
      id, workspace_id, requester_id, title, category, amount, expense_date, status, notes,
      receipt_filename, receipt_mime, receipt_size, receipt_path
    ) VALUES (?, ?, ?, ?, ?, ?, ?, 'draft', ?, ?, ?, ?, ?)
  `).run(
    id,
    workspaceId,
    userId,
    title,
    category,
    amount,
    expenseDate,
    notes,
    receiptFilename,
    receiptMime,
    receiptSize,
    receiptPath
  );

  return getReimbursement(userId, workspaceId, id);
}

export function submitReimbursement(userId: string, workspaceId: string, id: string): Reimbursement {
  requirePermission(userId, workspaceId, "reimbursement.submit");
  const item = getReimbursement(userId, workspaceId, id);
  assertValid(item.requester_id === userId, "You can only submit your own reimbursements");
  assertValid(item.status === "draft", "Only draft requests can be submitted");
  db.prepare(`
    UPDATE reimbursements SET status = 'submitted', updated_at = datetime('now') WHERE id = ?
  `).run(id);
  logBillingActivity({
    userId,
    workspaceId,
    entityType: "client",
    entityId: workspaceId,
    action: "reimbursement_submitted",
    description: `Submitted reimbursement "${item.title}" (${item.amount})`,
    metadata: { reimbursement_id: id, amount: item.amount },
  });
  notifyBillingAudience({
    actorUserId: userId,
    workspaceId,
    type: "info",
    title: "Reimbursement submitted",
    message: `${item.title} (${item.amount}) awaits review.`,
    entityType: "workspace",
    entityId: workspaceId,
    metadata: { reimbursement_id: id, action: "view_billing" },
  });
  return getReimbursement(userId, workspaceId, id);
}

export function reviewReimbursement(
  userId: string,
  workspaceId: string,
  id: string,
  data: { decision: "approved" | "rejected"; note?: string }
): Reimbursement {
  requirePermission(userId, workspaceId, "reimbursement.manage");
  const item = getReimbursement(userId, workspaceId, id);
  assertValid(item.status === "submitted", "Only submitted requests can be reviewed");
  const reviewNote = validateDescription(data.note, 1000);
  const next = data.decision === "approved" ? "approved" : "rejected";
  db.prepare(`
    UPDATE reimbursements
    SET status = ?, reviewer_id = ?, reviewed_at = datetime('now'), review_note = ?, updated_at = datetime('now')
    WHERE id = ?
  `).run(next, userId, reviewNote, id);

  logBillingActivity({
    userId,
    workspaceId,
    entityType: "client",
    entityId: workspaceId,
    action: `reimbursement_${next}`,
    description: `Reimbursement "${item.title}" ${next}`,
    metadata: { reimbursement_id: id, decision: next },
  });
  return getReimbursement(userId, workspaceId, id);
}

export function markReimbursementPaid(userId: string, workspaceId: string, id: string): Reimbursement {
  requirePermission(userId, workspaceId, "reimbursement.manage");
  const item = getReimbursement(userId, workspaceId, id);
  assertValid(item.status === "approved", "Only approved reimbursements can be marked paid");
  db.prepare(`
    UPDATE reimbursements SET status = 'paid', paid_at = datetime('now'), updated_at = datetime('now') WHERE id = ?
  `).run(id);
  logBillingActivity({
    userId,
    workspaceId,
    entityType: "client",
    entityId: workspaceId,
    action: "reimbursement_paid",
    description: `Paid reimbursement "${item.title}" (${item.amount})`,
    metadata: { reimbursement_id: id, amount: item.amount },
  });
  return getReimbursement(userId, workspaceId, id);
}

export function readReimbursementReceipt(
  userId: string,
  workspaceId: string,
  id: string
): { filename: string; mimeType: string; buffer: Buffer } {
  const item = getReimbursement(userId, workspaceId, id);
  if (!item.receipt_path || !item.receipt_filename) throw new Error("Receipt not found");
  if (!fs.existsSync(item.receipt_path)) throw new Error("Receipt missing on disk");
  return {
    filename: item.receipt_filename,
    mimeType: item.receipt_mime || "application/octet-stream",
    buffer: fs.readFileSync(item.receipt_path),
  };
}

export function reimbursementTotals(workspaceId: string): {
  submittedCount: number;
  submittedAmount: number;
  approvedCount: number;
  approvedAmount: number;
  paidAmount: number;
} {
  const rows = db.prepare(`
    SELECT status, COUNT(*) AS count, COALESCE(SUM(amount), 0) AS total
    FROM reimbursements WHERE workspace_id = ?
    GROUP BY status
  `).all(workspaceId) as { status: ReimbursementStatus; count: number; total: number }[];

  const map = new Map(rows.map((r) => [r.status, r]));
  const submitted = map.get("submitted");
  const approved = map.get("approved");
  const paid = map.get("paid");
  return {
    submittedCount: submitted?.count ?? 0,
    submittedAmount: submitted?.total ?? 0,
    approvedCount: approved?.count ?? 0,
    approvedAmount: approved?.total ?? 0,
    paidAmount: paid?.total ?? 0,
  };
}