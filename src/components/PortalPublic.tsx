import React, { useState } from "react";
import { 
  School, Lock, Search, BookOpen, Star, Sparkles, ShieldCheck, 
  MapPin, Calendar, Users, Eye, EyeOff, HelpCircle, ArrowRight, Info, Wallet, Coins, Trophy
} from "lucide-react";
import { getKelompok, verifyCredentials, Kelompok } from "@/lib/mockData";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { toast } from "sonner";
import { DirektoriKelompok } from "./DirektoriKelompok";
import { PendanaanPanel } from "./PendanaanPanel";
import { FestivalGenerusContainer } from "./FestivalGenerus/FestivalGenerusContainer";
import { MonevPPGContainer } from "./MonevPPGContainer";
import { RuangBelajarContainer } from "./Kemubalighan/RuangBelajar/RuangBelajarContainer";

interface PortalPublicProps {
  onEnterAdmin: (role: string) => void;
}

export function PortalPublic({ onEnterAdmin }: PortalPublicProps) {
  const [kelompokList] = useState<Kelompok[]>(getKelompok());
  const [searchQuery, setSearchQuery] = useState("");
  const [username, setUsername] = useState(() => {
    if (typeof window !== "undefined") {
      return localStorage.getItem("sim_tpq_logged_user") || "";
    }
    return "";
  });
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [loginError, setLoginError] = useState<string | null>(null);
  const [loginOpen, setLoginOpen] = useState(false);
  const [bgCustomizeOpen, setBgCustomizeOpen] = useState(false);
  const [bgImage, setBgImage] = useState<string>(() => {
    if (typeof window !== "undefined") {
      return localStorage.getItem("sim_tpq_public_bg") || "/mosque_bg.png";
    }
    return "/mosque_bg.png";
  });

  const [failedAttempts, setFailedAttempts] = useState(0);
  const [lockoutUntil, setLockoutUntil] = useState<number | null>(null);

  const handleLoginSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoginError(null);

    // Check rate limit lockout status
    if (lockoutUntil && Date.now() < lockoutUntil) {
      const remainingSecs = Math.ceil((lockoutUntil - Date.now()) / 1000);
      const msg = `Batas percobaan terlampaui! Akses portal masuk dikunci. Silakan coba lagi dalam ${remainingSecs} detik.`;
      setLoginError(msg);
      toast.error(msg);
      return;
    }
    
    const result = verifyCredentials(username, password);

    if (result && result.success) {
      // Issue HttpOnly signed session cookie seamlessly (non-blocking if offline)
      try {
        if (typeof navigator === "undefined" || navigator.onLine !== false) {
          await fetch("/api/auth-session", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ username, password }),
          });
        }
      } catch {
        // Offline fallback: client localStorage still allows immediate portal entry
      }

      setFailedAttempts(0);
      setLockoutUntil(null);
      toast.success(`Login sukses sebagai ${result.role} (Admin ${result.adminNum})!`);
      setLoginOpen(false);
      localStorage.setItem("sim_tpq_logged_user", username.toLowerCase().trim().replace(/[^a-z0-9]/g, ""));
      localStorage.setItem("sim_tpq_active_scope", result.scope);
      localStorage.setItem("sim_tpq_admin_num", String(result.adminNum));
      onEnterAdmin(result.role);
      return;
    }

    let serverErrorMessage: string | null = null;
    // Fallback: Server-side protected verification (e.g. `bendaharadaerah` private account)
    if (typeof navigator === "undefined" || navigator.onLine !== false) {
      try {
        const res = await fetch("/api/auth-session", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ username, password }),
        });
        const json = (await res.json().catch(() => ({}))) as {
          success?: boolean;
          error?: string;
          actor?: { username: string; role: string; scope: string; adminNum: number };
        };
        if (res.ok && json.success && json.actor) {
          setFailedAttempts(0);
          setLockoutUntil(null);
          toast.success(`Login sukses sebagai ${json.actor.role}!`);
          setLoginOpen(false);
          localStorage.setItem("sim_tpq_logged_user", json.actor.username);
          localStorage.setItem("sim_tpq_active_scope", json.actor.scope);
          localStorage.setItem("sim_tpq_admin_num", String(json.actor.adminNum || 1));
          onEnterAdmin(json.actor.role);
          return;
        }
        if (json.error) {
          serverErrorMessage = json.error;
        }
      } catch (err) {
        serverErrorMessage = err instanceof Error ? err.message : "Koneksi server autentikasi gagal.";
      }
    }

    {
      const nextFailCount = failedAttempts + 1;
      setFailedAttempts(nextFailCount);
      
      if (nextFailCount >= 5) {
        const lockDuration = 60 * 1000; // 1 minute lockout
        setLockoutUntil(Date.now() + lockDuration);
        const lockMsg = "Terlalu banyak kegagalan autentikasi! Akses masuk dikunci selama 60 detik.";
        setLoginError(lockMsg);
        toast.error(lockMsg);
      } else {
        const errMsg = serverErrorMessage
          ? `${serverErrorMessage} (Percobaan ke-${nextFailCount}/5)`
          : `Username atau Password salah! Percobaan masuk ke-${nextFailCount} dari batas maksimal 5.`;
        setLoginError(errMsg);
        toast.error(errMsg);
      }
    }
  };

  const filteredKelompok = kelompokList.filter(klp => 
    klp.namaKelompok.toLowerCase().includes(searchQuery.toLowerCase()) ||
    klp.desa.toLowerCase().includes(searchQuery.toLowerCase()) ||
    klp.kecamatan.toLowerCase().includes(searchQuery.toLowerCase())
  );

  return (
    <div 
      style={bgImage !== "none" ? { backgroundImage: `url(${bgImage})`, backgroundAttachment: "fixed" } : undefined}
      className={`min-h-screen text-slate-100 font-sans selection:bg-emerald-500/30 antialiased overflow-x-hidden relative ${bgImage !== "none" ? "bg-cover bg-center" : "bg-slate-950"}`}
    >
      
      {/* Background Dark Overlay for glassmorphism and readability */}
      {bgImage !== "none" && (
        <div className="absolute inset-0 bg-slate-950/85 backdrop-blur-[1.5px] z-0 pointer-events-none" />
      )}
      
      {/* Dynamic Aurora Glow Effects (Bounded to avoid horizontal overflow) */}
      <div className="pointer-events-none absolute inset-0 overflow-hidden z-0" aria-hidden="true">
        <div className="absolute top-0 left-1/4 w-[320px] sm:w-[500px] h-[320px] sm:h-[500px] rounded-full bg-emerald-500/10 blur-[120px] animate-pulse" />
        <div className="absolute top-1/3 right-1/4 w-[360px] sm:w-[600px] h-[360px] sm:h-[600px] rounded-full bg-blue-500/5 blur-[150px]" />
      </div>

      {/* Header (Responsive Glass) */}
      <header className="sticky top-0 z-50 bg-slate-950/85 backdrop-blur-xl border-b border-slate-800/80">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 py-3 sm:py-3.5 flex flex-wrap items-center justify-between gap-2.5 sm:gap-4">
          <div className="flex items-center gap-2.5 sm:gap-3 min-w-0">
            <div className="h-9 w-9 sm:h-10 sm:w-10 rounded-xl bg-gradient-to-tr from-emerald-500 to-teal-700 flex items-center justify-center shadow-lg shadow-emerald-500/20 shrink-0">
              <School className="h-4.5 w-4.5 sm:h-5 sm:w-5 text-white" />
            </div>
            <div className="text-left min-w-0">
              <span className="font-display text-sm sm:text-lg font-extrabold tracking-tight text-white block truncate">
                PPG MAGETAN TIMUR <span className="text-emerald-400">CENTER</span>
              </span>
              <span className="block text-[11px] font-semibold text-slate-400 tracking-wide uppercase">
                Sistem Informasi Monitoring
              </span>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 sm:gap-3 shrink-0">
            {/* Background Customizer */}
            <Dialog open={bgCustomizeOpen} onOpenChange={setBgCustomizeOpen}>
              <DialogTrigger asChild>
                <Button
                  type="button"
                  variant="outline"
                  aria-label="Kustomisasi tampilan latar portal"
                  className="border-slate-800 hover:bg-slate-900 hover:text-white text-slate-300 rounded-xl font-semibold p-2 h-9 w-9 flex items-center justify-center shrink-0 bg-transparent"
                >
                  <Eye className="h-4 w-4" />
                </Button>
              </DialogTrigger>
              <DialogContent className="sm:max-w-[420px] rounded-3xl bg-slate-900 border-slate-800 text-slate-100 p-6 text-left">
                <DialogHeader className="space-y-2">
                  <DialogTitle className="font-display text-lg font-black text-white flex items-center gap-2">
                    <Sparkles className="h-5 w-5 text-emerald-500" /> Kustomisasi Tampilan Portal
                  </DialogTitle>
                  <DialogDescription className="text-xs text-slate-400">
                    Ganti gambar latar belakang portal dengan gambar masjid atau ikon daerah Anda.
                  </DialogDescription>
                </DialogHeader>

                <div className="space-y-4 pt-4">
                  <div className="space-y-2">
                    <label className="text-xs font-bold text-slate-400">Pilih Latar Belakang</label>
                    <div className="grid grid-cols-3 gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          setBgImage("/mosque_bg.png");
                          localStorage.setItem("sim_tpq_public_bg", "/mosque_bg.png");
                          toast.success("Mengaktifkan gambar Masjid daerah default.");
                        }}
                        className={`p-2 rounded-xl border text-xs font-semibold text-center transition-all cursor-pointer ${
                          bgImage === "/mosque_bg.png" ? "border-emerald-500 bg-emerald-500/15 text-white" : "border-slate-800 bg-slate-950 text-slate-300"
                        }`}
                      >
                        Masjid Default
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setBgImage("none");
                          localStorage.setItem("sim_tpq_public_bg", "none");
                          toast.success("Mengaktifkan tema Neon Glow bawaan.");
                        }}
                        className={`p-2 rounded-xl border text-xs font-semibold text-center transition-all cursor-pointer ${
                          bgImage === "none" ? "border-emerald-500 bg-emerald-500/15 text-white" : "border-slate-800 bg-slate-950 text-slate-300"
                        }`}
                      >
                        Neon Glow
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          const custom = localStorage.getItem("sim_tpq_custom_bg_data");
                          if (custom) {
                            setBgImage(custom);
                            localStorage.setItem("sim_tpq_public_bg", custom);
                            toast.success("Mengaktifkan gambar kustom Anda.");
                          } else {
                            toast.error("Belum ada berkas gambar kustom yang diunggah.");
                          }
                        }}
                        className={`p-2 rounded-xl border text-xs font-semibold text-center transition-all cursor-pointer ${
                          bgImage !== "/mosque_bg.png" && bgImage !== "none" ? "border-emerald-500 bg-emerald-500/15 text-white" : "border-slate-800 bg-slate-950 text-slate-300"
                        }`}
                      >
                        Gambar Kustom
                      </button>
                    </div>
                  </div>

                  <div className="space-y-1.5 border-t border-slate-800/80 pt-4">
                    <label htmlFor="portal-bg-upload" className="text-xs font-semibold text-slate-300 block">Unggah Gambar Masjid Anda (.jpg, .png)</label>
                    <Input
                      id="portal-bg-upload"
                      type="file"
                      accept="image/*"
                      onChange={(e) => {
                        const file = e.target.files?.[0];
                        if (!file) return;
                        if (file.size > 2 * 1024 * 1024) {
                          toast.error("Ukuran berkas gambar maksimal 2 MB.");
                          return;
                        }
                        const reader = new FileReader();
                        reader.onload = (event) => {
                          const dataUrl = event.target?.result as string;
                          try {
                            localStorage.setItem("sim_tpq_custom_bg_data", dataUrl);
                            localStorage.setItem("sim_tpq_public_bg", dataUrl);
                            setBgImage(dataUrl);
                            toast.success("Gambar masjid berhasil diunggah dan diterapkan!");
                          } catch (err) {
                            toast.error("Gagal menyimpan gambar (melebihi batas memori lokal).");
                          }
                        };
                        reader.readAsDataURL(file);
                      }}
                      className="rounded-xl border-slate-800 bg-slate-950 text-slate-300 text-xs cursor-pointer"
                    />
                    <span className="text-xs text-slate-400 block">Maksimal 2 MB. Gambar disimpan secara lokal di browser.</span>
                  </div>
                </div>
              </DialogContent>
            </Dialog>

            <a
              href="#ruang-belajar"
              className="hidden lg:inline-flex items-center gap-1.5 bg-teal-500/15 hover:bg-teal-500/25 border border-teal-500/40 text-teal-300 rounded-xl font-semibold text-xs px-3 py-2 transition-all shadow-sm"
            >
              <BookOpen className="h-3.5 w-3.5 text-teal-400" /> Ruang Belajar
            </a>

            <a
              href="#monev-ppg"
              className="hidden sm:inline-flex items-center gap-1.5 bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/40 text-emerald-300 rounded-xl font-semibold text-xs px-3 py-2 transition-all shadow-sm"
            >
              <Calendar className="h-3.5 w-3.5 text-emerald-400" /> MONEV PPG
            </a>

            <a
              href="#festival-generus"
              className="hidden md:inline-flex items-center gap-1.5 bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/40 text-amber-300 rounded-xl font-semibold text-xs px-3 py-2 transition-all shadow-sm"
            >
              <Trophy className="h-3.5 w-3.5 text-amber-400" /> Festival Generus
            </a>

            <Dialog
              open={loginOpen}
              onOpenChange={(open) => {
                setLoginOpen(open);
                if (open) setLoginError(null);
              }}
            >
              <DialogTrigger asChild>
                <Button className="bg-emerald-600 hover:bg-emerald-500 text-white rounded-xl font-semibold gap-1.5 shadow-md shadow-emerald-600/10 text-xs sm:text-sm px-3 sm:px-4 min-h-9">
                  <Lock className="h-3.5 w-3.5 sm:h-4 sm:w-4" /> Portal Monitoring
                </Button>
              </DialogTrigger>
              <DialogContent className="sm:max-w-[440px] rounded-2xl bg-slate-900 border-slate-800 text-slate-100 p-5 sm:p-6">
                <DialogHeader className="space-y-2 text-center">
                  <DialogTitle className="font-display text-lg sm:text-xl font-bold text-white flex items-center justify-center gap-2">
                    <Sparkles className="h-5 w-5 text-emerald-500 shrink-0" /> Masuk PPG MAGETAN TIMUR CENTER
                  </DialogTitle>
                  <DialogDescription className="text-xs sm:text-sm text-slate-300">
                    Masukkan kredensial otorisasi multi-wilayah untuk mengelola platform.
                  </DialogDescription>
                </DialogHeader>

                <form onSubmit={handleLoginSubmit} className="space-y-4 pt-3 text-left">
                  <div className="space-y-1.5">
                    <label htmlFor="login-username" className="text-xs font-semibold text-slate-300 block">Username Operator</label>
                    <Input
                      id="login-username"
                      type="text"
                      autoComplete="username"
                      placeholder="Masukkan username..."
                      required
                      value={username}
                      onChange={(e) => {
                        setUsername(e.target.value);
                        setLoginError(null);
                      }}
                      className="rounded-xl border-slate-800 bg-slate-950 text-slate-100 text-sm py-2 min-h-10 focus:ring-1 focus:ring-emerald-500"
                    />
                    {username.toLowerCase().includes("bendahara") && (
                      <p className="text-[11px] text-emerald-400">
                        Akun Bendahara Daerah memakai username <b>bendaharadaerah</b> dan password khusus yang diatur Super Admin.
                      </p>
                    )}
                  </div>
                  <div className="space-y-1.5">
                    <label htmlFor="login-password" className="text-xs font-semibold text-slate-300 block">Password Keamanan</label>
                    <div className="relative">
                      <Input
                        id="login-password"
                        type={showPassword ? "text" : "password"}
                        autoComplete="current-password"
                        placeholder="Masukkan password..."
                        required
                        value={password}
                        onChange={(e) => {
                          setPassword(e.target.value);
                          setLoginError(null);
                        }}
                        className="rounded-xl border-slate-800 bg-slate-950 text-slate-100 text-sm py-2 pr-10 min-h-10 focus:ring-1 focus:ring-emerald-500"
                      />
                      <button
                        type="button"
                        onClick={() => setShowPassword((prev) => !prev)}
                        aria-label={showPassword ? "Sembunyikan password" : "Lihat password"}
                        className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-200 p-1"
                      >
                        {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                      </button>
                    </div>
                  </div>

                  {loginError && (
                    <div className="rounded-xl border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">
                      {loginError}
                    </div>
                  )}

                  <div className="bg-slate-950/70 border border-slate-800/80 p-3.5 rounded-2xl text-xs text-slate-300 space-y-2 font-sans leading-relaxed">
                    <div className="font-semibold text-slate-200 flex items-center gap-1.5"><Info className="h-4 w-4 text-indigo-400 shrink-0" /> Kredensial Simulator Peran (Password: <code className="text-emerald-400">admin123</code>)</div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 font-mono text-[11px] break-words">
                      <div>Super Admin: <code>superadminharjito/aldi/wanda/deni/oga</code></div>
                      <div>Daerah: <code>daerah1</code></div>
                      <div>Desa: <code>desaselatan1</code></div>
                      <div>Kelompok: <code>adminkaras1</code></div>
                      <div>Admin Festival: <code>adminfestival1</code></div>
                      <div>Dewan Juri: <code>juri1</code> / <code>juri2</code> / <code>juri3</code></div>
                      <div>Operator CC: <code>operatorcc1</code></div>
                      <div>Operator Arena: <code>operatorarena1</code></div>
                      <div>Mubaligh: <code>mubalighkaras1</code></div>
                      <div>Viewer: <code>viewer1</code></div>
                    </div>
                  </div>

                  <Button type="submit" className="w-full bg-emerald-600 hover:bg-emerald-500 text-white rounded-xl py-3 font-bold text-xs mt-2 shadow-md shadow-emerald-600/10">
                    Masuk ke Dashboard
                  </Button>
                </form>
              </DialogContent>
            </Dialog>
          </div>
        </div>
      </header>

      {/* Hero Section (Responsive layout) */}
      <section className="relative py-12 sm:py-20 lg:py-24 flex items-center">
        <div className="absolute inset-0 opacity-[0.02] bg-[linear-gradient(to_right,#ffffff_1px,transparent_1px),linear-gradient(to_bottom,#ffffff_1px,transparent_1px)] bg-[size:32px_32px] pointer-events-none" />
        
        <div className="max-w-7xl mx-auto px-4 sm:px-6 relative z-10 grid grid-cols-1 lg:grid-cols-12 gap-8 lg:gap-12 items-center w-full">
          <div className="lg:col-span-7 space-y-5 text-left min-w-0">
            <Badge className="bg-emerald-500/10 border border-emerald-500/20 text-emerald-300 hover:bg-emerald-500/20 px-3.5 py-1.5 rounded-full text-xs font-semibold tracking-wide uppercase">
              Integrated Monitoring SaaS Platform
            </Badge>
            <h1 className="font-display text-3xl sm:text-4xl lg:text-5xl font-bold tracking-tight leading-[1.15]">
              Satu Pintu Monitoring <br className="hidden sm:inline" />
              <span className="bg-gradient-to-r from-emerald-400 via-teal-400 to-blue-400 bg-clip-text text-transparent">
                30 Kelompok Binaan Wilayah
              </span>
            </h1>
            <p className="text-sm sm:text-base text-slate-300 max-w-xl leading-relaxed font-normal">
              Kelola kurikulum Tri Sukses secara terpusat. Pantau presensi santri berbasis QR Code, penilaian raport, audit ketersediaan sarpras, dan log penugasan mubaligh daerah.
            </p>
            <div className="flex flex-wrap gap-2.5 sm:gap-3 pt-1">
              <Button onClick={() => setLoginOpen(true)} className="bg-emerald-600 hover:bg-emerald-500 text-white px-5 py-2.5 min-h-10 rounded-xl font-semibold shadow-lg shadow-emerald-500/15 transition-all text-sm inline-flex items-center gap-2">
                Akses Dashboard Monitor <ShieldCheck className="h-4 w-4" />
              </Button>
              <a href="#monev-ppg" className="inline-flex items-center justify-center border border-emerald-500/40 bg-emerald-500/15 hover:bg-emerald-500/25 text-emerald-200 px-4 py-2.5 min-h-10 rounded-xl font-semibold text-sm transition-all gap-2 shadow-lg shadow-emerald-500/10">
                <Calendar className="h-4 w-4 text-emerald-400 shrink-0" /> MONEV PPG (18 Agenda)
              </a>
              <a href="#ruang-belajar" className="inline-flex items-center justify-center border border-teal-500/40 bg-teal-500/15 hover:bg-teal-500/25 text-teal-200 px-4 py-2.5 min-h-10 rounded-xl font-semibold text-sm transition-all gap-2 shadow-lg shadow-teal-500/10">
                <BookOpen className="h-4 w-4 text-teal-400 shrink-0" /> Ruang Belajar Mubaligh
              </a>
              <a href="#festival-generus" className="inline-flex items-center justify-center border border-amber-500/40 bg-amber-500/15 hover:bg-amber-500/25 text-amber-200 px-4 py-2.5 min-h-10 rounded-xl font-semibold text-sm transition-all gap-2 shadow-lg shadow-amber-500/10">
                <Trophy className="h-4 w-4 text-amber-400 shrink-0" /> Festival Generus (17 Lomba)
              </a>
              <a href="#pendanaan" className="inline-flex items-center justify-center border border-emerald-500/30 bg-emerald-500/10 hover:bg-emerald-500/20 text-emerald-300 px-4 py-2.5 min-h-10 rounded-xl font-semibold text-sm transition-all gap-2">
                <Wallet className="h-4 w-4 shrink-0" /> Fitur Pendanaan
              </a>
              <a href="#direktori" className="inline-flex items-center justify-center border border-slate-700 hover:bg-slate-900 text-slate-200 px-4 py-2.5 min-h-10 rounded-xl font-semibold text-sm transition-all">
                Direktori 30 Kelompok
              </a>
            </div>
          </div>

          <div className="lg:col-span-5 grid grid-cols-2 gap-3 sm:gap-4 min-w-0">
            <div className="bg-slate-900/50 backdrop-blur-md border border-slate-800 p-4 sm:p-6 rounded-2xl text-center space-y-1 shadow-[0_0_30px_rgba(0,0,0,0.2)]">
              <span className="font-display text-2xl sm:text-3xl font-bold text-white block">30</span>
              <span className="text-xs text-slate-300 font-semibold uppercase tracking-wide block">Kelompok Binaan</span>
            </div>
            <div className="bg-slate-900/50 backdrop-blur-md border border-slate-800 p-4 sm:p-6 rounded-2xl text-center space-y-1 shadow-[0_0_30px_rgba(0,0,0,0.2)]">
              <span className="font-display text-2xl sm:text-3xl font-bold text-emerald-400 block">550+</span>
              <span className="text-xs text-slate-300 font-semibold uppercase tracking-wide block">Santri Generus</span>
            </div>
            <div className="bg-slate-900/50 backdrop-blur-md border border-slate-800 p-4 sm:p-6 rounded-2xl text-center space-y-1 shadow-[0_0_30px_rgba(0,0,0,0.2)]">
              <span className="font-display text-2xl sm:text-3xl font-bold text-blue-400 block">45+</span>
              <span className="text-xs text-slate-300 font-semibold uppercase tracking-wide block">Mubaligh Binaan</span>
            </div>
            <div className="bg-slate-900/50 backdrop-blur-md border border-slate-800 p-4 sm:p-6 rounded-2xl text-center space-y-1 shadow-[0_0_30px_rgba(0,0,0,0.2)]">
              <span className="font-display text-2xl sm:text-3xl font-bold text-amber-400 block">100%</span>
              <span className="text-xs text-slate-300 font-semibold uppercase tracking-wide block">SaaS Sync Luring</span>
            </div>
          </div>
        </div>
      </section>

      {/* Tri Sukses Target Cards */}
      <section className="py-12 sm:py-20 max-w-7xl mx-auto px-4 sm:px-6 text-center relative z-10">
        <div className="max-w-2xl mx-auto mb-10 sm:mb-14 space-y-3">
          <Badge className="bg-emerald-500/10 border border-emerald-500/20 text-emerald-300 rounded-full font-semibold text-xs uppercase tracking-wider">Target Karakter Dasar</Badge>
          <h2 className="font-display text-2xl sm:text-3xl font-bold text-white">
            Tiga Target Pembinaan (Tri Sukses)
          </h2>
          <p className="text-slate-300 text-sm font-normal">
            PPG MAGETAN TIMUR CENTER mengintegrasikan pengawasan indikator keberhasilan kurikulum santri generus.
          </p>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-5 sm:gap-6">
          <Card className="bg-slate-900/50 border-slate-800 shadow-lg rounded-2xl hover:border-slate-700 transition-all text-left">
            <CardHeader className="space-y-3 p-5 sm:p-6">
              <div className="h-11 w-11 rounded-xl bg-emerald-500/10 border border-emerald-500/20 flex items-center justify-center text-emerald-400">
                <BookOpen className="h-5 w-5" />
              </div>
              <CardTitle className="font-display text-lg font-semibold text-white">1. Alim &amp; Faqih</CardTitle>
              <CardDescription className="text-sm text-slate-300 leading-relaxed font-normal">
                Memiliki pemahaman agama yang mendalam, kelancaran tahsin membaca Al-Qur'an, dan penguasaan hukum fiqih ibadah dasar sehari-hari.
              </CardDescription>
            </CardHeader>
          </Card>

          <Card className="bg-slate-900/50 border-slate-800 shadow-lg rounded-2xl hover:border-slate-700 transition-all text-left">
            <CardHeader className="space-y-3 p-5 sm:p-6">
              <div className="h-11 w-11 rounded-xl bg-blue-500/10 border border-blue-500/20 flex items-center justify-center text-blue-400">
                <Star className="h-5 w-5" />
              </div>
              <CardTitle className="font-display text-lg font-semibold text-white">2. Akhlakul Karimah</CardTitle>
              <CardDescription className="text-sm text-slate-300 leading-relaxed font-normal">
                Penerapan 6 Tabiat Luhur (Jujur, Amanah, Mujhid-Muzhid, Rukun, Kompak, Kerjasama yang baik) dalam bersosialisasi dan berbakti.
              </CardDescription>
            </CardHeader>
          </Card>

          <Card className="bg-slate-900/50 border-slate-800 shadow-lg rounded-2xl hover:border-slate-700 transition-all text-left">
            <CardHeader className="space-y-3 p-5 sm:p-6">
              <div className="h-11 w-11 rounded-xl bg-amber-500/10 border border-amber-500/20 flex items-center justify-center text-amber-400">
                <Sparkles className="h-5 w-5" />
              </div>
              <CardTitle className="font-display text-lg font-semibold text-white">3. Mandiri</CardTitle>
              <CardDescription className="text-sm text-slate-300 leading-relaxed font-normal">
                Kemampuan mengurus diri sendiri, melatih keterampilan dasar (life skills), kewirausahaan, serta kemandirian ekonomi sejak dini.
              </CardDescription>
            </CardHeader>
          </Card>
        </div>
      </section>

      {/* Ruang Belajar Mubaligh (Submodul Kemubalighan — Open Access) Section */}
      <section id="ruang-belajar" className="py-12 sm:py-16 border-t border-slate-900/60 relative z-10 bg-slate-950/95">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 relative z-10 text-slate-900 space-y-4">
          <div className="bg-slate-50 rounded-2xl sm:rounded-3xl p-3 sm:p-6 shadow-2xl border border-slate-200 min-w-0 overflow-hidden">
            <RuangBelajarContainer isPublicPortal onRequestLogin={() => setLoginOpen(true)} />
          </div>
        </div>
      </section>

      {/* MONEV PPG Section */}
      <section id="monev-ppg" className="py-12 sm:py-16 border-t border-slate-900/60 relative z-10 bg-slate-950/90">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 relative z-10 text-slate-900 space-y-4">
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 bg-gradient-to-r from-emerald-950/95 via-slate-900/95 to-indigo-950/95 border border-emerald-500/30 rounded-2xl p-4 sm:p-5 text-white shadow-xl">
            <div className="space-y-1.5 min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <Badge className="bg-emerald-500/20 text-emerald-300 border border-emerald-400/30 text-xs font-semibold">
                  DIGITAL MONITORING &amp; EVALUATION
                </Badge>
                <span className="text-xs text-emerald-300 font-medium">4 Desa • 30 Kelompok • 18 Master Agenda Bulanan</span>
              </div>
              <h2 className="font-display text-lg sm:text-2xl font-bold text-white">
                📊 Modul MONEV PPG Magetan Timur
              </h2>
              <p className="text-xs sm:text-sm text-slate-300">
                Pantau progres 18 Agenda Bulanan PPG di seluruh 30 kelompok. Untuk mengisi laporan kelompok (One-Tap Input), mengirim laporan, atau menyetujui laporan, silakan masuk ke Portal Monitoring sesuai akun Anda.
              </p>
            </div>
            <Button
              onClick={() => setLoginOpen(true)}
              className="bg-emerald-600 hover:bg-emerald-500 text-white font-semibold rounded-xl text-xs sm:text-sm px-4 py-2.5 min-h-10 w-full md:w-auto shrink-0 shadow-lg shadow-emerald-600/20"
            >
              <Lock className="h-4 w-4 mr-1.5 shrink-0" /> Login Admin Kelompok / Desa / Daerah
            </Button>
          </div>
          <div className="bg-slate-50 rounded-2xl sm:rounded-3xl p-3 sm:p-6 shadow-2xl border border-slate-200 min-w-0 overflow-hidden">
            <MonevPPGContainer userRole="Viewer" />
          </div>
        </div>
      </section>

      {/* Festival Generus Section */}
      <section id="festival-generus" className="py-12 sm:py-16 border-t border-slate-900/60 relative z-10 bg-slate-950/80">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 relative z-10 text-slate-900 space-y-4">
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 bg-gradient-to-r from-emerald-950/90 via-teal-950/90 to-slate-900/90 border border-emerald-500/30 rounded-2xl p-4 sm:p-5 text-white shadow-xl">
            <div className="space-y-1.5 min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <Badge className="bg-amber-500/20 text-amber-300 border border-amber-400/30 text-xs font-semibold">
                  LIVE COMPETITION ENGINE
                </Badge>
                <span className="text-xs text-emerald-300 font-medium">17 Kategori Lomba • 3 Juri Independen • Cerdas Cermat</span>
              </div>
              <h2 className="font-display text-lg sm:text-2xl font-bold text-white">
                🏆 Modul Festival Generus Caberawit &amp; Remaja
              </h2>
              <p className="text-xs sm:text-sm text-slate-300">
                Mode Publik menampilkan papan skor, jadwal arena, cerdas cermat, dan klasemen juara umum. Untuk mendaftarkan peserta, menilai lomba, atau mengelola arena, silakan masuk ke Portal Monitoring.
              </p>
            </div>
            <Button
              onClick={() => setLoginOpen(true)}
              className="bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold rounded-xl text-xs sm:text-sm px-4 py-2.5 min-h-10 w-full md:w-auto shrink-0 shadow-lg shadow-amber-500/20"
            >
              <Lock className="h-4 w-4 mr-1.5 shrink-0" /> Login Panitia / Juri / Admin Kelompok
            </Button>
          </div>
          <div className="bg-slate-50 rounded-2xl sm:rounded-3xl p-3 sm:p-6 shadow-2xl border border-slate-200 min-w-0 overflow-hidden">
            <FestivalGenerusContainer userRole="Viewer" />
          </div>
        </div>
      </section>

      {/* Fitur Pendanaan Section */}
      <section id="pendanaan" className="py-12 sm:py-16 border-t border-slate-900/60 relative z-10 bg-slate-900/50">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 relative z-10 text-slate-900">
          <div className="bg-white rounded-2xl sm:rounded-3xl p-4 sm:p-8 shadow-2xl border border-slate-100 min-w-0 overflow-hidden">
            <PendanaanPanel userRole="Viewer" />
          </div>
        </div>
      </section>

      {/* Directory 32 Groups Roster */}
      <section id="direktori" className="py-14 sm:py-20 border-t border-b border-slate-900/60 relative z-10 bg-[#0F172A] overflow-hidden">
        {/* Subtle grid pattern background & blur effects */}
        <div className="absolute inset-0 bg-[radial-gradient(ellipse_at_top,_var(--tw-gradient-stops))] from-blue-900/10 via-slate-950/0 to-slate-950/0 opacity-60 pointer-events-none" />
        <div className="max-w-7xl mx-auto px-4 sm:px-6 relative z-10">
          <DirektoriKelompok />
        </div>
      </section>

      {/* Academics Calender & Agenda */}
      <section className="py-14 sm:py-20 max-w-7xl mx-auto px-4 sm:px-6 text-left relative z-10">
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 lg:gap-12 items-start">
          <div className="lg:col-span-5 space-y-5">
            <Badge className="bg-emerald-500/10 border border-emerald-500/20 text-emerald-300 rounded-full font-semibold text-xs uppercase tracking-wider">Kalender Akademik</Badge>
            <h2 className="font-display text-2xl sm:text-3xl font-bold text-white">Agenda Terdekat Daerah</h2>
            <p className="text-slate-300 text-sm font-normal leading-relaxed">
              Jadwal pelaksanaan rapat pembina kurikulum daerah, munaqosah evaluasi santri, dan festival anak shalih sewilayah Magetan Timur Center.
            </p>
            <Button onClick={() => setLoginOpen(true)} className="bg-slate-900 hover:bg-slate-800 border border-slate-700 text-slate-200 px-5 py-2.5 min-h-10 rounded-xl font-semibold text-sm gap-1.5 shadow-sm">
              Kelola Kalender Akademik <ArrowRight className="h-4 w-4" />
            </Button>
          </div>

          <div className="lg:col-span-7 space-y-4">
            <Card className="bg-slate-900/50 border-slate-800 shadow-sm rounded-2xl p-5 flex gap-4 items-start hover:border-slate-700 transition-all">
              <div className="h-10 w-10 rounded-xl bg-emerald-500/10 border border-emerald-500/20 text-emerald-400 flex items-center justify-center shrink-0">
                <Calendar className="h-5 w-5" />
              </div>
              <div className="space-y-1 min-w-0">
                <span className="text-xs text-slate-400 font-mono font-semibold">12 JULI 2026</span>
                <h4 className="text-sm font-semibold text-white">Rapat Koordinasi Dewan Kurikulum PPG</h4>
                <p className="text-xs sm:text-sm text-slate-300 font-normal">Evaluasi materi hafalan dan sinkronisasi log presensi luring semester ganjil.</p>
              </div>
            </Card>

            <Card className="bg-slate-900/50 border-slate-800 shadow-sm rounded-2xl p-5 flex gap-4 items-start hover:border-slate-700 transition-all">
              <div className="h-10 w-10 rounded-xl bg-blue-500/10 border border-blue-500/20 text-blue-400 flex items-center justify-center shrink-0">
                <Calendar className="h-5 w-5" />
              </div>
              <div className="space-y-1 min-w-0">
                <span className="text-xs text-slate-400 font-mono font-semibold">25 JULI 2026</span>
                <h4 className="text-sm font-semibold text-white">Ujian Munaqosah Serentak Wilayah</h4>
                <p className="text-xs sm:text-sm text-slate-300 font-normal">Pengujian lisan materi Al-Qur'an dan Hadits dasar tingkat desa/kelompok.</p>
              </div>
            </Card>
          </div>
        </div>
      </section>

      {/* Footer */}
      <footer className={`border-t border-slate-900/60 py-8 px-4 text-center text-xs text-slate-400 font-semibold uppercase tracking-wider relative z-10 ${bgImage !== "none" ? "bg-slate-950/70" : "bg-slate-950"}`}>
        © 2026 PPG MAGETAN TIMUR CENTER. Hak Cipta Dilindungi Undang-Undang.
      </footer>
    </div>
  );
}
