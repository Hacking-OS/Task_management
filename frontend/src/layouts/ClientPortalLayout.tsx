import { NavLink, Outlet, useLocation, useNavigate } from "react-router-dom";
import { useAuth } from "../context/AuthContext";
import { usePermissions } from "../context/PermissionsContext";
import { useWorkspace } from "../context/WorkspaceContext";
import { NotificationBell } from "../shared/NotificationBell";
import { PermissionGate } from "../shared/PermissionGate";
import { UserAvatar } from "../shared/UserAvatar";
import { Icon, type IconName } from "../shared/icons/Icon";
import { TablePageSkeleton } from "../shared/Skeleton";

const NAV: { to: string; label: string; icon: IconName; permission?: string }[] = [
  { to: "/portal/tasks", label: "Tasks", icon: "tasks", permission: "task.view" },
  { to: "/portal/timesheets", label: "Timesheets", icon: "tasks", permission: "timesheet.view" },
  { to: "/portal/billing", label: "Bills", icon: "files", permission: "billing.view" },
  { to: "/portal/notifications", label: "Notifications", icon: "notifications", permission: "notification.view" },
];

export function ClientPortalLayout() {
  const { user, logout } = useAuth();
  const { activeWorkspace, loading: wsLoading, switching } = useWorkspace();
  const { hasPermission, roleName, workspaceName } = usePermissions();
  const navigate = useNavigate();
  const location = useLocation();

  if (wsLoading || switching) {
    return <TablePageSkeleton cols={4} filters={0} />;
  }

  const items = NAV.filter((item) => !item.permission || hasPermission(item.permission));
  const pageTitle = (() => {
    const p = location.pathname;
    if (p.startsWith("/portal/tasks")) return "Tasks";
    if (p.startsWith("/portal/timesheets")) return "Timesheets";
    if (p.startsWith("/portal/billing")) return "Bills";
    if (p.startsWith("/portal/notifications")) return "Notifications";
    if (p.startsWith("/portal/settings")) return "Settings";
    return "Client portal";
  })();

  return (
    <div className="app-layout portal-layout">
      <aside className="sidebar">
        <div className="sidebar-brand">
          <span className="sidebar-brand-icon">
            <Icon name="workspaces" size={18} />
          </span>
          <div>
            <strong>Client portal</strong>
            <span>{workspaceName ?? activeWorkspace?.name ?? "Workspace"}</span>
          </div>
        </div>
        <nav className="sidebar-nav">
          <div className="nav-group">
            <span className="nav-group-label">Your work</span>
            {items.map((item) => (
              <NavLink
                key={item.to}
                to={item.to}
                className={({ isActive }) => `nav-link${isActive ? " active" : ""}`}
              >
                <Icon name={item.icon} size={17} className="nav-link-icon" />
                <span>{item.label}</span>
              </NavLink>
            ))}
          </div>
          <div className="nav-group">
            <span className="nav-group-label">Account</span>
            <NavLink
              to="/portal/settings"
              className={({ isActive }) => `nav-link${isActive ? " active" : ""}`}
            >
              <Icon name="settings" size={17} className="nav-link-icon" />
              <span>Settings</span>
            </NavLink>
          </div>
        </nav>
      </aside>

      <div className="main-column">
        <header className="top-header">
          <div className="header-left">
            <h2 className="page-title-sm">{pageTitle}</h2>
            {roleName && (
              <span className="role-chip" title="You are signed in as a client">
                {roleName} · {workspaceName ?? activeWorkspace?.name}
              </span>
            )}
          </div>
          <div className="header-right">
            <NotificationBell />
            <div className="avatar-stack" title={user?.username} onClick={() => navigate("/portal/settings")} role="button">
              <UserAvatar user={user ?? undefined} size="sm" previewable />
            </div>
            <PermissionGate permission="task.create">
              <button type="button" className="btn btn-primary btn-sm btn-icon" onClick={() => navigate("/portal/tasks/create")}>
                <Icon name="plus" size={16} />
                Add Task
              </button>
            </PermissionGate>
            <button type="button" className="btn btn-ghost btn-sm btn-icon" onClick={logout} title="Sign out">
              <Icon name="logout" size={16} />
            </button>
          </div>
        </header>
        <main className="page-content">
          <Outlet />
        </main>
      </div>
    </div>
  );
}
