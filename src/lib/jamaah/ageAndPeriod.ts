// ============================================================================
// DYNAMIC AGE ENGINE, DOB VALIDATOR, ASIA/JAKARTA TIMEZONE & 10 PERIOD PRESETS
// ============================================================================

import type { AgeCategory, PeriodFilterInput, ResolvedPeriodRange } from "./types";

const JAKARTA_TZ = "Asia/Jakarta";

const BULAN_ID = [
  "Januari",
  "Februari",
  "Maret",
  "April",
  "Mei",
  "Juni",
  "Juli",
  "Agustus",
  "September",
  "Oktober",
  "November",
  "Desember",
];

/**
 * Returns current date parts in Asia/Jakarta timezone regardless of server/browser locale.
 */
export function getJakartaDateParts(date: Date = new Date()): {
  year: number;
  month: number; // 1..12
  day: number;   // 1..31
  hour: string;
  minute: string;
  second: string;
  isoDate: string; // YYYY-MM-DD
} {
  const formatter = new Intl.DateTimeFormat("en-CA", {
    timeZone: JAKARTA_TZ,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });

  const parts = formatter.formatToParts(date);
  const get = (t: string) => parts.find((p) => p.type === t)?.value || "00";
  const yearStr = get("year");
  const monthStr = get("month");
  const dayStr = get("day");
  const hourStr = get("hour") === "24" ? "00" : get("hour");

  return {
    year: Number(yearStr),
    month: Number(monthStr),
    day: Number(dayStr),
    hour: hourStr,
    minute: get("minute"),
    second: get("second"),
    isoDate: `${yearStr}-${monthStr}-${dayStr}`,
  };
}

export function getJakartaTodayIso(): string {
  return getJakartaDateParts(new Date()).isoDate;
}

export function formatJakartaDate(dateInput?: string | Date | null): string {
  const d = dateInput instanceof Date ? dateInput : dateInput ? new Date(dateInput) : new Date();
  const safe = Number.isNaN(d.getTime()) ? new Date() : d;
  const p = getJakartaDateParts(safe);
  return `${p.day} ${BULAN_ID[p.month - 1]} ${p.year}`;
}

export function formatJakartaTime(dateInput?: string | Date | null): string {
  const d = dateInput instanceof Date ? dateInput : dateInput ? new Date(dateInput) : new Date();
  const safe = Number.isNaN(d.getTime()) ? new Date() : d;
  const p = getJakartaDateParts(safe);
  return `${p.hour}:${p.minute}:${p.second} WIB`;
}

export function formatIsoDateToId(isoDate?: string | null): string {
  if (!isoDate || !/^\d{4}-\d{2}-\d{2}$/.test(isoDate)) return "-";
  const [y, m, d] = isoDate.split("-").map(Number);
  if (m < 1 || m > 12) return isoDate;
  return `${d} ${BULAN_ID[m - 1]} ${y}`;
}

/**
 * Strict calendar date validation for YYYY-MM-DD (catches 2020-02-30, future DOB, etc.)
 */
export function validateDateOfBirth(
  dob?: string | null,
  referenceDateIso: string = getJakartaTodayIso()
): { valid: boolean; reason?: string; age: number | null } {
  if (!dob || !String(dob).trim()) {
    return { valid: false, reason: "Tanggal lahir belum diisi", age: null };
  }
  const clean = String(dob).trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(clean)) {
    return { valid: false, reason: "Format tanggal lahir harus YYYY-MM-DD", age: null };
  }

  const [y, m, d] = clean.split("-").map(Number);
  if (m < 1 || m > 12 || d < 1 || d > 31) {
    return { valid: false, reason: "Bulan atau tanggal lahir di luar rentang kalender", age: null };
  }

  // Verify calendar rollover (e.g., Feb 30 -> Mar 2)
  const check = new Date(Date.UTC(y, m - 1, d));
  if (
    check.getUTCFullYear() !== y ||
    check.getUTCMonth() !== m - 1 ||
    check.getUTCDate() !== d
  ) {
    return { valid: false, reason: `Tanggal kalender tidak valid (${clean})`, age: null };
  }

  if (clean > referenceDateIso) {
    return { valid: false, reason: "Tanggal lahir berada di masa depan", age: null };
  }

  const age = calculateDynamicAge(clean, referenceDateIso);
  if (age === null || age < 0 || age > 120) {
    return { valid: false, reason: "Umur hasil perhitungan tidak masuk akal (>120 tahun)", age };
  }

  return { valid: true, age };
}

