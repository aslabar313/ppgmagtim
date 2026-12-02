import React, { useMemo, useState } from "react";
import { Bell, CheckCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { getBrowserJamaahActor } from "@/lib/jamaah/actorClient";
import { formatJakartaDate, formatJakartaTime } from "@/lib/jamaah/ageAndPeriod";
import { getScopedNotifications, markNotificationRead } from "@/lib/jamaah/jamaahService";

interface NotificationCenterBellProps {
  userRole: string;
  refreshTick?: number;
}

export function NotificationCenterBell({ userRole, refreshTick = 0 }: NotificationCenterBellProps) {
  const actor = useMemo(() => getBrowserJamaahActor(userRole), [userRole]);
  const [open, setOpen] = useState(false);
  const [localTick, setLocalTick] = useState(0);

  const notifications = useMemo(() => {
    try {
      const list = getScopedNotifications(actor);
      return Array.isArray(list) ? list : [];
    } catch {
      return [];
    }
  }, [actor, refreshTick, localTick, open]);
  const unreadCount = notifications.filter((n) => Boolean(n && !n.isRead)).length;

  const handleMarkAllRead = () => {
    markNotificationRead(actor);
    setLocalTick((t) => t + 1);
  };

  const severityBadge = (sev: string) => {
    if (sev === "error") return "bg-rose-50 text-rose-700 border-rose-200";
    if (sev === "warning") return "bg-amber-50 text-amber-800 border-amber-200";
    if (sev === "success") return "bg-emerald-50 text-emerald-700 border-emerald-200";
    return "bg-blue-50 text-blue-700 border-blue-200";
  };

  return (
    <>
      <Button
        type="button"
        variant="outline"
        size="icon"
        onClick={() => setOpen(true)}
        aria-label="Pusat Notifikasi"
        className="relative h-9 w-9 rounded-xl border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100 shrink-0"
      >
        <Bell className="h-4 w-4" />
        {unreadCount > 0 && (
          <span className="absolute -top-1 -right-1 h-4 min-w-4 px-1 rounded-full bg-rose-600 text-white text-[10px] font-bold flex items-center justify-center">
            {unreadCount > 9 ? "9+" : unreadCount}
          </span>
        )}
      </Button>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="sm:max-w-lg rounded-2xl max-h-[85dvh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="flex items-center justify-between pr-6">
              <span>Pusat Notifikasi Aplikasi</span>
              {unreadCount > 0 && (
                <Button type="button" size="sm" variant="outline" onClick={handleMarkAllRead} className="text-xs gap-1 rounded-xl">
                  <CheckCheck className="h-3.5 w-3.5" /> Tandai Dibaca
                </Button>
              )}
            </DialogTitle>
            <DialogDescription className="text-xs">
              Notifikasi pembuatan laporan, penyimpanan arsip, kegagalan ekspor/upload, kapasitas penyimpanan, dan kualitas data.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-2.5 text-xs">
            {notifications.length === 0 ? (
              <div className="py-10 text-center text-slate-400">
                Belum ada notifikasi aktivitas laporan atau arsip.
              </div>
            ) : (
              notifications.map((n) => (
                <div
                  key={n.id}
                  onClick={() => {
                    if (!n.isRead) {
                      markNotificationRead(actor, n.id);
                      setLocalTick((t) => t + 1);
                    }
                  }}
                  className={`p-3 rounded-xl border cursor-pointer transition-colors space-y-1 ${
                    n.isRead ? "bg-white border-slate-200" : "bg-emerald-50/40 border-emerald-200"
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <Badge className={`text-[10px] ${severityBadge(n.severity)}`}>{n.category}</Badge>
                    <span className="text-[10px] text-slate-400">
                      {formatJakartaDate(n.createdAt)} • {formatJakartaTime(n.createdAt)}
                    </span>
                  </div>
                  <div className="font-bold text-slate-900">{n.title}</div>
                  <div className="text-slate-600">{n.message}</div>
                </div>
              ))
            )}
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
