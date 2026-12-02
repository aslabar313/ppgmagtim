import React, { useEffect, useId, useRef, useState } from "react";
import { Eye, Sparkles, UserCheck, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { MagtimMascot } from "./MagtimMascot";

export interface GenerusAppreciationPayload {
  source: "MANUAL" | "FILE_IMPORT";
  actionLabel?: string;
  fileName?: string;
  insertedCount: number;
  updatedCount: number;
  failedCount: number;
  skippedCount?: number;
  persistedToSupabase: boolean;
  actorName?: string;
  actorScope?: string;
  affectedIds?: string[];
  durationMs?: number;
}

interface GenerusAppreciationModalProps {
  open: boolean;
  payload: GenerusAppreciationPayload | null;
  onClose: () => void;
  onViewGenerus: (affectedIds?: string[]) => void;
}

export function buildAppreciationMessages(payload: GenerusAppreciationPayload): {
  title: string;
  successMessage: string;
  contributionMessage: string;
  isPartial: boolean;
} {
  const isPartial = (payload.failedCount ?? 0) > 0;
  const inserted = payload.insertedCount ?? 0;
  const updated = payload.updatedCount ?? 0;

  const contributionMessage =
    "Alhamdulillahi Jaza Kumullahu Khoiro telah berkontribusi dalam menjaga ketertiban dan kualitas Database Generus Magetan Timur.";

  if (isPartial) {
    return {
      isPartial: true,
      title: "Sebagian Data Generus Berhasil Disimpan",
      successMessage: `Alhamdulillah, sebagian data Generus dari ${payload.fileName || "proses ini"} telah tersimpan di database Supabase. Mohon periksa baris yang gagal agar data semakin tertib.`,
      contributionMessage,
    };
  }

  let successMessage = "Alhamdulillah, data Generus berhasil diperbarui.";
  if (inserted > 0 && updated === 0) {
    successMessage = "Alhamdulillah, data Generus berhasil disimpan.";
  } else if (inserted > 0 && updated > 0) {
    successMessage = "Alhamdulillah, data Generus berhasil disimpan dan diperbarui.";
  }

  return {
    isPartial: false,
    title: "Terima Kasih! Kontribusi Anda Sangat Berarti.",
    successMessage,
    contributionMessage,
  };
}

/**
 * Appreciation notification dialog shown ONLY after Supabase confirms persistence.
 * Built with native <dialog> top-layer modal semantics for accessibility and focus return.
 */
export function GenerusAppreciationModal({
  open,
  payload,
  onClose,
  onViewGenerus,
}: GenerusAppreciationModalProps) {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const titleId = useId();
  const [isPaused, setIsPaused] = useState(false);
  const [isFadingOut, setIsFadingOut] = useState(false);

  const shouldShow =
    Boolean(open) &&
    Boolean(payload) &&
    Boolean(payload?.persistedToSupabase) &&
    ((payload?.insertedCount ?? 0) + (payload?.updatedCount ?? 0) > 0);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    if (shouldShow && !dialog.open) {
      setIsFadingOut(false);
      dialog.returnValue = "";
      dialog.showModal();
    } else if (!shouldShow && dialog.open) {
      dialog.close();
      dialog.returnValue = "";
    }
  }, [shouldShow]);

  // Smooth auto-dismiss after 9 seconds for manual entries (pauses on hover/focus)
  useEffect(() => {
    if (!shouldShow || !payload || payload.source !== "MANUAL" || isPaused) return;
    const fadeTimer = setTimeout(() => {
      setIsFadingOut(true);
    }, 8600);
    const closeTimer = setTimeout(() => {
      dialogRef.current?.close("auto");
    }, 8900);
    return () => {
      clearTimeout(fadeTimer);
      clearTimeout(closeTimer);
    };
  }, [shouldShow, payload, isPaused]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    const handleClose = () => {
      setIsFadingOut(false);
      dialog.returnValue = "";
      onClose();
    };

    // Light-dismiss fallback for browsers lacking <dialog closedby="any">
    let pressedOutside = false;
    const isOutside = (e: PointerEvent) => {
      const r = dialog.getBoundingClientRect();
      return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
    };
    const handlePointerDown = (e: PointerEvent) => {
      if (!("closedBy" in HTMLDialogElement.prototype)) {
        pressedOutside = isOutside(e);
      }
    };
    const handlePointerUp = (e: PointerEvent) => {
      if (!("closedBy" in HTMLDialogElement.prototype) && pressedOutside && isOutside(e)) {
        dialog.close("dismiss");
      }
      pressedOutside = false;
    };

    dialog.addEventListener("close", handleClose);
    dialog.addEventListener("pointerdown", handlePointerDown);
    dialog.addEventListener("pointerup", handlePointerUp);
    return () => {
      dialog.removeEventListener("close", handleClose);
      dialog.removeEventListener("pointerdown", handlePointerDown);
      dialog.removeEventListener("pointerup", handlePointerUp);
    };
  }, [onClose]);

  const messages = payload ? buildAppreciationMessages(payload) : null;

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={titleId}
      onMouseEnter={() => setIsPaused(true)}
      onMouseLeave={() => setIsPaused(false)}
      onFocus={() => setIsPaused(true)}
      onBlur={() => setIsPaused(false)}
      {...({ closedby: "any" } as Record<string, string>)}
      className={`m-auto w-[92vw] max-w-md rounded-3xl border border-slate-200 bg-white p-0 text-left shadow-2xl open:animate-pop-in transition-opacity duration-300 ${
        isFadingOut ? "opacity-0" : "opacity-100"
      }`}
    >
      {payload && messages && (
        <div className="relative overflow-hidden rounded-3xl">
          {/* Top accent banner with Mascot */}
          <div
            className={`px-6 pt-6 pb-5 ${
              messages.isPartial
                ? "bg-gradient-to-br from-amber-50 via-white to-emerald-50 border-b border-amber-200/70"
                : "bg-gradient-to-br from-emerald-50 via-white to-teal-50 border-b border-emerald-200/70"
            }`}
          >
            <button
              type="button"
              onClick={() => dialogRef.current?.close("close")}
              aria-label="Tutup notifikasi apresiasi"
              className="absolute right-4 top-4 h-8 w-8 rounded-full bg-white/85 border border-slate-200 text-slate-500 hover:text-slate-900 hover:bg-white flex items-center justify-center transition-colors"
            >
              <X className="h-4 w-4" />
            </button>

            <div className="flex flex-col items-center text-center space-y-3">
              {/* 1. Mascot as primary visual element */}
              <MagtimMascot variant={messages.isPartial ? "partial" : "success"} />

              <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-bold bg-white/90 border border-emerald-200 text-emerald-800 shadow-xs animate-stagger-1">
                <Sparkles className="h-3 w-3 text-emerald-600" />
                <span>
                  {payload.source === "FILE_IMPORT" ? "Impor File Terkonfirmasi" : "Data Terkonfirmasi Database"}
                </span>
              </div>

              {/* 2. Appreciation Title */}
              <h1
                id={titleId}
                className="font-display text-lg sm:text-xl font-extrabold text-slate-900 leading-snug px-2 animate-stagger-1"
              >
                {messages.title}
              </h1>

              {/* 3. Success Message */}
              <p className="text-xs sm:text-[13px] font-semibold text-emerald-800 leading-relaxed max-w-sm animate-stagger-2">
                {messages.successMessage}
              </p>

              {/* 4. Contribution Appreciation Message */}
              <p className="text-xs text-slate-600 leading-relaxed max-w-sm animate-stagger-3">
                {messages.contributionMessage}
              </p>
            </div>
          </div>

          {/* Confirmed DB Metrics */}
          <div className="p-5 sm:p-6 space-y-4">
            <div className="grid grid-cols-3 gap-2 text-center">
              <div className="p-3 rounded-2xl bg-emerald-50 border border-emerald-200">
                <div className="text-lg sm:text-xl font-extrabold text-emerald-700">
                  {payload.insertedCount}
                </div>
                <div className="text-[11px] font-semibold text-emerald-900 leading-tight mt-0.5">
                  Ditambahkan
                </div>
              </div>
              <div className="p-3 rounded-2xl bg-blue-50 border border-blue-200">
                <div className="text-lg sm:text-xl font-extrabold text-blue-700">
                  {payload.updatedCount}
                </div>
                <div className="text-[11px] font-semibold text-blue-900 leading-tight mt-0.5">
                  Diperbarui
                </div>
              </div>
              <div
                className={`p-3 rounded-2xl border ${
                  payload.failedCount > 0
                    ? "bg-rose-50 border-rose-200"
                    : "bg-slate-50 border-slate-200"
                }`}
              >
                <div
                  className={`text-lg sm:text-xl font-extrabold ${
                    payload.failedCount > 0 ? "text-rose-700" : "text-slate-600"
                  }`}
                >
                  {payload.failedCount}
                </div>
                <div
                  className={`text-[11px] font-semibold leading-tight mt-0.5 ${
                    payload.failedCount > 0 ? "text-rose-900" : "text-slate-600"
                  }`}
                >
                  Gagal
                </div>
              </div>
            </div>

            <ul className="text-xs text-slate-700 bg-slate-50 border border-slate-200 rounded-2xl p-3 space-y-1">
              <li>• <strong>{payload.insertedCount}</strong> data berhasil ditambahkan.</li>
              <li>• <strong>{payload.updatedCount}</strong> data berhasil diperbarui.</li>
              <li>• <strong>{payload.failedCount}</strong> data gagal disimpan.</li>
            </ul>

            {payload.actorName && (
              <div className="flex items-center justify-between gap-2 text-[11px] text-slate-600 px-1">
                <span className="inline-flex items-center gap-1.5 font-medium">
                  <UserCheck className="h-3.5 w-3.5 text-emerald-600 shrink-0" />
                  <span>
                    Admin: <strong className="text-slate-900">{payload.actorName}</strong>
                  </span>
                </span>
                {payload.durationMs !== undefined && payload.durationMs > 0 && (
                  <span className="font-mono text-slate-500">
                    {(payload.durationMs / 1000).toFixed(2)} dtk
                  </span>
                )}
              </div>
            )}

            <div className="flex flex-col-reverse sm:flex-row gap-2 pt-1">
              <Button
                type="button"
                variant="outline"
                onClick={() => dialogRef.current?.close("close")}
                className="flex-1 rounded-xl text-xs font-semibold"
              >
                Tutup
              </Button>
              <Button
                type="button"
                autoFocus
                onClick={() => {
                  const ids = payload.affectedIds;
                  dialogRef.current?.close("view");
                  onViewGenerus(ids);
                }}
                className="flex-1 bg-emerald-600 hover:bg-emerald-500 text-white rounded-xl text-xs font-bold gap-1.5"
              >
                <Eye className="h-3.5 w-3.5" />
                Lihat Data Generus
              </Button>
            </div>
          </div>
        </div>
      )}
    </dialog>
  );
}
