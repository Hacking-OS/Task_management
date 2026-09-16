import { useLocation } from "react-router-dom";

export function useAppPaths() {
  const { pathname } = useLocation();
  const portal = pathname.startsWith("/portal");
  const root = portal ? "/portal" : "";
  return {
    portal,
    home: portal ? "/portal" : "/dashboard",
    tasks: `${root}/tasks`,
    taskCreate: `${root}/tasks/create`,
    task: (id: string) => `${root}/tasks/${id}`,
    taskEdit: (id: string) => `${root}/tasks/${id}/edit`,
    timesheets: `${root}/timesheets`,
    billing: `${root}/billing`,
    notifications: portal ? "/portal/notifications" : "/notifications",
    settings: portal ? "/portal/settings" : "/settings",
  };
}
