import { db } from "../db.js";
import type { BillingReviewStatus, TimeEntry } from "../types.js";
import { logBillingActivity } from "./billingEvents.js";
import { notify } from "./notifications.js";
import { requirePermission } from "./authorization.js";
import { appendClientTimesheetScope, isClientPortalUser } from "./clientPortal.js";
import { ConflictError } from "./authorizationService.js";
import {
  validateBillingReviewStatus,
  validateDescription,
  validateEntityId,
  validateHours,
  validateIdList,
  validateTimesheetEntityType,
  validateWorkDate,
} from "../validation/common.js";

const ENTRY_SELECT = `
  SELECT te.*, (
    SELECT ite.invoice_id
    FROM invoice_time_entries ite
    INNER JOIN invoices inv ON inv.id = ite.invoice_id
    WHERE ite.time_entry_id = te.id AND inv.status != 'void'
    LIMIT 1
  ) AS invoice_id
  FROM time_entries te
`;

function getEntryRow(entryId: string): TimeEntry | undefined {
  return db.prepare(`${ENTRY_SELECT} WHERE te.id = ?`).get(entryId) as TimeEntry | undefined;
}

function tryHasPermission(userId: string, workspaceId: string, permission: string): boolean {
  try {
    requirePermission(userId, workspaceId, permission);
    return true;
  } catch {
    return false;
  }
}

function assertEntityInWorkspace(
  entityType: "task" | "issue" | "subtask",
  entityId: string,
  workspaceId: string
): void {
  if (entityType === "task") {
    const row = db.prepare("SELECT workspace_id FROM tasks WHERE id = ?").get(entityId) as { workspace_id: string } | undefined;
    if (!row || row.workspace_id !== workspaceId) throw new Error("Task not found in workspace");
    return;
  }
  if (entityType === "issue") {
    const row = db.prepare("SELECT workspace_id FROM issues WHERE id = ?").get(entityId) as { workspace_id: string } | undefined;
    if (!row || row.workspace_id !== workspaceId) throw new Error("Issue not found in workspace");
    return;
  }
  const row = db.prepare("SELECT workspace_id FROM subtasks WHERE id = ?").get(entityId) as { workspace_id: string } | undefined;
  if (!row || row.workspace_id !== workspaceId) throw new Error("Subtask not found in workspace");
}

function assertNotBilled(entry: TimeEntry): void {
  if (entry.invoice_id) {
    throw new ConflictError("Billed time entries cannot be changed. Void the invoice first.");
  }
}

export function listTimeEntries(
  userId: string,
  workspaceId: string,
  filters?: { entity_type?: string; entity_id?: string; user_id?: string; from?: string; to?: string; billing_status?: string }
): TimeEntry[] {
  requirePermission(userId, workspaceId, "timesheet.view");
  const params: unknown[] = [workspaceId];
  let sql = `${ENTRY_SELECT} WHERE te.workspace_id = ?`;

  const portalUser = isClientPortalUser(userId, workspaceId);
  const viewAll = filters?.user_id && filters.user_id !== userId;
  if (portalUser) {
    sql = appendClientTimesheetScope(sql, params, userId, workspaceId);
  } else if (viewAll) {
    requirePermission(userId, workspaceId, "timesheet.view_all");
    sql += " AND te.user_id = ?";
    params.push(filters.user_id);
  } else if (filters?.user_id) {
    sql += " AND te.user_id = ?";
    params.push(filters.user_id);
  } else {
    const canViewAll = tryHasPermission(userId, workspaceId, "timesheet.view_all");
    const canReview = tryHasPermission(userId, workspaceId, "timesheet.review");
    if (!canViewAll && !canReview) {
      sql += " AND te.user_id = ?";
      params.push(userId);
    }
  }

  if (filters?.entity_type) {
    sql += " AND te.entity_type = ?";
    params.push(validateTimesheetEntityType(filters.entity_type));
  }
  if (filters?.entity_id) {
    sql += " AND te.entity_id = ?";
    params.push(validateEntityId(filters.entity_id));
  }
  if (filters?.from) {
    sql += " AND te.work_date >= ?";
    params.push(filters.from);
  }
  if (filters?.to) {
    sql += " AND te.work_date <= ?";
    params.push(filters.to);
  }
  if (filters?.billing_status) {
    sql += " AND te.billing_status = ?";
    params.push(validateBillingReviewStatus(filters.billing_status));
  }

  sql += " ORDER BY te.work_date DESC, te.created_at DESC";
  return db.prepare(sql).all(...params) as TimeEntry[];
}

