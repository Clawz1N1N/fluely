import { Sidebar } from "@/components/Sidebar";
import { Outlet, useLocation, useNavigate } from "react-router-dom";
import { useEffect } from "react";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { ErrorBoundary } from "react-error-boundary";
import { ErrorLayout } from "./ErrorLayout";
import "./dashboard.css";

export const DashboardLayout = () => {
  const navigate = useNavigate();
  const { pathname } = useLocation();
  useEffect(() => {
    let disposed = false;
    let off: UnlistenFn | undefined;
    void listen<string>("dashboard-navigate", ({ payload }) => {
      if (!disposed && (payload === "/settings" || payload === "/dashboard")) {
        navigate(payload);
      }
    }).then(stop => {
      if (disposed) stop();
      else off = stop;
    }).catch(console.error);
    return () => { disposed = true; off?.(); };
  }, [navigate]);

  // Only macOS overlays the native window controls on the webview.
  const overlayTitlebar = /Macintosh/.test(navigator.userAgent);
  return (
    <div className="fluely-dashboard-canvas flex h-screen w-screen flex-col overflow-hidden">
      {overlayTitlebar && <div className="h-10 shrink-0 select-none" data-tauri-drag-region />}
      <div className="flex min-h-0 flex-1">
        <Sidebar />
        <main className="flex min-w-0 flex-1 flex-col overflow-hidden">
          <ErrorBoundary fallbackRender={() => <ErrorLayout />} resetKeys={[pathname]}>
            <Outlet />
          </ErrorBoundary>
        </main>
      </div>
    </div>
  );
};
