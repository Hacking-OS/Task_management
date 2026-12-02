import type { EntityType, Notification } from "../models/types";

export interface NotificationMeta {
  action?: string;
  invitation_token?: string;
  invitation_id?: string;
  role_name?: string;
  workspace_name?: string;
  entity_type?: string;
  entity_id?: string;
  invoice_id?: string;
  entry_ids?: string[];
  status?: string;
}

export function parseNotificationMetadata(notification: Notification): NotificationMeta {
  if (!notification.metadata) return {};
  try {
    return JSON.parse(notification.metadata) as NotificationMeta;
  } catch {
    return {};
  }
}

export function isInviteNotification(notification: Notification): boolean {
  if (notification.type === "invite") return true;
  const meta = parseNotificationMetadata(notification);
  return meta.action === "workspace_invite" && Boolean(meta.invitation_token);
}

export function isAssignmentNotification(notification: Notification): boolean {
  return notification.type === "assignment";
}

export function notificationEntityLink(notification: Notification, portal = false): string | null {
  const meta = parseNotificationMetadata(notification);
  const root = portal ? "/portal" : "";

  if (meta.action === "view_invoice" && typeof meta.invoice_id === "string") {
    return `${root}/billing?invoice=${encodeURIComponent(meta.invoice_id)}`;
  }
  if (meta.action === "view_billing") return `${root}/billing`;
  if (meta.action === "view_timesheets") return `${root}/timesheets`;
  if (meta.action === "view_portal") return "/portal/billing";

  const type = (meta.entity_type as EntityType | undefined) ?? (notification.entity_type as EntityType | null);
  const id = (typeof meta.entity_id === "string" ? meta.entity_id : null) ?? notification.entity_id;

  if (notification.type === "assignment" && type && id) {
    if (type === "task") return `${root}/tasks/${id}`;
    if (type === "issue") return `${root}/issues/${id}`;
    if (type === "subtask") return `${root}/subtasks?subtask_id=${encodeURIComponent(id)}`;
  }

  if (!type || !id) return null;
  if (type === "task") return `${root}/tasks/${id}`;
  if (type === "issue") return `${root}/issues/${id}`;
  if (type === "subtask") return `${root}/subtasks?subtask_id=${encodeURIComponent(id)}`;
  if (type === "workspace") return portal ? `${root}/billing` : `/workspaces/${id}`;
  if (type === "file") return `${root}/files`;
  if (type === "comment") return null;
  return null;
}

export function notificationTypeClass(type: string): string {
  switch (type) {
    case "assignment": return "notif-type-assignment";
    case "invite": return "notif-type-invite";
    case "task": return "notif-type-task";
    case "issue": return "notif-type-issue";
    case "subtask": return "notif-type-subtask";
    case "comment": return "notif-type-comment";
    case "file": return "notif-type-file";
    case "warning": return "notif-type-warning";
    case "success": return "notif-type-success";
    default: return "notif-type-default";
  }
}