export function createTimeEntry(
  userId: string,
  workspaceId: string,
  data: {
    entity_type: string;
    entity_id: string;
    work_date: string;
    hours: number;
    description?: string;
  }
): TimeEntry {
  requirePermission(userId, workspaceId, "timesheet.create");
  const entityType = validateTimesheetEntityType(data.entity_type);
  const entityId = validateEntityId(data.entity_id);
  const workDate = validateWorkDate(data.work_date);
  const hours = validateHours(data.hours);
  const description = validateDescription(data.description, 2000);
  assertEntityInWorkspace(entityType, entityId, workspaceId);

  const id = crypto.randomUUID();
  db.prepare(`
    INSERT INTO time_entries (id, user_id, workspace_id, entity_type, entity_id, work_date, hours, description, billing_status)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending')
  `).run(id, userId, workspaceId, entityType, entityId, workDate, hours, description);

  const entry = getEntryRow(id) as TimeEntry;
  logBillingActivity({
    userId,
    workspaceId,
    entityType: "timesheet",
    entityId: entry.id,
    action: "timesheet_logged",
    description: `Logged ${hours}h on ${entityType}`,
    metadata: { entity_type: entityType, entity_id: entityId, hours },
  });
  return entry;
}

export function updateTimeEntry(
  userId: string,
  entryId: string,
  updates: Partial<Pick<TimeEntry, "work_date" | "hours" | "description">>
): TimeEntry {
  const existing = getEntryRow(entryId);
  if (!existing) throw new Error("Time entry not found");
  requirePermission(userId, existing.workspace_id, "timesheet.edit");
  if (existing.user_id !== userId) requirePermission(userId, existing.workspace_id, "timesheet.view_all");
  assertNotBilled(existing);

  const workDate = updates.work_date !== undefined ? validateWorkDate(updates.work_date) : existing.work_date;
  const hours = updates.hours !== undefined ? validateHours(updates.hours) : existing.hours;
  const description = updates.description !== undefined ? validateDescription(updates.description, 2000) : existing.description;
  const hoursOrDateChanged = workDate !== existing.work_date || hours !== existing.hours;
  const nextStatus = hoursOrDateChanged && existing.billing_status !== "pending" ? "pending" : existing.billing_status;
  const reviewedBy = nextStatus === "pending" ? null : existing.reviewed_by;
  const reviewedAt = nextStatus === "pending" ? null : existing.reviewed_at;

  db.prepare(`
    UPDATE time_entries
    SET work_date = ?, hours = ?, description = ?, billing_status = ?, reviewed_by = ?, reviewed_at = ?, updated_at = datetime('now')
    WHERE id = ?
  `).run(workDate, hours, description, nextStatus, reviewedBy, reviewedAt, entryId);

  return getEntryRow(entryId) as TimeEntry;
}

export function deleteTimeEntry(userId: string, entryId: string): void {
  const existing = getEntryRow(entryId);
  if (!existing) throw new Error("Time entry not found");
  requirePermission(userId, existing.workspace_id, "timesheet.delete");
  if (existing.user_id !== userId) requirePermission(userId, existing.workspace_id, "timesheet.view_all");
  assertNotBilled(existing);
  db.prepare("DELETE FROM time_entries WHERE id = ?").run(entryId);
}

