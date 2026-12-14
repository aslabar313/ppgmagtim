import { createFileRoute } from "@tanstack/react-router";
import { useState, useEffect } from "react";
import { clearFaceTemplateCache } from "@/lib/faceStorage";
import { PortalPublic } from "@/components/PortalPublic";
import { AdminPanel } from "@/components/AdminPanel";
import { SupabaseInviteActivationDialog } from "@/components/SupabaseInviteActivationDialog";

export const Route = createFileRoute("/")({
  head: () => ({
    meta: [
      { title: "PPG MAGETAN TIMUR CENTER — Sistem Informasi Monitoring" },
      {
        name: "description",
        content: "Platform Sistem Informasi Monitoring PPG MAGETAN TIMUR CENTER untuk memonitor aktivitas harian, absensi, kurikulum materi, raport, sarpras, dan WhatsApp center.",
      },
    ],
  }),
  component: Index,
});

function Index() {
  const [adminRole, setAdminRole] = useState<string | null>(null);
  const [isMounted, setIsMounted] = useState(false);

  useEffect(() => {
    setIsMounted(true);
    if (typeof window !== "undefined") {
      const storedRole = localStorage.getItem("sim_tpq_logged_role");
      if (storedRole) {
        setAdminRole(storedRole);
        // Verify server session cookie smoothly if online
        if (navigator.onLine !== false) {
          fetch("/api/auth-session", { method: "GET" })
            .then((r) => r.json())
            .then((json: { authenticated?: boolean; actor?: { role?: string; scope?: string; username?: string } }) => {
              if (json?.authenticated && json.actor?.role) {
                localStorage.setItem("sim_tpq_logged_role", json.actor.role);
                if (json.actor.scope) localStorage.setItem("sim_tpq_active_scope", json.actor.scope);
                if (json.actor.username) localStorage.setItem("sim_tpq_logged_user", json.actor.username);
                setAdminRole(json.actor.role);
              } else if (json && json.authenticated === false) {
                // Legacy pre-session browser tab: return cleanly to login dialog with saved username prefilled
                localStorage.removeItem("sim_tpq_logged_role");
                setAdminRole(null);
              }
            })
            .catch(() => {
              // Offline / transient network error: keep local session active
            });
        }
      }
    }
  }, []);

  const handleLogin = (role: string) => {
    localStorage.setItem("sim_tpq_logged_role", role);
    setAdminRole(role);
  };

  const handleLogout = () => {
    if (typeof window !== "undefined") {
      void fetch("/api/auth-session", { method: "DELETE" }).catch(() => {});
      localStorage.removeItem("sim_tpq_logged_role");
      localStorage.removeItem("sim_tpq_active_scope");
      localStorage.removeItem("sim_tpq_admin_num");
      localStorage.removeItem("sim_tpq_logged_user");
      // Clear biometric & unified attendance caches to prevent cross-user leakage on shared devices
      localStorage.removeItem("sim_tpq_face_templates");
      void clearFaceTemplateCache();
      localStorage.removeItem("sim_tpq_face_profiles");
      localStorage.removeItem("sim_tpq_face_enrollments");
      localStorage.removeItem("sim_tpq_face_scan_events");
      localStorage.removeItem("sim_tpq_presensi_unified_v2");
    }
    setAdminRole(null);
  };

  // Prevent SSR hydration mismatch
  if (!isMounted) {
    return (
      <div className="min-h-screen bg-slate-950 flex flex-col items-center justify-center text-slate-400 font-sans">
        <div className="h-10 w-10 border-4 border-emerald-500 border-t-transparent rounded-full animate-spin mb-4" />
        <span>Menghubungkan ke Portal PPG MAGETAN TIMUR CENTER...</span>
      </div>
    );
  }

  if (adminRole) {
    return <AdminPanel initialRole={adminRole} onLogout={handleLogout} />;
  }

  return (
    <>
      <PortalPublic onEnterAdmin={handleLogin} />
      <SupabaseInviteActivationDialog
        onActivated={(actor) => {
          handleLogin(actor.role);
        }}
      />
    </>
  );
}
