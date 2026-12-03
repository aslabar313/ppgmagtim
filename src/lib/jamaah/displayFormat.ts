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