export function getTimeSummary(userId: string, workspaceId: string, filters?: { from?: string; to?: string }): { totalHours: number; entryCount: number } {
  requirePermission(userId, workspaceId, "timesheet.view");
  const params: unknown[] = [workspaceId];
  let sql = "SELECT COALESCE(SUM(hours), 0) as totalHours, COUNT(*) as entryCount FROM time_entries te WHERE te.workspace_id = ?";
  if (isClientPortalUser(userId, workspaceId)) {
    sql = appendClientTimesheetScope(sql, params, userId, workspaceId);
  } else if (
    !tryHasPermission(userId, workspaceId, "timesheet.view_all") &&
    !tryHasPermission(userId, workspaceId, "timesheet.review")
  ) {
    sql += " AND te.user_id = ?";
    params.push(userId);
  }
  if (filters?.from) {
    sql += " AND work_date >= ?";
    params.push(filters.from);
  }
  if (filters?.to) {
    sql += " AND work_date <= ?";
    params.push(filters.to);
  }
  return db.prepare(sql).get(...params) as { totalHours: number; entryCount: number };
}

export function reviewTimeEntries(
  userId: string,
  workspaceId: string,
  entryIds: string[],
  status: BillingReviewStatus | string
): TimeEntry[] {
  requirePermission(userId, workspaceId, "timesheet.review");
  const ids = validateIdList(entryIds, "Entries");
  const nextStatus = validateBillingReviewStatus(status);
  const reviewedAt = nextStatus === "pending" ? null : new Date().toISOString().slice(0, 19).replace("T", " ");
  const reviewedBy = nextStatus === "pending" ? null : userId;

  const tx = db.transaction(() => {
    const updated: TimeEntry[] = [];
    for (const id of ids) {
      const existing = getEntryRow(id);
      if (!existing || existing.workspace_id !== workspaceId) throw new Error("Time entry not found");
      assertNotBilled(existing);
      db.prepare(`
        UPDATE time_entries
        SET billing_status = ?, reviewed_by = ?, reviewed_at = ?, updated_at = datetime('now')
        WHERE id = ?
      `).run(nextStatus, reviewedBy, reviewedAt, id);
      updated.push(getEntryRow(id) as TimeEntry);
    }
    return updated;
  });

  const entries = tx();
  const anchorId = entries[0]?.id ?? workspaceId;
  logBillingActivity({
    userId,
    workspaceId,
    entityType: "timesheet",
    entityId: anchorId,
    action: "timesheet_reviewed",
    description: `Marked ${entries.length} time ${entries.length === 1 ? "entry" : "entries"} as ${nextStatus} for billing`,
    metadata: { status: nextStatus, count: entries.length, entry_ids: ids },
  });
  if (nextStatus === "accepted" || nextStatus === "rejected") {
    const perUser = new Map<string, number>();
    for (const entry of entries) {
      perUser.set(entry.user_id, (perUser.get(entry.user_id) ?? 0) + 1);
    }
    for (const [entryUserId, count] of perUser) {
      if (entryUserId === userId) continue;
      notify({
        userId: entryUserId,
        type: nextStatus === "accepted" ? "success" : "warning",
        title: nextStatus === "accepted" ? "Hours accepted" : "Hours rejected",
        message:
          nextStatus === "accepted"
            ? `${count} logged ${count === 1 ? "entry was" : "entries were"} accepted for billing.`
            : `One or more of your logged hours were rejected for billing.`,
        workspaceId,
        entityType: "workspace",
        entityId: workspaceId,
        metadata: { action: "view_timesheets", entry_ids: ids, status: nextStatus },
      });
    }
  }
  return entries;
}

export function reviewTimeEntry(
  userId: string,
  workspaceId: string,
  entryId: string,
  status: BillingReviewStatus | string
): TimeEntry {
  const [entry] = reviewTimeEntries(userId, workspaceId, [validateEntityId(entryId, "Time entry")], status);
  return entry;
}
