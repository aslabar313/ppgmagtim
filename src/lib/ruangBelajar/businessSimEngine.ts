// ============================================================================
// BUSINESS SIMULATION GAME ENGINE — AKADEMI WIRAUSAHA PPG MAGTIM
// Terinspirasi dari prinsip manajemen usaha (seperti ILO SIYB).
// PENTING: Seluruh angka adalah DATA SIMULASI LATIHAN.
// TIDAK TERHUBUNG dengan Kas PPG atau transaksi keuangan operasional.
// ============================================================================

import type {
  BusinessScenarioKey,
  BusinessSimulationDecisions,
  BusinessSimulationEvaluation,
  BusinessSimulationResults,
  BusinessTypeKey,
} from "./types";

export interface BusinessTypeProfile {
  key: BusinessTypeKey;
  label: string;
  unitLabel: string;
  baseUnitMaterialCost: number;
  suggestedPrice: number;
  baseDemandUnits: number;
  baseFixedCost: number;
  description: string;
}

export interface BusinessScenarioProfile {
  key: BusinessScenarioKey;
  label: string;
  demandMultiplier: number;
  materialCostMultiplier: number;
  priceSensitivity: number;
  recommendedCapitalMax?: number;
  summaryHint: string;
}

export const BUSINESS_TYPE_PROFILES: Record<BusinessTypeKey, BusinessTypeProfile> = {
  minuman: {
    key: "minuman",
    label: "Usaha Minuman Segar",
    unitLabel: "gelas",
    baseUnitMaterialCost: 3500,
    suggestedPrice: 7000,
    baseDemandUnits: 85,
    baseFixedCost: 120000,
    description: "Minuman sehat & es rempah untuk lingkungan remaja/masyarakat.",
  },
  makanan_ringan: {
    key: "makanan_ringan",
    label: "Usaha Makanan Ringan",
    unitLabel: "kemasan",
    baseUnitMaterialCost: 5000,
    suggestedPrice: 9000,
    baseDemandUnits: 70,
    baseFixedCost: 140000,
    description: "Camilan kemasan higienis dengan perputaran stok cepat.",
  },
  toko_harian: {
    key: "toko_harian",
    label: "Toko Kebutuhan Harian",
    unitLabel: "paket",
    baseUnitMaterialCost: 12000,
    suggestedPrice: 16500,
    baseDemandUnits: 50,
    baseFixedCost: 220000,
    description: "Kebutuhan pokok warga sekitar dengan margin terukur.",
  },
  pakaian: {
    key: "pakaian",
    label: "Usaha Pakaian & Busana Muslim",
    unitLabel: "pcs",
    baseUnitMaterialCost: 45000,
    suggestedPrice: 75000,
    baseDemandUnits: 18,
    baseFixedCost: 250000,
    description: "Busana muslim rapi dengan modal per unit lebih tinggi.",
  },
  jasa: {
    key: "jasa",
    label: "Usaha Jasa (Desain / Percetakan / Les)",
    unitLabel: "layanan",
    baseUnitMaterialCost: 8000,
    suggestedPrice: 25000,
    baseDemandUnits: 28,
    baseFixedCost: 150000,
    description: "Usaha berbasis keahlian dengan biaya bahan rendah & peran layanan tinggi.",
  },
};

export const BUSINESS_SCENARIO_PROFILES: Record<BusinessScenarioKey, BusinessScenarioProfile> = {
  pasar_normal: {
    key: "pasar_normal",
    label: "Pasar Normal",
    demandMultiplier: 1.0,
    materialCostMultiplier: 1.0,
    priceSensitivity: 1.0,
    summaryHint: "Permintaan stabil, fokus pada efisiensi biaya dan harga wajar.",
  },
  penjualan_menurun: {
    key: "penjualan_menurun",
    label: "Penjualan Menurun",
    demandMultiplier: 0.65,
    materialCostMultiplier: 1.0,
    priceSensitivity: 1.25,
    summaryHint: "Daya beli melemah; hindari produksi berlebihan agar kas tidak macet di stok.",
  },
  harga_bahan_naik: {
    key: "harga_bahan_naik",
    label: "Harga Bahan Naik",
    demandMultiplier: 0.9,
    materialCostMultiplier: 1.35,
    priceSensitivity: 1.1,
    summaryHint: "Harga bahan baku naik 35%; hitung ulang HPP dan jaga margin.",
  },
  persaingan_meningkat: {
    key: "persaingan_meningkat",
    label: "Persaingan Meningkat",
    demandMultiplier: 0.8,
    materialCostMultiplier: 1.0,
    priceSensitivity: 1.4,
    summaryHint:
      "Banyak kompetitor; kualitas layanan dan promosi tepat sasaran menentukan penjualan.",
  },
  stok_berlebih: {
    key: "stok_berlebih",
    label: "Stok Berlebih",
    demandMultiplier: 0.75,
    materialCostMultiplier: 0.95,
    priceSensitivity: 1.3,
    summaryHint: "Risiko stok menumpuk; sesuaikan volume produksi dengan daya serap pasar.",
  },
  modal_terbatas: {
    key: "modal_terbatas",
    label: "Modal Terbatas",
    demandMultiplier: 0.95,
    materialCostMultiplier: 1.05,
    priceSensitivity: 1.1,
    recommendedCapitalMax: 600000,
    summaryHint: "Modal ketat; prioritaskan perputaran cepat dan tekan biaya tetap.",
  },
};

