// ============================================================================
// BIOMETRIC TEMPLATE CACHE (IndexedDB + In-Memory Float32Array)
// Menyimpan vektor embedding 128-D sebagai Float32Array terstruktur di IndexedDB
// & RAM agar pencocokan 1:N cepat, hemat kuota, dan tidak membebani localStorage.
// ============================================================================

import type { FaceTemplate } from "@/components/FaceAttendance/types";

const IDB_NAME = "ppgmagtim_biometric_cache_v1";
const IDB_VERSION = 1;
const STORE_NAME = "face_templates";

export interface CachedFloat32Template {
  id: string;
  enrollmentId: string;
  generusId: string;
  vector: Float32Array;
  qualityScore: number;
  isActive: boolean;
  createdAt: string;
}

interface IdbStoredFaceTemplate {
  generusId: string;
  id: string;
  enrollmentId: string;
  embeddingBuffer: Float32Array;
  qualityScore: number;
  isActive: boolean;
  createdAt: string;
}

const memoryVectorCache = new Map<string, CachedFloat32Template>();
let idbHydrated = false;
let idbHydratePromise: Promise<number> | null = null;

function hasIndexedDb(): boolean {
  return typeof window !== "undefined" && typeof window.indexedDB !== "undefined";
}

function openBiometricDb(): Promise<IDBDatabase | null> {
  if (!hasIndexedDb()) return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      const req = window.indexedDB.open(IDB_NAME, IDB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME, { keyPath: "generusId" });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

function toFloat32Vector(raw: number[] | Float32Array): Float32Array {
  const f = new Float32Array(raw.length);
  let normSq = 0;
  for (let i = 0; i < raw.length; i++) {
    const val = Number(raw[i]);
    if (!Number.isFinite(val)) return new Float32Array(0);
    f[i] = val;
    normSq += val * val;
  }
  const norm = Math.sqrt(normSq);
  if (!Number.isFinite(norm) || norm < 0.2) return new Float32Array(0);
  if (Math.abs(norm - 1.0) > 0.02) {
    for (let i = 0; i < f.length; i++) f[i] = f[i] / norm;
  }
  return f;
}

export function reconcileFaceTemplateCacheWithActiveIds(activeGenerusIds: Set<string>): void {
  const removedIds: string[] = [];
  for (const [gid] of memoryVectorCache.entries()) {
    if (!activeGenerusIds.has(gid)) {
      memoryVectorCache.delete(gid);
      removedIds.push(gid);
    }
  }
  if (removedIds.length === 0 || !hasIndexedDb()) return;
  void openBiometricDb().then((db) => {
    if (!db) return;
    try {
      const tx = db.transaction(STORE_NAME, "readwrite");
      const store = tx.objectStore(STORE_NAME);
      for (const gid of removedIds) {
        store.delete(gid);
      }
      tx.oncomplete = () => db.close();
      tx.onerror = () => db.close();
    } catch {
      db.close();
    }
  });
}

function entryToFaceTemplate(entry: CachedFloat32Template): FaceTemplate {
  return {
    id: entry.id,
    enrollmentId: entry.enrollmentId,
    generusId: entry.generusId,
    embedding: Array.from(entry.vector),
    qualityScore: entry.qualityScore,
    isActive: entry.isActive,
    createdAt: entry.createdAt,
  };
}

export async function hydrateFaceTemplateCacheFromIdb(force = false): Promise<number> {
  if (!hasIndexedDb()) return memoryVectorCache.size;
  if (idbHydrated && !force) return memoryVectorCache.size;
  if (idbHydratePromise && !force) return idbHydratePromise;

  idbHydratePromise = (async () => {
    const db = await openBiometricDb();
    if (!db) return memoryVectorCache.size;
    try {
      const rows = await new Promise<IdbStoredFaceTemplate[]>((resolve) => {
        const tx = db.transaction(STORE_NAME, "readonly");
        const store = tx.objectStore(STORE_NAME);
        const req = store.getAll();
        req.onsuccess = () => resolve(Array.isArray(req.result) ? req.result : []);
        req.onerror = () => resolve([]);
      });
      for (const r of rows) {
        if (!r || !r.generusId || !r.embeddingBuffer) continue;
        const vec = toFloat32Vector(r.embeddingBuffer);
        if (vec.length !== 128) continue;
        memoryVectorCache.set(r.generusId, {
          id: r.id,
          enrollmentId: r.enrollmentId,
          generusId: r.generusId,
          vector: vec,
          qualityScore: r.qualityScore,
          isActive: r.isActive,
          createdAt: r.createdAt,
        });
      }
      idbHydrated = true;
      return memoryVectorCache.size;
    } finally {
      db.close();
      idbHydratePromise = null;
    }
  })();

  return idbHydratePromise;
}

export function getInMemoryFloat32Templates(
  generusIdFilter?: Set<string>,
): CachedFloat32Template[] {
  const out: CachedFloat32Template[] = [];
  for (const entry of memoryVectorCache.values()) {
    if (!entry.isActive || entry.vector.length !== 128) continue;
    if (generusIdFilter && !generusIdFilter.has(entry.generusId)) continue;
    out.push(entry);
  }
  return out;
}

export function getInMemoryFaceTemplates(): FaceTemplate[] {
  const out: FaceTemplate[] = [];
  for (const entry of memoryVectorCache.values()) {
    out.push(entryToFaceTemplate(entry));
  }
  return out;
}

export function setFaceTemplatesInCache(
  templates: FaceTemplate[],
  options?: { replaceAll?: boolean },
): void {
  if (options?.replaceAll) {
    memoryVectorCache.clear();
  }
  const normalizedEntries: IdbStoredFaceTemplate[] = [];
  for (const t of templates) {
    if (!t || !t.generusId || !Array.isArray(t.embedding) || t.embedding.length !== 128) continue;
    const vec = toFloat32Vector(t.embedding);
    const cached: CachedFloat32Template = {
      id: t.id,
      enrollmentId: t.enrollmentId,
      generusId: t.generusId,
      vector: vec,
      qualityScore: t.qualityScore,
      isActive: t.isActive,
      createdAt: t.createdAt,
    };
    memoryVectorCache.set(t.generusId, cached);
    normalizedEntries.push({
      generusId: cached.generusId,
      id: cached.id,
      enrollmentId: cached.enrollmentId,
      embeddingBuffer: cached.vector,
      qualityScore: cached.qualityScore,
      isActive: cached.isActive,
      createdAt: cached.createdAt,
    });
  }

  if (!hasIndexedDb()) return;
  void openBiometricDb().then((db) => {
    if (!db) return;
    try {
      const tx = db.transaction(STORE_NAME, "readwrite");
      const store = tx.objectStore(STORE_NAME);
      if (options?.replaceAll) {
        store.clear();
      }
      for (const item of normalizedEntries) {
        store.put(item);
      }
      tx.oncomplete = () => db.close();
      tx.onerror = () => db.close();
    } catch {
      db.close();
    }
  });
}

export function removeFaceTemplateFromCache(generusId: string): void {
  memoryVectorCache.delete(generusId);
  if (!hasIndexedDb()) return;
  void openBiometricDb().then((db) => {
    if (!db) return;
    try {
      const tx = db.transaction(STORE_NAME, "readwrite");
      tx.objectStore(STORE_NAME).delete(generusId);
      tx.oncomplete = () => db.close();
      tx.onerror = () => db.close();
    } catch {
      db.close();
    }
  });
}

export async function clearFaceTemplateCache(): Promise<void> {
  memoryVectorCache.clear();
  idbHydrated = false;
  if (!hasIndexedDb()) return;
  const db = await openBiometricDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, "readwrite");
      tx.objectStore(STORE_NAME).clear();
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        db.close();
        resolve();
      };
    } catch {
      db.close();
      resolve();
    }
  });
}
