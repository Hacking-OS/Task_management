import type { Notification, NavigationTarget } from "../types";
import { notificationEntityLink, parseNotificationMetadata } from "./notificationUtils";

export function navigationFromNotification(n: Notification): NavigationTarget | null {
  const href = notificationEntityLink(n, false);
  if (href?.startsWith("/tasks/")) {
    const id = href.split("/tasks/")[1]?.split("?")[0];
    if (id) return { view: "tasks", detail: { kind: "task", id } };
  }
  if (href?.startsWith("/issues/")) {
    const id = href.split("/issues/")[1]?.split("?")[0];
    if (id) return { view: "issues", detail: { kind: "issue", id } };
  }
  if (href?.includes("/billing")) return { view: "notifications" };

  const meta = parseNotificationMetadata(n);
  if (!n.entity_type || !n.entity_id) {
    if (n.type === "workspace" && n.workspace_id) {
      return { view: "workspaces", detail: { kind: "workspace", id: n.workspace_id } };
    }
    if (meta.invoice_id) return { view: "notifications" };
    return { view: "notifications" };
  }

  switch (n.entity_type) {
    case "task":
      return { view: "tasks", detail: { kind: "task", id: n.entity_id } };
    case "issue":
      return { view: "issues", detail: { kind: "issue", id: n.entity_id } };
    case "subtask":
      return { view: "tasks" };
    case "assignment": {
      const et = (meta.entity_type as string | undefined) ?? n.entity_type;
      const eid = (meta.entity_id as string | undefined) ?? n.entity_id;
      if (et === "issue" && eid) return { view: "issues", detail: { kind: "issue", id: eid } };
      if (et === "subtask" && eid) return { view: "tasks" };
      if (eid) return { view: "tasks", detail: { kind: "task", id: eid } };
      return { view: "tasks" };
    }
    case "workspace":
      return { view: "workspaces", detail: { kind: "workspace", id: n.entity_id } };
    case "comment":
    case "file":
      return n.workspace_id
        ? { view: "workspaces", detail: { kind: "workspace", id: n.workspace_id } }
        : { view: "workspaces" };
    default:
      return { view: "notifications" };
  }
}
