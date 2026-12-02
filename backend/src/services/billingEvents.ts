import { db } from "../db.js";
import type { EntityType, NotificationType } from "../types.js";
import { listMembers } from "./authorization.js";
import { ActivityLogger } from "./activityLogger.js";
import { notify } from "./notifications.js";
import { resolvePermission } from "./permissionResolver.js";

export type BillingActivityEntityType = "invoice" | "client" | "timesheet";

const BILLING_PERMS = ["billing.view", "billing.manage"] as const;

export function listBillingNotificationRecipients(
  workspaceId: string,
  clientId?: string,
  excludeUserId?: string
): string[] {
  const ids = new Set<string>();

  if (clientId) {
    const contacts = db.prepare(`
      SELECT user_id FROM workspace_client_contacts
      WHERE workspace_id = ? AND client_id = ?
    `).all(workspaceId, clientId) as { user_id: string }[];
    for (const row of contacts) ids.add(row.user_id);
  }

  for (const member of listMembers(workspaceId)) {
    for (const perm of BILLING_PERMS) {
      const res = resolvePermission(member.user_id, workspaceId, perm);
      if (res.allowed) {
        ids.add(member.user_id);
        break;
      }
    }
  }

  if (excludeUserId) ids.delete(excludeUserId);
  return [...ids];
}

export function notifyBillingAudience(opts: {
  actorUserId: string;
  workspaceId: string;
  clientId?: string;
  type: NotificationType;
  title: string;
  message: string;
  entityType?: EntityType | null;
  entityId?: string | null;
  metadata?: Record<string, unknown>;
}): void {
  const recipients = listBillingNotificationRecipients(opts.workspaceId, opts.clientId, opts.actorUserId);
  for (const userId of recipients) {
    notify({
      userId,
      type: opts.type,
      title: opts.title,
      message: opts.message,
      workspaceId: opts.workspaceId,
      entityType: opts.entityType ?? "workspace",
      entityId: opts.entityId ?? opts.workspaceId,
      metadata: opts.metadata,
    });
  }
}

export function logBillingActivity(opts: {
  userId: string;
  workspaceId: string;
  entityType: BillingActivityEntityType;
  entityId: string | null;
  action: string;
  description: string;
  metadata?: Record<string, unknown>;
}) {
  return ActivityLogger.log({
    userId: opts.userId,
    workspaceId: opts.workspaceId,
    entityType: opts.entityType,
    entityId: opts.entityId,
    action: opts.action,
    description: opts.description,
    metadata: opts.metadata,
  });
}