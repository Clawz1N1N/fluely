import { BrowserRouter as Router, Routes, Route } from "react-router-dom";
import {lazy, Suspense} from "react";
import {t} from "@/lib/i18n";
import { DashboardLayout } from "@/layouts";
// Native shell windows are selected by label in main.tsx, never by this router.
const Dashboard=lazy(()=>import('@/pages/dashboard'));
const App=lazy(()=>import('@/pages/app'));
const SystemPrompts=lazy(()=>import('@/pages/system-prompts'));
const ViewChat=lazy(()=>import('@/pages/chats/components/View'));
const Settings=lazy(()=>import('@/pages/settings'));
const DevSpace=lazy(()=>import('@/pages/dev'));
const Shortcuts=lazy(()=>import('@/pages/shortcuts'));
const Audio=lazy(()=>import('@/pages/audio'));
const Screenshot=lazy(()=>import('@/pages/screenshot'));
const Chats=lazy(()=>import('@/pages/chats'));
const Responses=lazy(()=>import('@/pages/responses'));

export default function AppRoutes() {
  return (
    <Router>
      <Suspense fallback={<div className="p-6 text-sm text-muted-foreground" role="status">{t('Loading…')}</div>}>
      <Routes>
        <Route path="/" element={<App />} />
        <Route element={<DashboardLayout />}>
          <Route path="/dashboard" element={<Dashboard />} />
          <Route path="/chats" element={<Chats />} />
          <Route path="/system-prompts" element={<SystemPrompts />} />
          <Route path="/chats/view/:conversationId" element={<ViewChat />} />
          <Route path="/shortcuts" element={<Shortcuts />} />
          <Route path="/screenshot" element={<Screenshot />} />
          <Route path="/settings" element={<Settings />} />
          <Route path="/audio" element={<Audio />} />
          <Route path="/responses" element={<Responses />} />
          <Route path="/dev-space" element={<DevSpace />} />
          <Route path="/dev" element={<DevSpace />} />
        </Route>
      </Routes>
      </Suspense>
    </Router>
  );
}
