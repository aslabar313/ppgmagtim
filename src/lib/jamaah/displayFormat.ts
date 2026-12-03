// ============================================================================
// DISPLAY FORMATTING HELPERS (UI & REPORT LAYER ONLY)
// Preserves underlying database primary keys, foreign keys, and canonical values.
// ============================================================================

/**
 * Removes leading "Desa " prefix for cleaner UI and report labels
 * (e.g. "Desa Selatan" -> "Selatan", "Desa Tengah" -> "Tengah").
 */
export function formatDesaDisplayName(name?: string | null): string {
  const trimmed = (name || "").trim();
  if (!trimmed) return "";
  if (trimmed === "-") return "-";
  return trimmed.replace(/^desa\s+/i, "").trim();
}

/**
 * Removes leading "Kelompok " prefix for cleaner UI and report labels
 * (e.g. "Kelompok Karas" -> "Karas", "Kelompok Soco" -> "Soco").
 */
export function formatKelompokDisplayName(name?: string | null): string {
  const trimmed = (name || "").trim();
  if (!trimmed) return "";
  if (trimmed === "-") return "-";
  return trimmed.replace(/^kelompok\s+/i, "").trim();
}

/**
 * Formats full gender values to short PDF codes without altering stored values:
 * "Laki-laki" -> "L", "Perempuan" -> "P".
 */
export function formatGenderShortLabel(gender?: string | null): string {
  const trimmed = (gender || "").trim();
  if (!trimmed || trimmed === "-") return "-";
  const lower = trimmed.toLowerCase();
  if (lower === "l" || lower === "laki-laki" || lower.startsWith("laki")) return "L";
  if (lower === "p" || lower === "perempuan" || lower.startsWith("perempuan")) return "P";
  return trimmed;
}

/**
 * Formats an ISO date string (YYYY-MM-DD or YYYY-MM-DDTHH:mm...) into
 * DD-MM-YYYY without using JavaScript Date() parsing (avoids timezone day shift).
 */
export function formatDateDDMMYYYY(dateInput?: string | null): string {
  const raw = (dateInput || "").trim();
  if (!raw || raw === "-") return "-";

  // Canonical YYYY-MM-DD or ISO timestamp prefix
  const isoMatch = raw.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (isoMatch) {
    const [, yyyy, mm, dd] = isoMatch;
    return `${dd.padStart(2, "0")}-${mm.padStart(2, "0")}-${yyyy}`;
  }

  // Already DD-MM-YYYY or D-M-YYYY (pad to 2 digits)
  const dmyMatch = raw.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/);
  if (dmyMatch) {
    const [, dd, mm, yyyy] = dmyMatch;
    return `${dd.padStart(2, "0")}-${mm.padStart(2, "0")}-${yyyy}`;
  }

  return raw;
}