/**
 * Optional DOB validation: allows empty/null DOB without fabricating synthetic dates,
 * while strictly validating calendar format & bounds when a value is supplied.
 */
export function validateOptionalDateOfBirth(
  dob?: string | null,
  referenceDateIso: string = getJakartaTodayIso()
): { valid: boolean; isEmpty: boolean; reason?: string; age: number | null; normalizedIso: string } {
  const clean = String(dob ?? "").trim();
  if (!clean) {
    return { valid: true, isEmpty: true, age: null, normalizedIso: "" };
  }
  const check = validateDateOfBirth(clean, referenceDateIso);
  return {
    valid: check.valid,
    isEmpty: false,
    reason: check.reason,
    age: check.age,
    normalizedIso: check.valid ? clean : "",
  };
}

/**
 * Calculates exact age in full years taking birth month and birth day into account.
 */
export function calculateDynamicAge(
  dob?: string | null,
  referenceDateIso: string = getJakartaTodayIso()
): number | null {
  if (!dob || !/^\d{4}-\d{2}-\d{2}$/.test(dob.trim())) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(referenceDateIso)) return null;

  const [by, bm, bd] = dob.trim().split("-").map(Number);
  const [ry, rm, rd] = referenceDateIso.split("-").map(Number);

  // Validate calendar date quickly
  const check = new Date(Date.UTC(by, bm - 1, bd));
  if (
    check.getUTCFullYear() !== by ||
    check.getUTCMonth() !== bm - 1 ||
    check.getUTCDate() !== bd
  ) {
    return null;
  }

  if (dob.trim() > referenceDateIso) return null;

  let age = ry - by;
  if (rm < bm || (rm === bm && rd < bd)) {
    age -= 1;
  }
  return age < 0 ? null : age;
}

/**
 * 5 Official Age Categories:
 * - Caberawit: 0–12 tahun
 * - Pra Remaja: 13–15 tahun
 * - Muda-mudi: 16–20 tahun
 * - Usia Nikah: 21–30 tahun
 * - Jama'ah Dewasa: 31 tahun ke atas
 */
export function getAgeCategoryFromAge(age: number | null): AgeCategory | "Belum Diisi" {
  if (age === null || Number.isNaN(age) || age < 0) return "Belum Diisi";
  if (age <= 12) return "Caberawit";
  if (age <= 15) return "Pra Remaja";
  if (age <= 20) return "Muda-mudi";
  if (age <= 30) return "Usia Nikah";
  return "Jama'ah Dewasa";
}

export function getAgeCategoryFromDob(
  dob?: string | null,
  referenceDateIso: string = getJakartaTodayIso()
): AgeCategory | "Belum Diisi" {
  const age = calculateDynamicAge(dob, referenceDateIso);
  return getAgeCategoryFromAge(age);
}

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

