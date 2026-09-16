import type { ReactNode } from "react";
import { Navigate, useLocation } from "react-router-dom";
import { usePermissions } from "../context/PermissionsContext";
import { useWorkspace } from "../context/WorkspaceContext";
import { AppLoadingSkeleton } from "./Skeleton";

export function ClientExperienceGuard({ children }: { children: ReactNode }) {
  const { roleSlug, loading } = usePermissions();
  const { activeWorkspace } = useWorkspace();
  const location = useLocation();

  if (activeWorkspace && (loading || !roleSlug)) {
    return <AppLoadingSkeleton />;
  }

  const isClient = roleSlug === "client";
  const onPortal = location.pathname.startsWith("/portal");

  if (isClient && !onPortal) {
    return <Navigate to="/portal/tasks" replace />;
  }
  if (!isClient && onPortal && roleSlug) {
    return <Navigate to="/dashboard" replace />;
  }

  return children;
}
