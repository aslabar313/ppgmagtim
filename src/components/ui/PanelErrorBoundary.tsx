import React, { Component, type ErrorInfo, type ReactNode } from "react";
import { AlertTriangle, RefreshCw } from "lucide-react";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";

export interface PanelErrorBoundaryProps {
  children: ReactNode;
  panelTitle?: string;
  resetKey?: string | number;
  compact?: boolean;
  onRetry?: () => void;
}

interface PanelErrorBoundaryState {
  hasError: boolean;
  errorMessage: string;
}

/**
 * Isolates rendering or lifecycle errors within an individual panel/tab so a
 * failure in one module never blanks out the rest of AdminPanel or DatabaseHub.
 */
export class PanelErrorBoundary extends Component<PanelErrorBoundaryProps, PanelErrorBoundaryState> {
  state: PanelErrorBoundaryState = {
    hasError: false,
    errorMessage: "",
  };

  static getDerivedStateFromError(error: Error): PanelErrorBoundaryState {
    return {
      hasError: true,
      errorMessage: error?.message || "Terjadi kesalahan tak terduga saat memuat panel.",
    };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error(`[PanelErrorBoundary:${this.props.panelTitle || "Panel"}]`, error, info);
  }

  componentDidUpdate(prevProps: PanelErrorBoundaryProps): void {
    if (prevProps.resetKey !== this.props.resetKey && this.state.hasError) {
      this.setState({ hasError: false, errorMessage: "" });
    }
  }

  handleRetry = (): void => {
    this.setState({ hasError: false, errorMessage: "" });
    this.props.onRetry?.();
  };

  render(): ReactNode {
    if (!this.state.hasError) {
      return this.props.children;
    }

    if (this.props.compact) {
      return (
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={this.handleRetry}
          title={`${this.props.panelTitle || "Komponen"} gagal dimuat: ${this.state.errorMessage}. Klik untuk mencoba lagi.`}
          className="h-9 px-2.5 rounded-xl border-amber-200 bg-amber-50 text-amber-800 hover:bg-amber-100 text-xs font-semibold gap-1.5 shrink-0"
        >
          <AlertTriangle className="h-3.5 w-3.5" />
          <span>Muat Ulang</span>
        </Button>
      );
    }

    return (
      <Card className="p-6 rounded-2xl border-rose-200 bg-rose-50/60 text-left space-y-4">
        <div className="flex items-start gap-3">
          <div className="h-10 w-10 rounded-xl bg-rose-100 text-rose-700 flex items-center justify-center shrink-0">
            <AlertTriangle className="h-5 w-5" />
          </div>
          <div className="space-y-1 min-w-0">
            <h3 className="text-sm font-bold text-rose-950">
              Gagal memuat {this.props.panelTitle || "panel ini"}
            </h3>
            <p className="text-xs text-rose-800 break-words">
              {this.state.errorMessage}
            </p>
            <p className="text-[11px] text-rose-700/80">
              Panel lain tetap dapat digunakan. Klik &ldquo;Coba Lagi&rdquo; untuk memuat ulang komponen ini tanpa me-refresh seluruh halaman.
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            size="sm"
            onClick={this.handleRetry}
            className="bg-rose-600 hover:bg-rose-700 text-white rounded-xl text-xs font-semibold gap-1.5"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            Coba Lagi
          </Button>
          {typeof window !== "undefined" && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => window.location.reload()}
              className="rounded-xl border-rose-200 bg-white text-rose-800 hover:bg-rose-50 text-xs font-semibold"
            >
              Muat Ulang Halaman
            </Button>
          )}
        </div>
      </Card>
    );
  }
}
