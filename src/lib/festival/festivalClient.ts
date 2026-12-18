// ============================================================================
// MODULE: FESTIVAL GENERUS v2.0 — SERVER SYNC & REALTIME MONITORING CLIENT
// ============================================================================

import { supabase } from "@/integrations/supabase/client";
import type { FestivalStoreState } from "./types";
import { getFestivalStore, mergeRemoteFestivalStore } from "./festivalService";
import { mergeRemoteJamaahStore } from "../jamaah/jamaahService";
import type { JamaahFullStore } from "../jamaah/types";

export type FestivalRealtimeStatus = "CONNECTING" | "CONNECTED" | "RECONNECTING" | "OFFLINE";

let lastSyncAt = 0;

export async function fetchFestivalSnapshotFromServer(options?: {
  force?: boolean;
}): Promise<{ ok: boolean; syncedFromServer: boolean; error?: string }> {
  if (typeof window === "undefined") {
    return { ok: false, syncedFromServer: false };
  }
  const now = Date.now();
  if (!options?.force && now - lastSyncAt < 3000) {
    return { ok: true, syncedFromServer: false };
  }
  try {
    const res = await fetch("/api/festival-sync", {
      method: "GET",
      credentials: "same-origin",
      headers: { Accept: "application/json" },
    });
    if (!res.ok) {
      return { ok: false, syncedFromServer: false, error: `HTTP ${res.status}` };
    }
    const json = (await res.json()) as {
      success?: boolean;
      store?: Partial<FestivalStoreState>;
      jamaahHierarchy?: Partial<JamaahFullStore> | null;
      jamaahDbSynced?: boolean;
      error?: string;
    };
    if (!json.success) {
      return { ok: false, syncedFromServer: false, error: json.error || "Sync failed" };
    }
    if (json.jamaahHierarchy) {
      mergeRemoteJamaahStore(json.jamaahHierarchy, {
        authoritativeJamaah: Boolean(json.jamaahDbSynced),
      });
    }
    if (json.store) {
      mergeRemoteFestivalStore(json.store);
    }
    lastSyncAt = Date.now();
    return { ok: true, syncedFromServer: true };
  } catch (err) {
    return {
      ok: false,
      syncedFromServer: false,
      error: err instanceof Error ? err.message : "Network error",
    };
  }
}

export async function sendFestivalMutationToServer<T = unknown>(params: {
  action: string;
  payload?: Record<string, unknown>;
  fullStoreSnapshot?: FestivalStoreState;
}): Promise<{ ok: boolean; data?: T; serverSynced: boolean; error?: string }> {
  if (typeof window === "undefined") {
    return { ok: false, serverSynced: false, error: "Client only" };
  }
  try {
    const res = await fetch("/api/festival-sync", {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({
        action: params.action,
        payload: params.payload || {},
        storeSnapshot: params.fullStoreSnapshot,
      }),
    });
    const json = (await res.json()) as {
      success?: boolean;
      data?: T;
      store?: Partial<FestivalStoreState>;
      error?: string;
    };
    if (!res.ok || !json.success) {
      return {
        ok: false,
        serverSynced: false,
        error: json.error || `Server error (${res.status})`,
      };
    }
    if (json.store) {
      mergeRemoteFestivalStore(json.store);
    }
    lastSyncAt = Date.now();
    return { ok: true, data: json.data, serverSynced: true };
  } catch (err) {
    return {
      ok: false,
      serverSynced: false,
      error: err instanceof Error ? err.message : "Offline",
    };
  }
}

/**
 * Syncs local changes safely up to Supabase (used for secondary workflows that
 * still execute domain logic locally first while waiting for server confirmation).
 */
export async function syncLocalFestivalStateToServer(): Promise<void> {
  const store = getFestivalStore();
  await sendFestivalMutationToServer({
    action: "SYNC_STORE_STATE",
    fullStoreSnapshot: store,
  });
}

/**
 * Subscribes to Supabase Realtime channel (`festival-updates`) with reconnect catch-up
 * recovery, heartbeat fallback, and visibilitychange catch-up so Live Draw Monitoring
 * & Judge Queue views stay synchronized across devices.
 */
export function subscribeFestivalRealtime(options: {
  onUpdate: (eventPayload?: { action?: string; sessionId?: string; at?: string }) => void;
  onStatusChange?: (status: FestivalRealtimeStatus) => void;
}): () => void {
  if (typeof window === "undefined") return () => {};

  let channel: ReturnType<typeof supabase.channel> | null = null;
  let debounceTimer: ReturnType<typeof setTimeout> | null = null;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  let active = true;

  const triggerResync = (payload?: { action?: string; sessionId?: string; at?: string }) => {
    if (!active) return;
    if (debounceTimer) clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => {
      void fetchFestivalSnapshotFromServer({ force: true }).then((res) => {
        if (active && res.ok) {
          options.onUpdate(payload);
        }
      });
    }, 350);
  };

  const connect = () => {
    if (!active) return;
    options.onStatusChange?.("CONNECTING");
    try {
      channel = supabase
        .channel("festival-updates")
        .on("broadcast", { event: "update" }, ({ payload }) => {
          triggerResync(payload as { action?: string; sessionId?: string; at?: string });
        })
        .on(
          "postgres_changes",
          { event: "*", schema: "public", table: "fg_draw_sessions" },
          () => triggerResync({ action: "DB_DRAW_SESSION_CHANGE" })
        )
        .on(
          "postgres_changes",
          { event: "*", schema: "public", table: "fg_arena_queues" },
          () => triggerResync({ action: "DB_QUEUE_CHANGE" })
        )
        .subscribe((status) => {
          if (!active) return;
          if (status === "SUBSCRIBED") {
            options.onStatusChange?.("CONNECTED");
          } else if (status === "CHANNEL_ERROR" || status === "TIMED_OUT" || status === "CLOSED") {
            options.onStatusChange?.("RECONNECTING");
            if (reconnectTimer) clearTimeout(reconnectTimer);
            reconnectTimer = setTimeout(() => {
              if (!active) return;
              triggerResync({ action: "RECONNECT_RECOVERY" });
              if (channel) {
                supabase.removeChannel(channel).catch(() => undefined);
                channel = null;
              }
              connect();
            }, 3000);
          }
        });
    } catch {
      options.onStatusChange?.("OFFLINE");
    }
  };

  const handleOnline = () => triggerResync({ action: "NETWORK_ONLINE" });
  const handleVisibility = () => {
    if (document.visibilityState === "visible") {
      triggerResync({ action: "TAB_VISIBLE" });
    }
  };

  connect();
  window.addEventListener("online", handleOnline);
  document.addEventListener("visibilitychange", handleVisibility);

  return () => {
    active = false;
    if (debounceTimer) clearTimeout(debounceTimer);
    if (reconnectTimer) clearTimeout(reconnectTimer);
    window.removeEventListener("online", handleOnline);
    document.removeEventListener("visibilitychange", handleVisibility);
    if (channel) {
      supabase.removeChannel(channel).catch(() => undefined);
    }
  };
}
