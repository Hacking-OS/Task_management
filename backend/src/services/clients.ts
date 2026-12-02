import { db } from "../db.js";
import type { BillingClient } from "../types.js";
import { logBillingActivity, notifyBillingAudience } from "./billingEvents.js";
import { requirePermission, requireWorkspaceOwnerOrAdmin } from "./authorization.js";
import { isClientPortalUser, linkedClientSql } from "./clientPortal.js";
import {
  validateDescription,
  validateHourlyRate,
  validateOptionalEmail,
  validateTitle,
} from "../validation/common.js";
import { assertValid } from "../validation/errors.js";

function getClientRow(workspaceId: string, clientId: string): BillingClient | undefined {
  return db.prepare(`
    SELECT * FROM workspace_clients WHERE id = ? AND workspace_id = ?
  `).get(clientId, workspaceId) as BillingClient | undefined;
}

export function listClients(
  userId: string,
  workspaceId: string,
  filters?: { status?: "active" | "archived" | "all" }
): BillingClient[] {
  requirePermission(userId, workspaceId, "billing.view");
  const scope = linkedClientSql(userId, workspaceId, "id");
  const status = filters?.status ?? "active";
  if (status === "all") {
    return db.prepare(`
      SELECT * FROM workspace_clients WHERE workspace_id = ?${scope.sql} ORDER BY name COLLATE NOCASE
    `).all(workspaceId, ...scope.params) as BillingClient[];
  }
  assertValid(status === "active" || status === "archived", "Client status must be active, archived, or all");
  return db.prepare(`
    SELECT * FROM workspace_clients WHERE workspace_id = ? AND status = ?${scope.sql} ORDER BY name COLLATE NOCASE
  `).all(workspaceId, status, ...scope.params) as BillingClient[];
}

export function getClient(userId: string, workspaceId: string, clientId: string): BillingClient {
  requirePermission(userId, workspaceId, "billing.view");
  const client = getClientRow(workspaceId, clientId);
  if (!client) throw new Error("Client not found");
  if (isClientPortalUser(userId, workspaceId)) {
    const scope = linkedClientSql(userId, workspaceId, "id");
    if (scope.params.length === 0 || !scope.params.includes(clientId)) {
      throw new Error("Client not found");
    }
  }
  return client;
}

export function createClient(
  userId: string,
  workspaceId: string,
  data: { name: string; email?: string; company?: string; hourly_rate?: number; notes?: string }
): BillingClient {
  requireWorkspaceOwnerOrAdmin(userId, workspaceId);
  const name = validateTitle(data.name, "Client name");
  const email = validateOptionalEmail(data.email);
  const company = validateDescription(data.company, 200);
  const notes = validateDescription(data.notes, 2000);
  const hourlyRate = data.hourly_rate === undefined || data.hourly_rate === null || data.hourly_rate === 0
    ? 0
    : validateHourlyRate(data.hourly_rate);

  const existing = db.prepare(`
    SELECT id FROM workspace_clients WHERE workspace_id = ? AND name = ? COLLATE NOCASE
  `).get(workspaceId, name) as { id: string } | undefined;
  if (existing) throw new Error("A client with this name already exists");

  const id = crypto.randomUUID();
  db.prepare(`
    INSERT INTO workspace_clients (id, workspace_id, name, email, company, hourly_rate, notes)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(id, workspaceId, name, email, company, hourlyRate, notes);

  logBillingActivity({
    userId,
    workspaceId,
    entityType: "client",
    entityId: id,
    action: "client_created",
    description: `Created billing client ${name}`,
    metadata: { client_id: id, hourly_rate: hourlyRate },
  });
  notifyBillingAudience({
    actorUserId: userId,
    workspaceId,
    type: "info",
    title: "Billing client added",
    message: `Client "${name}" was added to the workspace.`,
    entityType: "workspace",
    entityId: workspaceId,
    metadata: { client_id: id, action: "view_billing" },
  });
  return getClientRow(workspaceId, id) as BillingClient;
}

export function updateClient(
  userId: string,
  workspaceId: string,
  clientId: string,
  updates: Partial<Pick<BillingClient, "name" | "email" | "company" | "hourly_rate" | "notes" | "status">>
): BillingClient {
  requireWorkspaceOwnerOrAdmin(userId, workspaceId);
  const existing = getClientRow(workspaceId, clientId);
  if (!existing) throw new Error("Client not found");

  const name = updates.name !== undefined ? validateTitle(updates.name, "Client name") : existing.name;
  const email = updates.email !== undefined ? validateOptionalEmail(updates.email) : existing.email;
  const company = updates.company !== undefined ? validateDescription(updates.company, 200) : existing.company;
  const notes = updates.notes !== undefined ? validateDescription(updates.notes, 2000) : existing.notes;
  const hourlyRate = updates.hourly_rate !== undefined
    ? (updates.hourly_rate === 0 ? 0 : validateHourlyRate(updates.hourly_rate))
    : existing.hourly_rate;
  const status = updates.status ?? existing.status;
  assertValid(status === "active" || status === "archived", "Client status must be active or archived");

  if (name.toLowerCase() !== existing.name.toLowerCase()) {
    const clash = db.prepare(`
      SELECT id FROM workspace_clients WHERE workspace_id = ? AND name = ? COLLATE NOCASE AND id != ?
    `).get(workspaceId, name, clientId) as { id: string } | undefined;
    if (clash) throw new Error("A client with this name already exists");
  }

  db.prepare(`
    UPDATE workspace_clients
    SET name = ?, email = ?, company = ?, hourly_rate = ?, notes = ?, status = ?, updated_at = datetime('now')
    WHERE id = ?
  `).run(name, email, company, hourlyRate, notes, status, clientId);

  logBillingActivity({
    userId,
    workspaceId,
    entityType: "client",
    entityId: clientId,
    action: status !== existing.status && status === "archived" ? "client_archived" : "client_updated",
    description:
      status !== existing.status && status === "archived"
        ? `Archived billing client ${name}`
        : `Updated billing client ${name}`,
    metadata: { client_id: clientId, status },
  });
  if (status !== existing.status && status === "archived") {
    notifyBillingAudience({
      actorUserId: userId,
      workspaceId,
      clientId,
      type: "warning",
      title: "Client archived",
      message: `Billing client "${name}" was archived.`,
      entityType: "workspace",
      entityId: workspaceId,
      metadata: { client_id: clientId, action: "view_billing" },
    });
  }
  return getClientRow(workspaceId, clientId) as BillingClient;
}

export function deleteClient(userId: string, workspaceId: string, clientId: string): void {
  requireWorkspaceOwnerOrAdmin(userId, workspaceId);
  const existing = getClientRow(workspaceId, clientId);
  if (!existing) throw new Error("Client not found");
  const invoiceCount = db.prepare(`
    SELECT COUNT(*) AS c FROM invoices WHERE client_id = ?
  `).get(clientId) as { c: number };
  if (invoiceCount.c > 0) {
    throw new Error("Cannot delete a client with invoices. Archive the client instead.");
  }
  logBillingActivity({
    userId,
    workspaceId,
    entityType: "client",
    entityId: clientId,
    action: "client_deleted",
    description: `Deleted billing client ${existing.name}`,
    metadata: { client_id: clientId },
  });
  db.prepare("DELETE FROM workspace_clients WHERE id = ?").run(clientId);
}