function formatUtcDate(d: Date): string {
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`;
}

/**
 * Resolves 10 report period presets cleanly using Asia/Jakarta calendar dates.
 * Semesters strictly follow calendar year:
 * - Semester 1: Jan 1 – Jun 30
 * - Semester 2: Jul 1 – Dec 31
 */
export function resolvePeriodRange(
  input: PeriodFilterInput,
  todayIso: string = getJakartaTodayIso()
): ResolvedPeriodRange {
  const [ty, tm, td] = todayIso.split("-").map(Number);
  const targetYear = input.year || ty;
  const todayUtc = new Date(Date.UTC(ty, tm - 1, td));

  switch (input.preset) {
    case "TODAY": {
      return {
        preset: "TODAY",
        label: `Hari Ini (${formatIsoDateToId(todayIso)})`,
        startDate: todayIso,
        endDate: todayIso,
        year: ty,
      };
    }
    case "YESTERDAY": {
      const yest = new Date(todayUtc);
      yest.setUTCDate(yest.getUTCDate() - 1);
      const iso = formatUtcDate(yest);
      return {
        preset: "YESTERDAY",
        label: `Kemarin (${formatIsoDateToId(iso)})`,
        startDate: iso,
        endDate: iso,
        year: yest.getUTCFullYear(),
      };
    }
    case "THIS_WEEK": {
      // Monday-start week
      const dow = todayUtc.getUTCDay(); // 0=Sun..6=Sat
      const diffToMon = dow === 0 ? 6 : dow - 1;
      const mon = new Date(todayUtc);
      mon.setUTCDate(mon.getUTCDate() - diffToMon);
      const sun = new Date(mon);
      sun.setUTCDate(sun.getUTCDate() + 6);
      const startDate = formatUtcDate(mon);
      const endDate = formatUtcDate(sun);
      return {
        preset: "THIS_WEEK",
        label: `Minggu Ini (${formatIsoDateToId(startDate)} – ${formatIsoDateToId(endDate)})`,
        startDate,
        endDate,
        year: ty,
      };
    }
    case "THIS_MONTH": {
      const startDate = `${targetYear}-${pad2(tm)}-01`;
      const lastDay = new Date(Date.UTC(targetYear, tm, 0)).getUTCDate();
      const endDate = `${targetYear}-${pad2(tm)}-${pad2(lastDay)}`;
      return {
        preset: "THIS_MONTH",
        label: `Bulan ${BULAN_ID[tm - 1]} ${targetYear}`,
        startDate,
        endDate,
        year: targetYear,
      };
    }
    case "LAST_MONTH": {
      const prevMonthDate = new Date(Date.UTC(targetYear, tm - 2, 1));
      const py = prevMonthDate.getUTCFullYear();
      const pm = prevMonthDate.getUTCMonth() + 1;
      const lastDay = new Date(Date.UTC(py, pm, 0)).getUTCDate();
      return {
        preset: "LAST_MONTH",
        label: `Bulan Sebelumnya (${BULAN_ID[pm - 1]} ${py})`,
        startDate: `${py}-${pad2(pm)}-01`,
        endDate: `${py}-${pad2(pm)}-${pad2(lastDay)}`,
        year: py,
      };
    }
    case "SEMESTER_1": {
      return {
        preset: "SEMESTER_1",
        label: `Semester 1 Tahun ${targetYear} (1 Januari – 30 Juni ${targetYear})`,
        startDate: `${targetYear}-01-01`,
        endDate: `${targetYear}-06-30`,
        year: targetYear,
      };
    }
    case "SEMESTER_2": {
      return {
        preset: "SEMESTER_2",
        label: `Semester 2 Tahun ${targetYear} (1 Juli – 31 Desember ${targetYear})`,
        startDate: `${targetYear}-07-01`,
        endDate: `${targetYear}-12-31`,
        year: targetYear,
      };
    }
    case "THIS_YEAR": {
      return {
        preset: "THIS_YEAR",
        label: `Tahun ${targetYear} (1 Januari – 31 Desember ${targetYear})`,
        startDate: `${targetYear}-01-01`,
        endDate: `${targetYear}-12-31`,
        year: targetYear,
      };
    }
    case "LAST_YEAR": {
      const prevY = targetYear - 1;
      return {
        preset: "LAST_YEAR",
        label: `Tahun Sebelumnya (${prevY})`,
        startDate: `${prevY}-01-01`,
        endDate: `${prevY}-12-31`,
        year: prevY,
      };
    }
    case "CUSTOM":
    default: {
      const start = input.customStart && /^\d{4}-\d{2}-\d{2}$/.test(input.customStart)
        ? input.customStart
        : `${targetYear}-01-01`;
      const end = input.customEnd && /^\d{4}-\d{2}-\d{2}$/.test(input.customEnd)
        ? input.customEnd
        : todayIso;
      const [s, e] = start <= end ? [start, end] : [end, start];
      return {
        preset: "CUSTOM",
        label: `Rentang Khusus (${formatIsoDateToId(s)} – ${formatIsoDateToId(e)})`,
        startDate: s,
        endDate: e,
        year: Number(s.slice(0, 4)) || targetYear,
      };
    }
  }
}

export const PERIOD_PRESET_OPTIONS: { value: PeriodFilterInput["preset"]; label: string }[] = [
  { value: "TODAY", label: "Hari ini" },
  { value: "YESTERDAY", label: "Kemarin" },
  { value: "THIS_WEEK", label: "Minggu ini" },
  { value: "THIS_MONTH", label: "Bulan ini" },
  { value: "LAST_MONTH", label: "Bulan sebelumnya" },
  { value: "SEMESTER_1", label: "Semester 1 (Jan–Jun)" },
  { value: "SEMESTER_2", label: "Semester 2 (Jul–Des)" },
  { value: "THIS_YEAR", label: "Tahun ini" },
  { value: "LAST_YEAR", label: "Tahun sebelumnya" },
  { value: "CUSTOM", label: "Rentang tanggal khusus" },
];
