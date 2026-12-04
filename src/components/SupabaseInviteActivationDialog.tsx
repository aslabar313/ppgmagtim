import React, { useEffect, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Lock, ShieldCheck } from "lucide-react";
import { toast } from "sonner";

interface SupabaseInviteActivationDialogProps {
  onActivated: (actor: { username: string; role: string; scope: string; adminNum: number }) => void;
}

export function SupabaseInviteActivationDialog({
  onActivated,
}: SupabaseInviteActivationDialogProps) {
  const [open, setOpen] = useState(false);
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [verifiedEmail, setVerifiedEmail] = useState<string>("");

  useEffect(() => {
    if (typeof window === "undefined") return;
    const hash = window.location.hash || "";
    const search = window.location.search || "";
    const hasInviteParams =
      hash.includes("type=invite") ||
      hash.includes("type=recovery") ||
      (hash.includes("access_token=") && hash.includes("refresh_token=")) ||
      search.includes("code=");

    if (!hasInviteParams) return;

    const { data: sub } = supabase.auth.onAuthStateChange((_event, session) => {
      if (session?.user?.email) {
        setVerifiedEmail(session.user.email);
        setOpen(true);
      }
    });

    supabase.auth
      .getSession()
      .then(({ data }) => {
        if (data?.session?.user?.email) {
          setVerifiedEmail(data.session.user.email);
          setOpen(true);
        }
      })
      .catch(() => {});

    return () => {
      sub?.subscription?.unsubscribe();
    };
  }, []);

  if (!open) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (newPassword.length < 8) {
      toast.error("Password baru minimal 8 karakter.");
      return;
    }
    if (newPassword !== confirmPassword) {
      toast.error("Konfirmasi password tidak cocok.");
      return;
    }

    setSubmitting(true);
    try {
      const { error: updErr } = await supabase.auth.updateUser({ password: newPassword });
      if (updErr) {
        toast.error(`Gagal mengatur password: ${updErr.message}`);
        return;
      }

      const { data: sessData } = await supabase.auth.getSession();
      const accessToken = sessData?.session?.access_token;
      if (!accessToken) {
        toast.error("Sesi aktivasi tidak ditemukan. Silakan login menggunakan email & password baru Anda.");
        setOpen(false);
        return;
      }

      const res = await fetch("/api/auth-session", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ supabaseAccessToken: accessToken }),
      });
      const json = (await res.json().catch(() => ({}))) as {
        success?: boolean;
        actor?: { username: string; role: string; scope: string; adminNum: number };
        error?: string;
      };

      if (!res.ok || !json.success || !json.actor) {
        toast.error(json.error || "Aktivasi sesi server gagal.");
        return;
      }

      // Clean sensitive URL fragment after activation
      window.history.replaceState(null, "", window.location.pathname);
      localStorage.setItem("sim_tpq_logged_user", json.actor.username);
      localStorage.setItem("sim_tpq_active_scope", json.actor.scope);
      localStorage.setItem("sim_tpq_admin_num", String(json.actor.adminNum || 1));
      toast.success("Akun Bendahara Daerah aktif! Password Anda berhasil disimpan.");
      setOpen(false);
      onActivated(json.actor);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[60] bg-slate-950/80 backdrop-blur-sm flex items-center justify-center p-4">
      <form
        onSubmit={handleSubmit}
        role="dialog"
        aria-modal="true"
        aria-label="Aktivasi Akun Bendahara Daerah"
        className="bg-white text-slate-900 rounded-2xl max-w-md w-full p-6 space-y-4 shadow-2xl border border-slate-200 text-left"
      >
        <div className="flex items-center gap-2.5 border-b border-slate-100 pb-3">
          <div className="h-9 w-9 rounded-xl bg-emerald-100 text-emerald-700 flex items-center justify-center shrink-0">
            <ShieldCheck className="h-5 w-5" />
          </div>
          <div>
            <h3 className="font-bold text-base text-slate-900">
              Aktivasi Akun Bendahara Daerah
            </h3>
            <p className="text-xs text-slate-500">
              Email terverifikasi: <b>{verifiedEmail}</b>
            </p>
          </div>
        </div>

        <p className="text-xs text-slate-600">
          Buat password pribadi yang kuat (minimal 8 karakter). Jangan bagikan password Anda kepada siapa pun.
        </p>

        <div className="space-y-3">
          <div className="space-y-1">
            <label className="text-xs font-bold text-slate-700 flex items-center gap-1">
              <Lock className="h-3.5 w-3.5" /> Password Baru
            </label>
            <Input
              type="password"
              required
              minLength={8}
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
              placeholder="Minimal 8 karakter..."
              className="h-10 rounded-xl text-xs"
            />
          </div>
          <div className="space-y-1">
            <label className="text-xs font-bold text-slate-700">Konfirmasi Password Baru</label>
            <Input
              type="password"
              required
              minLength={8}
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
              placeholder="Ulangi password baru..."
              className="h-10 rounded-xl text-xs"
            />
          </div>
        </div>

        <Button
          type="submit"
          disabled={submitting}
          className="w-full h-10 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs"
        >
          {submitting ? "Mengaktifkan Akun..." : "Simpan Password & Masuk Aplikasi"}
        </Button>
      </form>
    </div>
  );
}
