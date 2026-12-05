import React, { Component, type ErrorInfo, type ReactNode } from "react";
import { MonevAgendaBulananPanel } from "./MonevAgendaBulananPanel";
import { Card } from "@/components/ui/card";
import { AlertTriangle, Calendar, RefreshCw, Sparkles } from "lucide-react";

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
}

export function MonevPPGContainer({ userRole }: MonevPPGContainerProps) {
  return (
    <div className="space-y-6 text-left">
      <div className="bg-white p-3 rounded-2xl shadow-sm border border-slate-200 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-xs font-black text-emerald-800 px-2">
          <Calendar className="h-4 w-4 text-emerald-600" />
          Monev Agenda Bulanan PPG (18 Agenda)
        </div>
        <div className="text-[11px] font-medium text-slate-600 bg-emerald-50 border border-emerald-200 rounded-xl px-3 py-1.5 flex items-center gap-2">
          <Sparkles className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
          <span>
            MONEV MT &amp; MONEV MS telah diintegrasikan ke menu <strong>KEMUBALIGHAN → MONEV Kemubalighan</strong>.
          </span>
        </div>
      </div>

      {/* View Content */}
      <MonevErrorBoundary resetKey={userRole}>
        <div className="animate-fade-in">
          <MonevAgendaBulananPanel userRole={userRole} />
        </div>
      </MonevErrorBoundary>
    </div>
  );
}
