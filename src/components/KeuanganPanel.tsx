import React, { useCallback, useEffect, useMemo, useState } from "react";
import { getPendanaanStore } from "@/lib/pendanaan/pendanaanService";
import { fetchPendanaanSnapshot, getBrowserPendanaanActor } from "@/lib/pendanaan/pendanaanClient";
import type { PendanaanIntegratedStore } from "@/lib/pendanaan/types";
import { KasPpgIntegratedView } from "@/components/Pendanaan/KasPpgIntegratedView";

interface KeuanganPanelProps {
  userRole: string;
}

/**
 * Kas PPG Module (connected to unified Siar-Siar + Penyetoran + Kas PPG backend).
 * Replaces stale mock-only transactions so verified Siar-Siar deposits flow automatically
 * into official Kas PPG without re-entry.
 */
export function KeuanganPanel({ userRole }: KeuanganPanelProps) {
  const actor = useMemo(() => getBrowserPendanaanActor(userRole), [userRole]);
  const [store, setStore] = useState<PendanaanIntegratedStore>(() => getPendanaanStore());

  const reloadStore = useCallback(async () => {
    const res = await fetchPendanaanSnapshot({ force: true });
    if (res.result) setStore(res.result);
    else setStore(getPendanaanStore());
  }, []);

  useEffect(() => {
    reloadStore();
  }, [reloadStore, userRole]);

  return (
    <div className="space-y-4 text-left">
      <div>
        <h2 className="font-display text-2xl font-bold text-slate-800">
          Kas PPG Terintegrasi
        </h2>
        <p className="text-slate-500 text-sm">
          Buku besar resmi pemasukan Siar-Siar terverifikasi, pemasukan lainnya, dan pengeluaran kelompok.
        </p>
      </div>
      <KasPpgIntegratedView
        store={store}
        actor={actor}
        selectedKelompokId={actor.kelompokId || "ALL"}
        selectedDesaId={actor.desaId || "ALL"}
        onStoreChanged={() => setStore(getPendanaanStore())}
      />
    </div>
  );
}
