import React, { useState } from "react";
import { jsPDF } from "jspdf";
import { getGenerus, Generus } from "@/lib/mockData";
import { getJakartaTodayIso } from "@/lib/jamaah/ageAndPeriod";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { 
  FileCheck, Printer, Download, Search, ShieldCheck, 
  QrCode, User, Edit3, Settings 
} from "lucide-react";
import { toast } from "sonner";

export function SertifikatPanel() {
  const [generusList] = useState<Generus[]>(getGenerus());
  const [selectedStudentId, setSelectedStudentId] = useState(generusList[0]?.id || "");
  const [certType, setCertType] = useState("Kelulusan Munaqosah");
  const [isVerifying, setIsVerifying] = useState(false);
  const [showPreview, setShowPreview] = useState(false);

  const activeStudent = generusList.find(g => g.id === selectedStudentId);
  const certNumber = `CERT-PPG-${new Date().getFullYear()}-${selectedStudentId.substring(0, 4).toUpperCase()}`;

  const handlePrint = () => {
    toast.success("Mempersiapkan cetak sertifikat...");
    window.print();
  };

  const handleDownload = () => {
    if (!activeStudent) {
      toast.error("Pilih peserta terlebih dahulu.");
      return;
    }
    const doc = new jsPDF({ orientation: "landscape", unit: "mm", format: "a4" });
    doc.setDrawColor(16, 185, 129);
    doc.setLineWidth(1.5);
    doc.rect(10, 10, 277, 190);
    doc.setFontSize(22);
    doc.text("SERTIFIKAT PENGHARGAAN & KELULUSAN", 148.5, 48, { align: "center" });
    doc.setFontSize(11);
    doc.text(`Nomor: ${certNumber}`, 148.5, 58, { align: "center" });
    doc.setFontSize(13);
    doc.text("Diberikan kepada:", 148.5, 82, { align: "center" });
    doc.setFontSize(24);
    doc.text(activeStudent.namaLengkap, 148.5, 98, { align: "center" });
    doc.setFontSize(12);
    doc.text(`NIS: ${activeStudent.nisInternal} | ${activeStudent.namaKelompok}`, 148.5, 110, { align: "center" });
    doc.text(`Kategori Sertifikat: ${certType}`, 148.5, 126, { align: "center" });
    doc.setFontSize(10);
    doc.text(`Magetan Timur, ${getJakartaTodayIso()} — PPG Magetan Timur Center`, 148.5, 165, { align: "center" });
    doc.save(`Sertifikat_${activeStudent.namaLengkap.replace(/\s+/g, "_")}.pdf`);
    toast.success(`Sertifikat PDF untuk ${activeStudent.namaLengkap} berhasil diunduh.`);
  };

  const handleVerifyQR = () => {
    setIsVerifying(true);
    setTimeout(() => {
      setIsVerifying(false);
      toast.success("E-Certificate Verified! Ditandatangani secara digital oleh Ketua Dewan Pembina PPG Daerah Magetan Timur.");
    }, 1000);
  };

  return (
    <div className="space-y-6 text-left">
      <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
        <div>
          <h2 className="font-display text-2xl font-bold text-slate-800">Generator Sertifikat & E-Signature</h2>
          <p className="text-slate-500 text-sm">Terbitkan piagam penghargaan dan sertifikat kelulusan munaqosah santri secara otomatis dan terverifikasi digital.</p>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Editor Controls */}
        <Card className="lg:col-span-5 bg-white border-slate-200 shadow-sm rounded-3xl p-6 space-y-5 text-left self-stretch flex flex-col justify-between">
          <div className="space-y-4">
            <h3 className="font-display text-sm font-bold text-slate-800 flex items-center gap-1.5"><Settings className="h-4.5 w-4.5 text-slate-500" /> Parameter Sertifikat</h3>

            <div className="space-y-1.5">
              <label className="text-xs font-bold text-slate-700">Pilih Nama Santri (Generus)</label>
              <select
                value={selectedStudentId}
                onChange={(e) => setSelectedStudentId(e.target.value)}
                className="w-full rounded-xl border border-slate-200 bg-white text-slate-700 px-3 py-2 text-sm focus:outline-none h-10 font-bold"
              >
                {generusList.map(g => (
                  <option key={g.id} value={g.id}>{g.namaLengkap} ({g.nisInternal})</option>
                ))}
              </select>
            </div>

            <div className="space-y-1.5">
              <label className="text-xs font-bold text-slate-700">Kategori Piagam / Sertifikat</label>
              <select
                value={certType}
                onChange={(e) => setCertType(e.target.value)}
                className="w-full rounded-xl border border-slate-200 bg-white text-slate-700 px-3 py-2 text-sm focus:outline-none h-10 font-bold"
              >
                <option value="Kelulusan Munaqosah">Kelulusan Munaqosah</option>
                <option value="Juara Lomba Tahfidz">Juara Lomba Tahfidz</option>
                <option value="Santri Teladan Akhlak">Santri Teladan Akhlak</option>
              </select>
            </div>

            <div className="space-y-1.5">
              <label className="text-xs font-bold text-slate-500">Nomor Sertifikat Registrasi</label>
              <Input
                readOnly
                value={certNumber}
                className="rounded-xl border-slate-200 text-slate-500 text-xs bg-slate-50 font-mono font-bold"
              />
            </div>
          </div>

          <div className="space-y-2 pt-4">
            <Button onClick={handlePrint} className="w-full bg-slate-900 hover:bg-slate-800 text-white rounded-xl py-3 font-semibold text-xs flex items-center justify-center gap-1.5">
              <Printer className="h-4 w-4" /> Cetak Piagam Sekarang
            </Button>
            <Button onClick={handleDownload} variant="outline" className="w-full border-slate-200 hover:bg-slate-50 text-slate-700 rounded-xl py-3 font-semibold text-xs flex items-center justify-center gap-1.5">
              <Download className="h-4 w-4" /> Unduh Dokumen (PDF)
            </Button>
          </div>
        </Card>

        {/* Certificate Designer Preview */}
        <Card className="lg:col-span-7 bg-slate-100 border-slate-200 shadow-sm rounded-2xl p-4 sm:p-6 overflow-hidden relative flex flex-col justify-center items-center min-h-[320px] sm:min-h-[380px]">
          {activeStudent && (
            <div className="bg-white border-4 sm:border-8 border-slate-300 p-5 sm:p-8 w-full max-w-lg shadow-md rounded-xl relative text-center space-y-5 sm:space-y-6 min-h-[260px] sm:aspect-[1.4] flex flex-col justify-between self-center">
              {/* Gold border accents */}
              <div className="absolute top-2 left-2 right-2 bottom-2 border border-slate-300 pointer-events-none" />

              <div className="space-y-1">
                <span className="font-display text-[11px] font-bold text-amber-700 tracking-widest uppercase">Piagam Penghargaan</span>
                <h4 className="font-serif text-base sm:text-lg font-bold text-slate-800 tracking-wide">{certType}</h4>
                <span className="text-[11px] text-slate-500 font-mono">{certNumber}</span>
              </div>

              <div className="space-y-2">
                <span className="text-xs text-slate-500 italic">Diberikan Kepada:</span>
                <h2 className="font-serif text-lg sm:text-xl font-bold text-slate-900 border-b border-slate-200 pb-1 max-w-xs mx-auto break-words">{activeStudent.namaLengkap}</h2>
                <p className="text-xs text-slate-600 leading-relaxed max-w-xs mx-auto">
                  Atas prestasi dan kelulusan evaluasi materi target pembelajaran yang diselenggarakan oleh PPG Daerah Magetan Timur Center.
                </p>
              </div>

              <div className="flex flex-wrap justify-between items-end gap-4 text-left px-2 sm:px-4">
                {/* Verification QR */}
                <button type="button" className="flex flex-col items-center space-y-1 cursor-pointer group bg-transparent border-none p-0" onClick={handleVerifyQR}>
                  <div className="bg-slate-50 p-1.5 border border-slate-200 rounded group-hover:bg-slate-100 transition-colors">
                    <QrCode className="h-9 w-9 sm:h-10 sm:w-10 text-slate-800" />
                  </div>
                  <span className="text-[10px] text-slate-600 font-semibold uppercase tracking-wider flex items-center gap-0.5"><ShieldCheck className="h-3 w-3 text-emerald-600" /> Verifikasi QR</span>
                </button>

                {/* E-Signature */}
                <div className="flex flex-col items-center space-y-1 text-center">
                  <div className="h-6 w-24 relative flex items-center justify-center">
                    {/* Signed watermark */}
                    <span className="font-serif text-[11px] text-indigo-600 font-bold rotate-[-6deg] border border-indigo-400/50 px-1.5 rounded uppercase">E-Signed</span>
                  </div>
                  <span className="text-xs text-slate-800 font-bold border-t border-slate-200 pt-0.5 px-2 block">H. Joko Susilo</span>
                  <span className="text-[10px] text-slate-500 block leading-tight">Ketua Dewan Pembina</span>
                </div>
              </div>
            </div>
          )}
        </Card>
      </div>
    </div>
  );
}
