// LocalStorage helpers with in-memory runtime cache, versioned envelope, and explicit QuotaExceededError handling
const memoryStorage: Record<string, string> = {};
export const LOCAL_CACHE_VERSION = 2;

export interface StorageQuotaWarning {
  key: string;
  approxBytes: number;
  message: string;
  occurredAt: string;
}

let lastStorageWarning: StorageQuotaWarning | null = null;
const storageWarningListeners = new Set<(warning: StorageQuotaWarning) => void>();

export function getLastStorageQuotaWarning(): StorageQuotaWarning | null {
  return lastStorageWarning;
}

export function onStorageQuotaWarning(listener: (warning: StorageQuotaWarning) => void): () => void {
  storageWarningListeners.add(listener);
  return () => {
    storageWarningListeners.delete(listener);
  };
}

function reportStorageWarning(warning: StorageQuotaWarning): void {
  lastStorageWarning = warning;
  console.warn(`[StorageCache] ${warning.message} (key=${warning.key}, bytes=${warning.approxBytes})`);
  for (const listener of storageWarningListeners) {
    try {
      listener(warning);
    } catch {
      // ignore listener errors
    }
  }
}

export function isQuotaExceededError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const e = err as { name?: string; code?: number };
  return (
    e.name === "QuotaExceededError" ||
    e.name === "NS_ERROR_DOM_QUOTA_REACHED" ||
    e.code === 22 ||
    e.code === 1014
  );
}

export function removeLocalCacheKey(key: string): void {
  delete memoryStorage[key];
  if (typeof window !== "undefined" && window.localStorage) {
    try {
      window.localStorage.removeItem(key);
    } catch (err) {
      console.warn(`[StorageCache] Failed to remove key '${key}':`, err);
    }
  }
}

export function getRawCacheItem(key: string): string | null {
  if (typeof window !== "undefined" && window.localStorage) {
    try {
      const item = window.localStorage.getItem(key);
      if (item !== null) {
        memoryStorage[key] = item;
        return item;
      }
    } catch (err) {
      console.warn(`[StorageCache] Failed reading localStorage key '${key}':`, err);
    }
  }
  return memoryStorage[key] ?? null;
}

export const loadData = <T>(key: string, initialData: T): T => {
  const raw = getRawCacheItem(key);
  if (!raw) return initialData;
  try {
    const parsed = JSON.parse(raw);
    if (parsed === null || parsed === undefined) return initialData;
    if (Array.isArray(initialData) && !Array.isArray(parsed)) return initialData;
    return parsed;
  } catch (error) {
    console.warn(`[StorageCache] Corrupt JSON for key '${key}', returning default:`, error);
    return initialData;
  }
};

const SKIP_AUTO_AUDIT_KEYS = new Set([
  "sim_tpq_audit_logs",
  "sim_tpq_jamaah_master_store_v1",
  "sim_tpq_generus",
  "sim_tpq_kelompok",
  "sim_tpq_presensi_unified_store_v1",
  "sim_tpq_face_profiles_v1",
  "sim_tpq_face_enrollments_v1",
  "sim_tpq_face_templates_v1",
  "sim_tpq_face_scan_events_v1",
]);

function evictRedundantClientCaches(targetKey: string): void {
  if (typeof window === "undefined" || !window.localStorage) return;
  const redundantKeys = [
    "sim_tpq_generus", // derived from master store, never needed as duplicate key
    "sim_tpq_face_scan_events_v1",
    "sim_tpq_audit_logs",
  ];
  for (const rk of redundantKeys) {
    if (rk !== targetKey) {
      try {
        window.localStorage.removeItem(rk);
      } catch {
        // ignore
      }
    }
  }
}

export const saveData = <T>(key: string, data: T): void => {
  saveDataWithStatus(key, data);
};

