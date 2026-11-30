import React from "react";
import {
  BookOpen,
  CalendarCheck,
  ChevronRight,
  ClipboardCheck,
  Database,
  Wallet,
} from "lucide-react";
import { type QuickAccessIconKey, type ResolvedQuickAccessItem } from "@/lib/quickAccess";

interface QuickAccessMenuProps {
  items: ResolvedQuickAccessItem[];
  onSelect: (targetTab: string) => void;
}

const ICON_MAP: Record<
  QuickAccessIconKey,
  React.ComponentType<{ className?: string; "aria-hidden"?: boolean }>
> = {
  database: Database,
  monev: ClipboardCheck,
  presensi: CalendarCheck,
  pendanaan: Wallet,
  kurikulum: BookOpen,
};

export function QuickAccessMenu({ items, onSelect }: QuickAccessMenuProps) {
  if (items.length === 0) {
    return null;
  }

  const desktopGridClass =
    items.length === 5
      ? "lg:grid-cols-5"
      : items.length === 4
        ? "lg:grid-cols-4"
        : items.length === 3
          ? "lg:grid-cols-3"
          : "lg:grid-cols-2";

  return (
    <section aria-labelledby="kendali-cepat-heading" className="space-y-3">
      <div className="flex flex-wrap items-baseline justify-between gap-2 px-0.5">
        <h2
          id="kendali-cepat-heading"
          className="text-xs font-semibold text-slate-600 uppercase tracking-wider"
        >
          Kendali Cepat
        </h2>
        <span className="text-xs text-slate-500 font-medium">Akses pintas fitur utama</span>
      </div>

      <nav aria-label="Menu Kendali Cepat">
        <ul
          className={`grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 ${desktopGridClass} gap-3 sm:gap-4`}
        >
          {items.map((item) => {
            const Icon = ICON_MAP[item.icon];
            return (
              <li key={item.id} className="min-w-0 flex">
                <button
                  type="button"
                  onClick={() => onSelect(item.resolvedTargetTab)}
                  data-quick-access-id={item.id}
                  data-target-tab={item.resolvedTargetTab}
                  className="group w-full min-w-0 min-h-[56px] sm:min-h-[120px] grid grid-cols-[auto_minmax(0,1fr)_auto] sm:grid-cols-[minmax(0,1fr)_auto] sm:grid-rows-[auto_1fr] items-center sm:items-start gap-x-3.5 gap-y-3 p-4 bg-white hover:bg-emerald-50/40 border border-slate-200/80 hover:border-emerald-300 rounded-2xl shadow-sm hover:shadow-md hover:-translate-y-0.5 active:scale-[0.99] transition-all cursor-pointer text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600 focus-visible:ring-offset-2"
                >
                  <span className="col-start-1 row-start-1 h-10 w-10 rounded-xl bg-emerald-50 text-emerald-700 border border-emerald-100 flex items-center justify-center shrink-0 group-hover:bg-emerald-600 group-hover:text-white group-hover:border-emerald-600 transition-colors">
                    <Icon className="h-5 w-5" aria-hidden={true} />
                  </span>

                  <span className="col-start-2 row-start-1 sm:col-span-2 sm:col-start-1 sm:row-start-2 sm:self-end min-w-0">
                    <span className="font-display font-semibold text-sm text-slate-900 block leading-snug break-words group-hover:text-emerald-800 transition-colors">
                      {item.label}
                    </span>
                    <span className="text-xs text-slate-500 block mt-0.5 sm:mt-1 leading-snug break-words">
                      {item.description}
                    </span>
                  </span>

                  <ChevronRight
                    className="col-start-3 row-start-1 sm:col-start-2 sm:row-start-1 sm:mt-1 h-4 w-4 text-slate-400 group-hover:text-emerald-600 group-hover:translate-x-0.5 transition-all shrink-0"
                    aria-hidden={true}
                  />
                </button>
              </li>
            );
          })}
        </ul>
      </nav>
    </section>
  );
}
