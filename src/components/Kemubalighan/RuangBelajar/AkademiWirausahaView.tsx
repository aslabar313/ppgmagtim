import React, { useMemo, useState } from "react";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { toast } from "sonner";
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import {
  AlertCircle,
  Briefcase,
  Calculator,
  CheckCircle2,
  PlayCircle,
  ShieldAlert,
} from "lucide-react";
import {
  BUSINESS_SCENARIO_PROFILES,
  BUSINESS_TYPE_PROFILES,
} from "@/lib/ruangBelajar/businessSimEngine";
import { ruangBelajarClient } from "@/lib/ruangBelajar/ruangBelajarClient";
import type {
  BusinessScenarioKey,
  BusinessTypeKey,
  LearningBusinessSimulationRecord,
  RuangBelajarActor,
  RuangBelajarStore,
} from "@/lib/ruangBelajar/types";

interface AkademiWirausahaViewProps {
  store: RuangBelajarStore;
  actor: RuangBelajarActor;
  initialContentId?: string;
  onMarkRead: (contentId: string) => void;
  onStoreUpdated: (next: RuangBelajarStore) => void;
}

export function AkademiWirausahaView({
  store,
  initialContentId,
  onMarkRead,
  onStoreUpdated,
}: AkademiWirausahaViewProps) {
  const lessons = useMemo(
    () => store.contents.filter((c) => c.pillar === "wirausaha" && c.status === "Published"),
    [store.contents],
  );

  const [subView, setSubView] = useState<"simulasi" | "kurikulum">(
    initialContentId ? "kurikulum" : "simulasi",
  );
  const [selectedLessonId, setSelectedLessonId] = useState(
    initialContentId || lessons[0]?.id || "",
  );

  // Simulation Decisions State
  const [businessType, setBusinessType] = useState<BusinessTypeKey>("minuman");
  const [scenarioKey, setScenarioKey] = useState<BusinessScenarioKey>("pasar_normal");
  const [initialCapital, setInitialCapital] = useState(800000);
  const [rawMaterialBudget, setRawMaterialBudget] = useState(300000);
  const [productionUnits, setProductionUnits] = useState(80);
  const [sellingPricePerUnit, setSellingPricePerUnit] = useState(7000);
  const [promoBudget, setPromoBudget] = useState(50000);
  const [serviceQualityLevel, setServiceQualityLevel] = useState<1 | 2 | 3>(2);
  const [otherOperatingCost, setOtherOperatingCost] = useState(30000);

  const [simResult, setSimResult] = useState<LearningBusinessSimulationRecord | null>(null);

  const handleBusinessTypeChange = (nextType: BusinessTypeKey) => {
    setBusinessType(nextType);
    const prof = BUSINESS_TYPE_PROFILES[nextType];
    setSellingPricePerUnit(prof.suggestedPrice);
    setProductionUnits(prof.baseDemandUnits);
    setRawMaterialBudget(prof.baseDemandUnits * prof.baseUnitMaterialCost);
  };

  const handleRunSimulation = async (e: React.FormEvent) => {
    e.preventDefault();
    const res = await ruangBelajarClient.runBusinessSimulation({
      businessType,
      scenarioKey,
      initialCapital,
      rawMaterialBudget,
      productionUnits,
      sellingPricePerUnit,
      promoBudget,
      serviceQualityLevel,
      otherOperatingCost,
    });
    if (!res.ok || !res.result) {
      toast.error(res.error || "Gagal menjalankan simulasi usaha.");
      return;
    }
    if (res.store) onStoreUpdated(res.store);
    setSimResult(res.result as LearningBusinessSimulationRecord);
    toast.success("Simulasi usaha selesai! Evaluasi keuangan & strategi siap ditinjau.");
  };

  const chartData = useMemo(() => {
    if (!simResult) return [];
    const r = simResult.results;
    return [
      { name: "Modal Awal", nilai: simResult.decisions.initialCapital },
      { name: "Pendapatan", nilai: r.revenue },
      { name: "Total Biaya", nilai: r.totalCost },
      { name: "Laba / Rugi", nilai: r.profitLoss },
      { name: "Kas Akhir", nilai: r.cashRemaining },
    ];
  }, [simResult]);

  const activeLesson = lessons.find((l) => l.id === selectedLessonId) || lessons[0];

  return (
    <div className="space-y-4">
      <Card className="rounded-2xl border-teal-200 bg-gradient-to-r from-teal-950 via-emerald-950 to-slate-900 text-white p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="space-y-1">
            <Badge className="bg-teal-400 text-slate-950 font-black text-[10px]">
              AKADEMI WIRAUSAHA — 7 LEVEL & BUSINESS SIMULATION GAME
            </Badge>
            <h3 className="text-lg font-black">
              Belajar Manajemen Usaha, HPP, Arus Kas & Pengambilan Keputusan Bisnis
            </h3>
            <p className="text-xs text-teal-100/85 max-w-2xl">
              Terinspirasi prinsip edukasi kewirausahaan praktis. Seluruh angka di dalam simulasi
              adalah DATA LATIHAN dan terpisah total dari Kas PPG.
            </p>
          </div>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => setSubView("simulasi")}
              className={`px-3.5 py-2 rounded-xl text-xs font-black cursor-pointer ${
                subView === "simulasi" ? "bg-teal-400 text-slate-950" : "bg-white/15 text-white"
              }`}
            >
              Business Simulation Game
            </button>
            <button
              type="button"
              onClick={() => setSubView("kurikulum")}
              className={`px-3.5 py-2 rounded-xl text-xs font-black cursor-pointer ${
                subView === "kurikulum" ? "bg-teal-400 text-slate-950" : "bg-white/15 text-white"
              }`}
            >
              Kurikulum 7 Level ({lessons.length})
            </button>
          </div>
        </div>
      </Card>

      {/* Non-Financial Isolation Notice */}
      <div className="p-3 rounded-2xl bg-amber-50 border border-amber-200 text-xs text-amber-950 flex items-center gap-2">
        <ShieldAlert className="w-4 h-4 text-amber-600 shrink-0" />
        <span>
          <strong>Pemberitahuan Data Latihan:</strong> Seluruh modal, penjualan, dan laba/rugi di
          Akademi Wirausaha hanya berupa simulasi belajar dan{" "}
          <strong>tidak tercatat ke Kas PPG atau transaksi keuangan nyata</strong>.
        </span>
      </div>

      {subView === "simulasi" ? (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
          <Card className="lg:col-span-5 rounded-2xl border-slate-200 p-4 space-y-3">
            <div className="text-xs font-black text-slate-900 flex items-center gap-1.5">
              <Calculator className="w-4 h-4 text-teal-600" /> Panel Keputusan Pemilik Usaha
            </div>
            <form onSubmit={handleRunSimulation} className="space-y-2.5 text-xs">
              <div>
                <label className="block font-bold mb-1">Pilih Jenis Usaha (5 Skenario)</label>
                <select
                  value={businessType}
                  onChange={(e) => handleBusinessTypeChange(e.target.value as BusinessTypeKey)}
                  className="w-full rounded-xl border border-slate-300 px-3 py-2 bg-white"
                >
                  {(Object.keys(BUSINESS_TYPE_PROFILES) as BusinessTypeKey[]).map((k) => (
                    <option key={k} value={k}>
                      {BUSINESS_TYPE_PROFILES[k].label} (Est. HPP Bahan Rp
                      {BUSINESS_TYPE_PROFILES[k].baseUnitMaterialCost.toLocaleString("id-ID")})
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block font-bold mb-1">Kondisi Pasar / Skenario</label>
                <select
                  value={scenarioKey}
                  onChange={(e) => setScenarioKey(e.target.value as BusinessScenarioKey)}
                  className="w-full rounded-xl border border-slate-300 px-3 py-2 bg-white"
                >
                  {(Object.keys(BUSINESS_SCENARIO_PROFILES) as BusinessScenarioKey[]).map((k) => (
                    <option key={k} value={k}>
                      {BUSINESS_SCENARIO_PROFILES[k].label}
                    </option>
                  ))}
                </select>
                <div className="text-[11px] text-slate-500 mt-1">
                  {BUSINESS_SCENARIO_PROFILES[scenarioKey].summaryHint}
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block font-bold mb-1">Modal Awal (Rp)</label>
                  <input
                    type="number"
                    min={50000}
                    step={10000}
                    value={initialCapital}
                    onChange={(e) => setInitialCapital(Number(e.target.value))}
                    className="w-full rounded-xl border border-slate-300 px-2.5 py-1.5"
                  />
                </div>
                <div>
                  <label className="block font-bold mb-1">Anggaran Bahan (Rp)</label>
                  <input
                    type="number"
                    min={0}
                    step={5000}
                    value={rawMaterialBudget}
                    onChange={(e) => setRawMaterialBudget(Number(e.target.value))}
                    className="w-full rounded-xl border border-slate-300 px-2.5 py-1.5"
                  />
                </div>
                <div>
                  <label className="block font-bold mb-1">Target Produksi (unit)</label>
                  <input
                    type="number"
                    min={1}
                    value={productionUnits}
                    onChange={(e) => setProductionUnits(Number(e.target.value))}
                    className="w-full rounded-xl border border-slate-300 px-2.5 py-1.5"
                  />
                </div>
                <div>
                  <label className="block font-bold mb-1">Harga Jual / Unit (Rp)</label>
                  <input
                    type="number"
                    min={500}
                    step={500}
                    value={sellingPricePerUnit}
                    onChange={(e) => setSellingPricePerUnit(Number(e.target.value))}
                    className="w-full rounded-xl border border-slate-300 px-2.5 py-1.5"
                  />
                </div>
                <div>
                  <label className="block font-bold mb-1">Anggaran Promosi (Rp)</label>
                  <input
                    type="number"
                    min={0}
                    step={5000}
                    value={promoBudget}
                    onChange={(e) => setPromoBudget(Number(e.target.value))}
                    className="w-full rounded-xl border border-slate-300 px-2.5 py-1.5"
                  />
                </div>
                <div>
                  <label className="block font-bold mb-1">Biaya Operasional Lain</label>
                  <input
                    type="number"
                    min={0}
                    step={5000}
                    value={otherOperatingCost}
                    onChange={(e) => setOtherOperatingCost(Number(e.target.value))}
                    className="w-full rounded-xl border border-slate-300 px-2.5 py-1.5"
                  />
                </div>
              </div>

              <div>
                <label className="block font-bold mb-1">Kualitas Pelayanan Pelanggan</label>
                <select
                  value={serviceQualityLevel}
                  onChange={(e) => setServiceQualityLevel(Number(e.target.value) as 1 | 2 | 3)}
                  className="w-full rounded-xl border border-slate-300 px-3 py-2 bg-white"
                >
                  <option value={1}>1 — Standar (Rp0 ekstra)</option>
                  <option value={2}>2 — Baik (+Rp20.000 kemasan & servis)</option>
                  <option value={3}>3 — Prima (+Rp45.000 kemasan premium & bonus layanan)</option>
                </select>
              </div>

              <Button
                type="submit"
                className="w-full bg-teal-600 hover:bg-teal-700 font-black text-xs rounded-xl"
              >
                <PlayCircle className="w-4 h-4 mr-1.5" /> Jalankan Simulasi Usaha
              </Button>
            </form>
          </Card>

          <div className="lg:col-span-7 space-y-4">
            {!simResult ? (
              <Card className="rounded-2xl border-slate-200 p-8 text-center space-y-2">
                <Briefcase className="w-10 h-10 text-teal-600 mx-auto" />
                <div className="text-sm font-black text-slate-900">
                  Siap Menguji Keputusan Bisnis Anda?
                </div>
                <p className="text-xs text-slate-600 max-w-md mx-auto">
                  Atur modal, anggaran bahan, jumlah produksi, harga jual, promosi, serta pilih
                  skenario pasar di sebelah kiri lalu klik <strong>Jalankan Simulasi Usaha</strong>.
                </p>
              </Card>
            ) : (
              <>
                <Card className="rounded-2xl border-slate-200 p-4 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="text-sm font-black text-slate-900">
                      {simResult.evaluationFeedback.summaryLabel}
                    </div>
                    <Badge
                      className={
                        simResult.results.cashflowStatus === "SURPLUS"
                          ? "bg-emerald-100 text-emerald-900"
                          : simResult.results.cashflowStatus === "IMPAS"
                            ? "bg-amber-100 text-amber-900"
                            : "bg-rose-100 text-rose-900"
                      }
                    >
                      Arus Kas: {simResult.results.cashflowStatus}
                    </Badge>
                  </div>

                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
                    <div className="p-2.5 rounded-xl bg-slate-50 border border-slate-200">
                      <div className="text-slate-500">Terjual / Produksi</div>
                      <div className="font-black text-slate-900">
                        {simResult.results.unitsSold} / {simResult.results.unitsProduced}
                      </div>
                    </div>
                    <div className="p-2.5 rounded-xl bg-slate-50 border border-slate-200">
                      <div className="text-slate-500">Sisa Stok</div>
                      <div className="font-black text-slate-900">
                        {simResult.results.endingStock}
                      </div>
                    </div>
                    <div className="p-2.5 rounded-xl bg-emerald-50 border border-emerald-200">
                      <div className="text-emerald-700">Laba / Rugi</div>
                      <div className="font-black text-emerald-950">
                        Rp{simResult.results.profitLoss.toLocaleString("id-ID")}
                      </div>
                    </div>
                    <div className="p-2.5 rounded-xl bg-teal-50 border border-teal-200">
                      <div className="text-teal-700">Kepuasan Pelanggan</div>
                      <div className="font-black text-teal-950">
                        {simResult.results.customerSatisfaction}/100
                      </div>
                    </div>
                  </div>

                  {/* Chart Visualization */}
                  <div className="h-52 w-full">
                    <ResponsiveContainer width="100%" height="100%">
                      <BarChart data={chartData}>
                        <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                        <XAxis dataKey="name" tick={{ fontSize: 11 }} />
                        <YAxis tick={{ fontSize: 10 }} />
                        <Tooltip
                          formatter={(val) => `Rp${Number(val || 0).toLocaleString("id-ID")}`}
                        />
                        <Bar dataKey="nilai" fill="#0d9488" radius={[6, 6, 0, 0]} />
                      </BarChart>
                    </ResponsiveContainer>
                  </div>
                </Card>

                {/* Post-Game Strategic Evaluation */}
                <Card className="rounded-2xl border-slate-200 p-4 space-y-2.5 text-xs">
                  <div className="font-black text-slate-900">Evaluasi & Rekomendasi Strategi</div>
                  {simResult.evaluationFeedback.mistakesDetected.length > 0 && (
                    <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-950 space-y-1">
                      <div className="font-black flex items-center gap-1">
                        <AlertCircle className="w-3.5 h-3.5" /> Kesalahan / Risiko Terdeteksi:
                      </div>
                      {simResult.evaluationFeedback.mistakesDetected.map((m, i) => (
                        <div key={i}>• {m}</div>
                      ))}
                    </div>
                  )}
                  <div className="p-3 rounded-xl bg-sky-50 border border-sky-200 text-sky-950 space-y-1">
                    <div className="font-black">Peluang Perbaikan & Strategi:</div>
                    {simResult.evaluationFeedback.improvementOpportunities.map((o, i) => (
                      <div key={i}>• {o}</div>
                    ))}
                    {simResult.evaluationFeedback.strategyRecommendations.map((r, i) => (
                      <div key={`s-${i}`}>• {r}</div>
                    ))}
                  </div>
                </Card>
              </>
            )}
          </div>
        </div>
      ) : (
        /* Curriculum 7 Levels */
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
          <Card className="lg:col-span-4 rounded-2xl border-slate-200 p-3 space-y-1.5">
            {lessons.map((l) => (
              <button
                key={l.id}
                type="button"
                onClick={() => setSelectedLessonId(l.id)}
                className={`w-full text-left p-3 rounded-xl border text-xs transition cursor-pointer ${
                  activeLesson?.id === l.id
                    ? "border-teal-500 bg-teal-50 font-bold"
                    : "border-slate-100 hover:bg-slate-50"
                }`}
              >
                {l.title}
              </button>
            ))}
          </Card>
          {activeLesson && (
            <Card className="lg:col-span-8 rounded-2xl border-slate-200 p-5 space-y-3">
              <div className="flex items-start justify-between gap-2">
                <h4 className="text-lg font-black text-slate-900">{activeLesson.title}</h4>
                <Button
                  size="sm"
                  onClick={() => {
                    onMarkRead(activeLesson.id);
                    toast.success("Materi kewirausahaan ditandai selesai!");
                  }}
                  className="bg-teal-600 hover:bg-teal-700 text-xs font-bold rounded-xl"
                >
                  <CheckCircle2 className="w-4 h-4 mr-1" /> Selesai
                </Button>
              </div>
              <p className="text-xs text-slate-600">{activeLesson.description}</p>
              <div className="text-sm text-slate-800 leading-relaxed whitespace-pre-line">
                {activeLesson.bodyMarkdown}
              </div>
              {activeLesson.moralMessage && (
                <div className="p-3 rounded-xl bg-teal-50 border border-teal-200 text-xs text-teal-950">
                  <strong>Prinsip Bisnis Amanah:</strong> {activeLesson.moralMessage}
                </div>
              )}
            </Card>
          )}
        </div>
      )}
    </div>
  );
}