export function runBusinessSimulation(decisions: BusinessSimulationDecisions): {
  results: BusinessSimulationResults;
  evaluation: BusinessSimulationEvaluation;
} {
  const bProfile = BUSINESS_TYPE_PROFILES[decisions.businessType] || BUSINESS_TYPE_PROFILES.minuman;
  const sProfile =
    BUSINESS_SCENARIO_PROFILES[decisions.scenarioKey] || BUSINESS_SCENARIO_PROFILES.pasar_normal;

  const effectiveCapital = Math.max(50000, Math.round(decisions.initialCapital));
  const unitMaterialCost = Math.round(
    bProfile.baseUnitMaterialCost * sProfile.materialCostMultiplier,
  );

  // Actual producible units bounded by rawMaterialBudget & requested productionUnits
  const maxUnitsByBudget = Math.floor(
    Math.max(0, decisions.rawMaterialBudget) / Math.max(1, unitMaterialCost),
  );
  const unitsProduced = Math.max(
    0,
    Math.min(Math.round(decisions.productionUnits), maxUnitsByBudget),
  );
  const actualMaterialSpent = unitsProduced * unitMaterialCost;

  // Demand model based on price ratio, promo boost, and service quality
  const safePrice = Math.max(500, Math.round(decisions.sellingPricePerUnit));
  const priceRatio = safePrice / bProfile.suggestedPrice;
  const priceFactor =
    priceRatio <= 1
      ? 1 + (1 - priceRatio) * 0.45
      : Math.max(0.15, 1 - (priceRatio - 1) * sProfile.priceSensitivity * 1.15);

  const promoRatio = Math.min(
    1.5,
    Math.max(0, decisions.promoBudget) / Math.max(1, effectiveCapital * 0.15),
  );
  const promoBoost = 1 + Math.min(0.35, promoRatio * 0.22);

  const serviceBonus =
    decisions.serviceQualityLevel === 3 ? 1.18 : decisions.serviceQualityLevel === 2 ? 1.05 : 0.92;
  const serviceExtraCost =
    decisions.serviceQualityLevel === 3 ? 45000 : decisions.serviceQualityLevel === 2 ? 20000 : 0;

  const estimatedDemand = Math.max(
    0,
    Math.round(
      bProfile.baseDemandUnits *
        sProfile.demandMultiplier *
        priceFactor *
        promoBoost *
        serviceBonus,
    ),
  );

  const unitsSold = Math.min(unitsProduced, estimatedDemand);
  const endingStock = Math.max(0, unitsProduced - unitsSold);

  const revenue = unitsSold * safePrice;
  const fixedCost =
    bProfile.baseFixedCost +
    Math.max(0, Math.round(decisions.otherOperatingCost)) +
    serviceExtraCost;
  const variableCost = actualMaterialSpent;
  const promoCost = Math.max(0, Math.round(decisions.promoBudget));
  const totalCost = fixedCost + variableCost + promoCost;
  const profitLoss = revenue - totalCost;
  const cashRemaining = effectiveCapital + profitLoss;

  const cashflowStatus: BusinessSimulationResults["cashflowStatus"] =
    profitLoss > 0 ? "SURPLUS" : profitLoss === 0 ? "IMPAS" : "DEFISIT";

  // Customer satisfaction 0..100
  let satisfaction = 65;
  if (decisions.serviceQualityLevel === 3) satisfaction += 20;
  else if (decisions.serviceQualityLevel === 2) satisfaction += 10;
  else satisfaction -= 8;
  if (priceRatio <= 1.05) satisfaction += 10;
  else if (priceRatio > 1.35) satisfaction -= 18;
  if (unitsProduced < estimatedDemand * 0.6) satisfaction -= 10; // stockout disappointment
  const customerSatisfaction = Math.max(15, Math.min(100, Math.round(satisfaction)));

  const contributionMargin = safePrice - unitMaterialCost;
  const breakEvenUnits =
    contributionMargin > 0
      ? Math.ceil((fixedCost + promoCost) / contributionMargin)
      : unitsProduced + 999;

  const results: BusinessSimulationResults = {
    unitsProduced,
    unitsSold,
    endingStock,
    revenue,
    fixedCost,
    variableCost,
    promoCost,
    totalCost,
    profitLoss,
    cashRemaining,
    cashflowStatus,
    customerSatisfaction,
    breakEvenUnits,
  };

  // Build structured educational evaluation
  const mistakesDetected: string[] = [];
  const improvementOpportunities: string[] = [];
  const strategyRecommendations: string[] = [];

  if (decisions.productionUnits > maxUnitsByBudget) {
    mistakesDetected.push(
      `Target produksi (${decisions.productionUnits} ${bProfile.unitLabel}) melebihi anggaran bahan (${maxUnitsByBudget} ${bProfile.unitLabel} maksimum pada biaya bahan Rp${unitMaterialCost.toLocaleString("id-ID")}/unit).`,
    );
  }
  if (safePrice <= unitMaterialCost) {
    mistakesDetected.push(
      `Harga jual (Rp${safePrice.toLocaleString("id-ID")}) tidak menutup biaya bahan per unit (Rp${unitMaterialCost.toLocaleString("id-ID")}), sehingga setiap penjualan justru rugi.`,
    );
  }
  if (endingStock > Math.max(5, Math.round(unitsProduced * 0.35))) {
    mistakesDetected.push(
      `Stok tersisa cukup tinggi (${endingStock} ${bProfile.unitLabel}), modal tertahan pada barang belum terjual.`,
    );
    improvementOpportunities.push(
      "Sesuaikan batch produksi dengan proyeksi permintaan skenario pasar.",
    );
  }
  if (promoCost > effectiveCapital * 0.25) {
    mistakesDetected.push("Anggaran promosi melebihi 25% modal awal sehingga membebani arus kas.");
    improvementOpportunities.push(
      "Gunakan promosi hemat biaya (relasi komunitas, media sosial organik) sebelum belanja iklan besar.",
    );
  }
  if (cashRemaining < 0) {
    mistakesDetected.push(
      "Kas akhir negatif (defisit modal); usaha berisiko berhenti tanpa tambahan likuiditas.",
    );
  }
  if (decisions.serviceQualityLevel === 1) {
    improvementOpportunities.push(
      "Meningkatkan pelayanan pelanggan dari Standar ke Baik/Prima dapat menjaga repeat order.",
    );
  }

  if (mistakesDetected.length === 0 && profitLoss > 0) {
    strategyRecommendations.push(
      "Pertahankan disiplin pencatatan arus kas dan sisihkan minimal 20% laba untuk cadangan modal.",
    );
  }
  strategyRecommendations.push(
    `Titik impas (BEP) berada di ${breakEvenUnits} ${bProfile.unitLabel}. Pastikan target penjualan melampaui angka BEP sebelum memperbesar biaya tetap.`,
  );
  strategyRecommendations.push(`Catatan skenario (${sProfile.label}): ${sProfile.summaryHint}`);

  const summaryLabel =
    profitLoss > 0 && cashRemaining >= effectiveCapital
      ? "Kinerja Baik — Usaha Mencetak Laba & Arus Kas Sehat"
      : profitLoss >= 0
        ? "Cukup Baik — Margin Masih Tipis, Perlu Efisiensi"
        : "Perlu Perbaikan — Usaha Mengalami Rugi pada Skenario Ini";

  const evaluation: BusinessSimulationEvaluation = {
    summaryLabel,
    decisionsReview: [
      `Jenis Usaha: ${bProfile.label} | Skenario: ${sProfile.label}`,
      `Modal Awal: Rp${effectiveCapital.toLocaleString("id-ID")} | Anggaran Bahan: Rp${decisions.rawMaterialBudget.toLocaleString("id-ID")}`,
      `Produksi Terwujud: ${unitsProduced} ${bProfile.unitLabel} | Harga Jual: Rp${safePrice.toLocaleString("id-ID")}`,
      `Promosi: Rp${promoCost.toLocaleString("id-ID")} | Level Layanan: ${decisions.serviceQualityLevel}/3`,
    ],
    impactPoints: [
      `Terjual ${unitsSold} dari ${unitsProduced} ${bProfile.unitLabel} (Sisa stok: ${endingStock}).`,
      `Pendapatan Rp${revenue.toLocaleString("id-ID")} vs Total Biaya Rp${totalCost.toLocaleString("id-ID")}.`,
      `Laba/Rugi Bersih: Rp${profitLoss.toLocaleString("id-ID")} (${cashflowStatus}).`,
      `Kas Akhir Simulasi: Rp${cashRemaining.toLocaleString("id-ID")} | Kepuasan Pelanggan: ${customerSatisfaction}/100.`,
    ],
    mistakesDetected,
    improvementOpportunities:
      improvementOpportunities.length > 0
        ? improvementOpportunities
        : ["Evaluasi variasi harga jual dan kontrol HPP secara berkala."],
    strategyRecommendations,
  };

  return { results, evaluation };
}
