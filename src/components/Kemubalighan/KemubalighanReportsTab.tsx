import React, { useMemo, useState } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { toast } from "sonner";
import { Download, FileSpreadsheet, Printer } from "lucide-react";
import {
  buildKemubalighanReportTable,
  KEMUBALIGHAN_REPORT_OPTIONS,
  type KemubalighanReportType,
} from "@/lib/kemubalighan/monevAndReportsEngine";
import {
  downloadKemubalighanExcelReport,
  downloadKemubalighanPdfReport,
} from "@/lib/kemubalighan/reportExporter";
import type {
  KemubalighanActorContext,
  KemubalighanFilter,
  KemubalighanStore,
} from "@/lib/kemubalighan/types";

interface KemubalighanReportsTabProps {
  store: KemubalighanStore;
  actor: KemubalighanActorContext;
  filter: KemubalighanFilter;
}

export function KemubalighanReportsTab({
  store,
  actor,
  filter,
}: KemubalighanReportsTabProps) {
  const [selectedReport, setSelectedReport] =
    useState<KemubalighanReportType>("KESELURUHAN");

  const table = useMemo(
    () => buildKemubalighanReportTable(store, actor, selectedReport, filter),
    [store, actor, selectedReport, filter]
  );

  const handleExportExcel = () => {
    const res = downloadKemubalighanExcelReport(store, actor, selectedReport, filter);
    if (!res.ok) {
      toast.error(res.error || "Gagal mengekspor Excel.");
      return;
    }
    toast.success(`Excel berhasil diunduh (${res.rowCount} baris).`);
  };

  const handleExportPdf = () => {
    const res = downloadKemubalighanPdfReport(store, actor, selectedReport, filter);
    if (!res.ok) {
      toast.error(res.error || "Gagal mengekspor PDF.");
      return;
    }
    toast.success(`PDF berhasil diunduh (${res.rowCount} baris).`);
  };

  const handlePrint = () => {
    if (typeof window !== "undefined") {
      window.print();
    }
  };

  return (
    <div className="space-y-4">
      <Card className="rounded-2xl border-slate-200">
        <CardHeader className="pb-2">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <CardTitle className="text-sm font-black text-slate-900">
                Pusat Laporan Resmi Kemubalighan PPG Magtim (10 Jenis Laporan)
              </CardTitle>
              <p className="text-xs text-slate-500 mt-0.5">{table.subtitle}</p>
            </div>
            <div className="flex flex-wrap gap-2 print:hidden">
              <Button
                size="sm"
                variant="outline"
                onClick={handleExportExcel}
                disabled={!actor.canExportReports}
                className="rounded-xl text-xs font-bold gap-1.5 border-emerald-300 text-emerald-800"
              >
                <FileSpreadsheet className="w-3.5 h-3.5" />
                Unduh Excel (.xlsx)
              </Button>
              <Button
                size="sm"
                onClick={handleExportPdf}
                disabled={!actor.canExportReports}
                className="rounded-xl text-xs font-bold gap-1.5 bg-slate-900 hover:bg-slate-800"
              >
                <Download className="w-3.5 h-3.5" />
                Unduh PDF
              </Button>
              <Button
                size="sm"
                variant="outline"
                onClick={handlePrint}
                className="rounded-xl text-xs font-bold gap-1.5"
              >
                <Printer className="w-3.5 h-3.5" />
                Cetak
              </Button>
            </div>
          </div>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2 print:hidden">
            {KEMUBALIGHAN_REPORT_OPTIONS.map((opt) => (
              <button
                key={opt.type}
                type="button"
                onClick={() => setSelectedReport(opt.type)}
                className={`text-left px-3 py-2 rounded-xl text-[11px] font-bold border transition cursor-pointer ${
                  selectedReport === opt.type
                    ? "bg-emerald-600 text-white border-emerald-600 shadow-xs"
                    : "bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100"
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          <div className="rounded-2xl border border-slate-200 overflow-hidden bg-white">
            <div className="px-4 py-3 bg-slate-50 border-b border-slate-200 flex items-center justify-between">
              <div className="text-xs font-black text-slate-900">{table.title}</div>
              <div className="text-[11px] text-slate-500">{table.rows.length} baris</div>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-xs text-left">
                <thead className="bg-slate-100/80 border-b border-slate-200 text-slate-700 font-black uppercase text-[10px]">
                  <tr>
                    {table.headers.map((h) => (
                      <th key={h} className="p-2.5 whitespace-nowrap">
                        {h}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {table.rows.length === 0 ? (
                    <tr>
                      <td
                        colSpan={table.headers.length}
                        className="p-6 text-center text-slate-400"
                      >
                        Belum ada data pada filter yang dipilih.
                      </td>
                    </tr>
                  ) : (
                    table.rows.map((row, idx) => (
                      <tr key={idx} className="hover:bg-slate-50/70">
                        {row.map((cell, cIdx) => (
                          <td key={cIdx} className="p-2.5 text-slate-800">
                            {String(cell ?? "-")}
                          </td>
                        ))}
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
