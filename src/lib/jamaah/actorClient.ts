// ============================================================================
// BROWSER CLIENT HELPERS FOR DATABASE JAMA'AH
// ============================================================================

import { resolveJamaahActor } from "./jamaahService";
import type { JamaahActorContext } from "./types";

export function getBrowserJamaahActor(userRole?: string): JamaahActorContext {
  if (typeof window === "undefined") {
    return resolveJamaahActor("viewer", userRole || "Viewer", "Semua");
  }
  const username = localStorage.getItem("sim_tpq_logged_user") || "";
  const storedRole = userRole || localStorage.getItem("sim_tpq_logged_role") || "Viewer";
  const scope = localStorage.getItem("sim_tpq_active_scope") || "Semua";
  return resolveJamaahActor(username, storedRole, scope);
}

export function triggerBrowserDownload(
  bytes: Uint8Array,
  filename: string,
  mimeType: string
): void {
  if (typeof window === "undefined") return;
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const blob = new Blob([copy.buffer], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export async function syncJamaahActionToServer(payload: Record<string, unknown>): Promise<void> {
  if (typeof window === "undefined") return;
  const username = localStorage.getItem("sim_tpq_logged_user") || "";
  if (!username) return;
  try {
    await fetch("/api/jamaah-sync", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...payload, username }),
    });
  } catch {
    // Offline-tolerant: local cache remains consistent
  }
}
