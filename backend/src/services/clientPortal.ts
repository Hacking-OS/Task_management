import { db } from "../db.js";
import { validateEmail } from "../validation/common.js";
import {
  addMember,
  findUserByEmail,
  ForbiddenError,
  getMembership,
  getWorkspaceRoleSlug,
  requireWorkspaceOwnerOrAdmin,
} from "./authorization.js";
import { getRoleBySlug } from "./workspaceRoles.js";
import type { BillingClient } from "../types.js";
import { logBillingActivity } from "./billingEvents.js";
import { notify } from "./notifications.js";

export interface ClientContact {
  id: string;
  workspace_id: string;
  client_id: string;
  user_id: string;
  created_at: string;
  username?: string;
  email?: string;
  client_name?: string;
}

export function isClientPortalUser(userId: string, workspaceId: string): boolean {
  return getWorkspaceRoleSlug(userId, workspaceId) === "client";
}

export function listLinkedClientIds(userId: string, workspaceId: string): string[] {
  const rows = db.prepare(`
    SELECT client_id FROM workspace_client_contacts
    WHERE workspace_id = ? AND user_id = ?
  `).all(workspaceId, userId) as { client_id: string }[];
  return rows.map((row) => row.client_id);
}

export function assertClientOwnsInvoice(userId: string, workspaceId: string, clientId: string): void {
  const ids = listLinkedClientIds(userId, workspaceId);
  if (!ids.includes(clientId)) {
    throw new ForbiddenError("This invoice is not available in your client portal");
  }
}

export function linkedClientSql(
  userId: string,
  workspaceId: string,
  column: string
): { sql: string; params: string[] } {
  if (!isClientPortalUser(userId, workspaceId)) return { sql: "", params: [] };
  const ids = listLinkedClientIds(userId, workspaceId);
  if (ids.length === 0) return { sql: " AND 1 = 0", params: [] };
  return { sql: ` AND ${column} IN (${ids.map(() => "?").join(",")})`, params: ids };
}

export function canClientAccessTaskId(userId: string, workspaceId: string, taskId: string): boolean {
  const task = db.prepare(`
    SELECT user_id, assignee_id FROM tasks WHERE id = ? AND workspace_id = ?
  `).get(taskId, workspaceId) as { user_id: string; assignee_id: string | null } | undefined;
  if (!task) return false;
  if (task.user_id === userId || task.assignee_id === userId) return true;
  const assigned = db.prepare(`
    SELECT 1 FROM assignments
    WHERE entity_type = 'task' AND entity_id = ? AND assignee_id = ?
  `).get(taskId, userId) as { 1: number } | undefined;
  return Boolean(assigned);
}

export function assertClientCanAccessTask(userId: string, workspaceId: string, taskId: string): void {
  if (!isClientPortalUser(userId, workspaceId)) return;
  if (!canClientAccessTaskId(userId, workspaceId, taskId)) {
    throw new ForbiddenError("This task is not available in your client portal");
  }
}

export function canClientAccessTask(
  userId: string,
  task: { user_id: string; assignee_id?: string | null; assignee_ids?: string[] }
): boolean {
  if (task.user_id === userId || task.assignee_id === userId) return true;
  return (task.assignee_ids ?? []).includes(userId);
}

export function appendClientTaskScope(
  sql: string,
  params: unknown[],
  userId: string,
  workspaceId: string,
  alias = ""
): string {
  if (!isClientPortalUser(userId, workspaceId)) return sql;
  const col = alias ? `${alias}.` : "";
  params.push(userId, userId, userId);
  return `${sql} AND (
    ${col}user_id = ?
    OR ${col}assignee_id = ?
    OR ${col}id IN (
      SELECT entity_id FROM assignments
      WHERE entity_type = 'task' AND assignee_id = ?
    )
  )`;
}

export function appendClientTimesheetScope(
  sql: string,
  params: unknown[],
  userId: string,
  workspaceId: string,
  alias = "te"
): string {
  if (!isClientPortalUser(userId, workspaceId)) return sql;
  params.push(workspaceId, userId, userId, userId, userId, workspaceId);
  return `${sql} AND (
    (${alias}.entity_type = 'task' AND (
      ${alias}.entity_id IN (
        SELECT id FROM tasks
        WHERE workspace_id = ? AND (user_id = ? OR assignee_id = ?)
      )
      OR ${alias}.entity_id IN (
        SELECT entity_id FROM assignments
        WHERE entity_type = 'task' AND assignee_id = ?
      )
    ))
    OR ${alias}.id IN (
      SELECT ite.time_entry_id
      FROM invoice_time_entries ite
      INNER JOIN invoices inv ON inv.id = ite.invoice_id
      INNER JOIN workspace_client_contacts cc
        ON cc.client_id = inv.client_id AND cc.user_id = ?
      WHERE inv.workspace_id = ? AND inv.status != 'void'
    )
  )`;
}

