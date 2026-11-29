import React, { Component, type ErrorInfo, type ReactNode, useState } from "react";
import { MonevAgendaBulananPanel } from "./MonevAgendaBulananPanel";
import { MonitoringMubalighPanel } from "./MonitoringMubalighPanel";
import { Card } from "@/components/ui/card";
import { AlertTriangle, Calendar, RefreshCw, Sparkles, UserCheck } from "lucide-react";

interface MonevErrorBoundaryProps {
  children: ReactNode;
  resetKey?: string;
}

interface MonevErrorBoundaryState {
  hasError: boolean;
  errorMessage: string;
}

class MonevErrorBoundary extends Component<MonevErrorBoundaryProps, MonevErrorBoundaryState> {
  state: MonevErrorBoundaryState = { hasError: false, errorMessage: "" };

  static getDerivedStateFromError(error: Error): MonevErrorBoundaryState {
    return {
      hasError: true,
      errorMessage: error?.message || "Terjadi kesalahan saat memuat modul MONEV PPG."
    };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error("[MonevPPG] Caught module error:", error, info);
  }

  componentDidUpdate(prevProps: MonevErrorBoundaryProps) {
    if (prevProps.resetKey !== this.props.resetKey && this.state.hasError) {
      this.setState({ hasError: false, errorMessage: "" });
    }
  }

  handleResetLocalCache = () => {
    if (typeof window !== "undefined") {
      [
        "sim_tpq_monev_periods",
        "sim_tpq_monev_snapshots",
        "sim_tpq_monev_submissions",
        "sim_tpq_monev_items",
        "sim_tpq_monev_follow_ups",
        "sim_tpq_monev_evidence",
        "sim_tpq_monev_audits",
        "sim_tpq_monev_master_agenda"
      ].forEach((k) => {
        try {
          localStorage.removeItem(k);
        } catch {
          // ignore
        }
      });
    }
    this.setState({ hasError: false, errorMessage: "" });
  };

  render() {
    if (this.state.hasError) {
      return (
        <Card className="p-6 rounded-3xl border-rose-200 bg-rose-50/70 text-rose-950 space-y-4">
          <div className="flex items-start gap-3">
            <AlertTriangle className="w-6 h-6 text-rose-600 shrink-0 mt-0.5" />
            <div className="space-y-1">
              <h3 className="text-sm font-black">Modul MONEV PPG mengalami kendala saat dimuat</h3>
              <p className="text-xs text-rose-800">{this.state.errorMessage}</p>
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => this.setState({ hasError: false, errorMessage: "" })}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-black bg-emerald-600 hover:bg-emerald-700 text-white cursor-pointer"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              Coba Muat Ulang
            </button>
            <button
              type="button"
              onClick={this.handleResetLocalCache}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-bold bg-white border border-rose-300 text-rose-800 hover:bg-rose-100 cursor-pointer"
            >
              Reset Cache Lokal MONEV
            </button>
          </div>
        </Card>
      );
    }
    return this.props.children;
  }
}

interface MonevPPGContainerProps {
  userRole: string;
  initialSubTab?: "agenda_bulanan" | "mubaligh_harian";
}

export function MonevPPGContainer({ userRole, initialSubTab = "agenda_bulanan" }: MonevPPGContainerProps) {
  const [activeSubTab, setActiveSubTab] = useState<"agenda_bulanan" | "mubaligh_harian">(initialSubTab);

  return (
    <div className="space-y-6 text-left">
      {/* Navigation Switcher Tabs */}
      <div className="bg-white p-2 rounded-2xl shadow-sm border border-slate-200 flex flex-wrap gap-2 max-w-fit">
        <button
          type="button"
          onClick={() => setActiveSubTab("agenda_bulanan")}
          className={`px-4 py-2.5 rounded-xl text-xs font-black flex items-center gap-2 transition-all ${
            activeSubTab === "agenda_bulanan"
              ? "bg-emerald-600 text-white shadow-md shadow-emerald-600/20"
              : "text-slate-600 hover:bg-slate-100"
          }`}
        >
          <Calendar className="h-4 w-4" />
          1. Monev Agenda Bulanan PPG
        </button>

        <button
          type="button"
          onClick={() => setActiveSubTab("mubaligh_harian")}
          className={`px-4 py-2.5 rounded-xl text-xs font-black flex items-center gap-2 transition-all ${
            activeSubTab === "mubaligh_harian"
              ? "bg-emerald-600 text-white shadow-md shadow-emerald-600/20"
              : "text-slate-600 hover:bg-slate-100"
          }`}
        >
          <UserCheck className="h-4 w-4" />
          2. Monev Harian Mubaligh
          <span className="text-[9px] font-bold px-1.5 py-0.5 rounded-md bg-slate-200/80 text-slate-700">
            Fitur Masa Depan
          </span>
        </button>
      </div>

      {/* View Content */}
      <MonevErrorBoundary resetKey={`${userRole}:${activeSubTab}`}>
        {activeSubTab === "agenda_bulanan" ? (
          <div className="animate-fade-in">
            <MonevAgendaBulananPanel userRole={userRole} />
          </div>
        ) : (
          <div className="animate-fade-in space-y-4">
            <div className="bg-amber-50 border border-amber-200 text-amber-800 p-4 rounded-2xl text-xs font-medium flex items-center gap-3">
              <Sparkles className="w-5 h-5 text-amber-600 shrink-0" />
              <div>
                <strong>Informasi Pengembangan:</strong> Modul 2 (Monev Harian Mubaligh) merupakan roadmap pengembangan masa depan. Saat ini fokus utama adalah pelaksanaan <strong>Monev Agenda Bulanan PPG</strong>.
              </div>
            </div>
            <MonitoringMubalighPanel userRole={userRole} />
          </div>
        )}
      </MonevErrorBoundary>
    </div>
  );
}