export const saveDataWithStatus = <T>(key: string, data: T): boolean => {
  const jsonStr = JSON.stringify(data);
  memoryStorage[key] = jsonStr;

  if (typeof window === "undefined" || !window.localStorage) {
    return true;
  }

  try {
    window.localStorage.setItem(key, jsonStr);
  } catch (error) {
    const approxBytes = jsonStr.length * 2;
    if (isQuotaExceededError(error)) {
      evictRedundantClientCaches(key);
      try {
        window.localStorage.setItem(key, jsonStr);
        reportStorageWarning({
          key,
          approxBytes,
          message: "Kuota localStorage sempat penuh; cache duplikat dibersihkan otomatis.",
          occurredAt: new Date().toISOString(),
        });
      } catch (retryErr) {
        reportStorageWarning({
          key,
          approxBytes,
          message:
            "Kuota localStorage penuh (QuotaExceededError). Data tetap aktif di memori sesi dan tersinkron ke server.",
          occurredAt: new Date().toISOString(),
        });
        return false;
      }
    } else {
      reportStorageWarning({
        key,
        approxBytes,
        message: error instanceof Error ? error.message : "Gagal menulis ke localStorage.",
        occurredAt: new Date().toISOString(),
      });
      return false;
    }
  }

  // Auto logging only for lightweight direct entity edits (not bulk/store hydrations)
  if (!SKIP_AUTO_AUDIT_KEYS.has(key) && key.startsWith("sim_tpq_")) {
    try {
      const loggedUser = window.localStorage.getItem("sim_tpq_logged_user") || "system";
      const loggedRole = window.localStorage.getItem("sim_tpq_logged_role") || "System";

      let featureName = "";
      switch (key) {
        case "sim_tpq_mubaligh_setempat": featureName = "Mubaligh Setempat"; break;
        case "sim_tpq_mubaligh_tugasan": featureName = "Mubaligh Tugasan"; break;
        case "sim_tpq_pengurus": featureName = "Pengurus"; break;
        case "sim_tpq_presensi": featureName = "Presensi Santri"; break;
        case "sim_tpq_raport": featureName = "Raport Santri"; break;
        case "sim_tpq_kurikulum": featureName = "Kurikulum"; break;
        case "sim_tpq_sarpras": featureName = "Sarana Prasarana"; break;
        case "sim_tpq_gallery": featureName = "Galeri Kegiatan"; break;
        case "sim_tpq_announcements": featureName = "Pengumuman"; break;
        case "sim_tpq_wa_templates": featureName = "WhatsApp Template"; break;
        case "sim_tpq_documents": featureName = "Dokumen"; break;
        case "sim_tpq_kegiatan": featureName = "Kegiatan"; break;
        default: featureName = key.replace("sim_tpq_", "");
      }

      const auditKey = "sim_tpq_audit_logs";
      const existingLogsStr = window.localStorage.getItem(auditKey);
      let logs: unknown[] = [];
      if (existingLogsStr) {
        try {
          const parsedLogs = JSON.parse(existingLogsStr);
          if (Array.isArray(parsedLogs)) logs = parsedLogs;
        } catch {
          logs = [];
        }
      }

      const now = new Date();
      const dateStr =
        now.getFullYear() +
        "-" +
        String(now.getMonth() + 1).padStart(2, "0") +
        "-" +
        String(now.getDate()).padStart(2, "0");
      const timeStr =
        String(now.getHours()).padStart(2, "0") +
        ":" +
        String(now.getMinutes()).padStart(2, "0") +
        ":" +
        String(now.getSeconds()).padStart(2, "0");

      const newLog = {
        id: `log-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
        username: loggedUser,
        role: loggedRole,
        aktivitas: `Mengubah data pada fitur ${featureName}`,
        ipAddress: "192.168.1.101",
        perangkat: typeof navigator !== "undefined" ? navigator.userAgent.substring(0, 50) || "Browser" : "Node",
        tanggal: dateStr,
        jam: timeStr,
      };

      logs.unshift(newLog);
      if (logs.length > 100) logs = logs.slice(0, 100);
      window.localStorage.setItem(auditKey, JSON.stringify(logs));
    } catch {
      // Non-critical audit log write should never fail main saveData
    }
  }

  return true;
};