export function getPortalProfile(userId: string, workspaceId: string): {
  is_client: boolean;
  clients: { id: string; name: string; company: string; email: string }[];
} {
  const isClient = isClientPortalUser(userId, workspaceId);
  if (!isClient) return { is_client: false, clients: [] };
  const ids = listLinkedClientIds(userId, workspaceId);
  if (ids.length === 0) return { is_client: true, clients: [] };
  const placeholders = ids.map(() => "?").join(",");
  const clients = db.prepare(`
    SELECT id, name, company, email
    FROM workspace_clients
    WHERE workspace_id = ? AND id IN (${placeholders})
    ORDER BY name COLLATE NOCASE
  `).all(workspaceId, ...ids) as { id: string; name: string; company: string; email: string }[];
  return { is_client: true, clients };
}

export function listClientContacts(actorUserId: string, workspaceId: string): ClientContact[] {
  requireWorkspaceOwnerOrAdmin(actorUserId, workspaceId);
  return db.prepare(`
    SELECT cc.*, u.username, u.email, c.name AS client_name
    FROM workspace_client_contacts cc
    INNER JOIN users u ON u.id = cc.user_id
    INNER JOIN workspace_clients c ON c.id = cc.client_id
    WHERE cc.workspace_id = ?
    ORDER BY c.name COLLATE NOCASE, u.username COLLATE NOCASE
  `).all(workspaceId) as ClientContact[];
}

export function linkClientContact(
  actorUserId: string,
  workspaceId: string,
  data: { client_id: string; email: string }
): ClientContact {
  requireWorkspaceOwnerOrAdmin(actorUserId, workspaceId);
  const client = db.prepare(`
    SELECT * FROM workspace_clients WHERE id = ? AND workspace_id = ?
  `).get(data.client_id, workspaceId) as BillingClient | undefined;
  if (!client) throw new Error("Client not found");
  if (client.status !== "active") throw new Error("Cannot link a portal user to an archived client");
  const email = validateEmail(data.email);
  const user = findUserByEmail(email);
  if (!user) throw new Error("No account exists for that email. Ask them to register first, then link the portal.");

  let membership = getMembership(user.id, workspaceId);
  if (!membership) {
    const role = getRoleBySlug(workspaceId, "client");
    if (!role) throw new Error("Client role is not available in this workspace");
    membership = addMember(workspaceId, user.id, role.id);
  } else if (getWorkspaceRoleSlug(user.id, workspaceId) !== "client") {
    throw new Error("That user already belongs to this workspace in another role");
  }

  const existing = db.prepare(`
    SELECT id FROM workspace_client_contacts WHERE workspace_id = ? AND user_id = ?
  `).get(workspaceId, user.id) as { id: string } | undefined;
  if (existing) throw new Error("This user is already linked to a client in this workspace");

  const id = crypto.randomUUID();
  db.prepare(`
    INSERT INTO workspace_client_contacts (id, workspace_id, client_id, user_id)
    VALUES (?, ?, ?, ?)
  `).run(id, workspaceId, client.id, user.id);

  logBillingActivity({
    userId: actorUserId,
    workspaceId,
    entityType: "client",
    entityId: client.id,
    action: "portal_linked",
    description: `Linked portal user ${user.username ?? email} to client ${client.name}`,
    metadata: { client_id: client.id, contact_id: id, user_id: user.id },
  });
  notify({
    userId: user.id,
    type: "invite",
    title: "Client portal access",
    message: `You can now view bills and tasks for ${client.name} in the client portal.`,
    workspaceId,
    entityType: "workspace",
    entityId: workspaceId,
    metadata: { client_id: client.id, action: "view_portal" },
  });

  return db.prepare(`
    SELECT cc.*, u.username, u.email, c.name AS client_name
    FROM workspace_client_contacts cc
    INNER JOIN users u ON u.id = cc.user_id
    INNER JOIN workspace_clients c ON c.id = cc.client_id
    WHERE cc.id = ?
  `).get(id) as ClientContact;
}

export function unlinkClientContact(actorUserId: string, workspaceId: string, contactId: string): void {
  requireWorkspaceOwnerOrAdmin(actorUserId, workspaceId);
  const row = db.prepare(`
    SELECT cc.id, cc.user_id, cc.client_id, c.name AS client_name
    FROM workspace_client_contacts cc
    INNER JOIN workspace_clients c ON c.id = cc.client_id
    WHERE cc.id = ? AND cc.workspace_id = ?
  `).get(contactId, workspaceId) as
    | { id: string; user_id: string; client_id: string; client_name: string }
    | undefined;
  if (!row) throw new Error("Client portal contact not found");
  logBillingActivity({
    userId: actorUserId,
    workspaceId,
    entityType: "client",
    entityId: row.client_id,
    action: "portal_unlinked",
    description: `Removed client portal access for ${row.client_name}`,
    metadata: { client_id: row.client_id, contact_id: contactId, user_id: row.user_id },
  });
  db.prepare("DELETE FROM workspace_client_contacts WHERE id = ?").run(contactId);
}
