// ============================================================================
// SERVER API ROUTE: /api/rfid-scan
// Secure Hardware Gateway Endpoint for Network / Microcontroller RFID Readers
// Supports both 13.56 MHz (NFC/MIFARE/NTAG) & 125 kHz (EM4100/TK4100) readers.
// Uses cached service_role client singleton & canonical UID normalization.
// ============================================================================

import { createFileRoute } from "@tanstack/react-router";
import crypto from "node:crypto";
import { z } from "zod";
import { getServerSupabaseClient } from "@/lib/presensi/serverSupabaseHydrator";
import { normalizeRfidUid } from "@/lib/rfid/uidNormalizer";

const rfidScanPayloadSchema = z.object({
  uid: z.string().trim().min(4).max(64),
  deviceId: z
    .string()
    .trim()
    .regex(/^[a-zA-Z0-9_-]{2,80}$/, "deviceId hanya boleh huruf, angka, - atau _")
    .optional(),
  eventId: z.string().trim().min(2).max(100).optional(),
  cardFrequency: z.enum(["13.56MHZ", "125KHZ", "UNKNOWN"]).optional(),
  cardType: z.string().max(60).optional(),
  token: z.string().min(1),
});

function getServerEnv() {
  const supabaseUrl =
    process.env.SUPABASE_URL ||
    process.env.MONEV_SUPABASE_URL ||
    process.env.VITE_SUPABASE_URL ||
    "";
  const publishableKey =
    process.env.SUPABASE_PUBLISHABLE_KEY || process.env.VITE_SUPABASE_PUBLISHABLE_KEY || "";
  const serviceRoleKey =
    process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.MONEV_SUPABASE_SERVICE_ROLE_KEY || "";
  const rfidSecretToken = process.env.RFID_SECRET_TOKEN || "";
  return { supabaseUrl, publishableKey, serviceRoleKey, rfidSecretToken };
}

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

export const Route = createFileRoute("/api/rfid-scan")({
  server: {
    handlers: {
      GET: async () => {
        const { rfidSecretToken } = getServerEnv();
        return jsonResponse({
          status: "active",
          configured: Boolean(rfidSecretToken),
          supportedFrequencies: ["13.56MHZ", "125KHZ"],
          message:
            "PPG Magtim RFID/NFC Gateway API online. Kirim POST JSON { uid, deviceId, eventId, cardFrequency?, token }.",
        });
      },
      POST: async ({ request }) => {
        try {
          const startedAtMs = Date.now();
          const rawBody = await request.json().catch(() => null);
          const parsed = rfidScanPayloadSchema.safeParse(rawBody);
          if (!parsed.success) {
            return jsonResponse(
              {
                success: false,
                error: "Payload RFID tidak valid. Wajib menyertakan uid dan token perangkat.",
              },
              400,
            );
          }

          const { uid, deviceId, eventId, cardFrequency, cardType, token } = parsed.data;
          const { supabaseUrl, publishableKey, serviceRoleKey, rfidSecretToken } = getServerEnv();

          if (!rfidSecretToken) {
            return jsonResponse(
              {
                success: false,
                error: "RFID_SECRET_TOKEN belum dikonfigurasi pada environment variables server.",
              },
              503,
            );
          }

          const tokenBuf = Buffer.from(token, "utf8");
          const expectedBuf = Buffer.from(rfidSecretToken, "utf8");
          if (
            tokenBuf.length !== expectedBuf.length ||
            !crypto.timingSafeEqual(tokenBuf, expectedBuf)
          ) {
            return jsonResponse(
              { success: false, error: "Unauthorized: Token perangkat RFID tidak valid." },
              401,
            );
          }

          const norm = normalizeRfidUid(uid, {
            frequencyHint: cardFrequency,
            readerType: "IOT_GATEWAY",
          });
          if (!norm.ok) {
            return jsonResponse({ success: false, error: norm.error || "Format UID tidak valid." }, 400);
          }

          if (!supabaseUrl || (!serviceRoleKey && !publishableKey)) {
            return jsonResponse(
              { success: false, error: "Konfigurasi Supabase server belum lengkap." },
              500,
            );
          }

          const receivedAt = new Date().toISOString();
          let dbCardMatch: { generusId?: string; status?: string; ownerDeleted?: boolean } | null = null;
          const adminClient = getServerSupabaseClient();
          if (adminClient) {
            try {
              // Lookup memakai uid_normalized bila migrasi 20261222 aktif, fallback ke card_uid
              let cardRow: { generus_id?: string; status?: string } | null = null;
              const normRes = await adminClient
                .from("rfid_cards")
                .select("generus_id, status")
                .eq("uid_normalized", norm.normalized)
                .order("issued_at", { ascending: false })
                .limit(1)
                .maybeSingle();

              if (!normRes.error && normRes.data) {
                cardRow = normRes.data;
              } else {
                const rawRes = await adminClient
                  .from("rfid_cards")
                  .select("generus_id, status")
                  .eq("card_uid", uid.trim())
                  .order("issued_at", { ascending: false })
                  .limit(1)
                  .maybeSingle();
                if (!rawRes.error && rawRes.data) cardRow = rawRes.data;
              }

              if (cardRow?.generus_id) {
                const ownerRes = await adminClient
                  .from("generus")
                  .select("id, is_deleted, is_merged")
                  .eq("id", cardRow.generus_id)
                  .maybeSingle();
                const ownerDeleted = Boolean(ownerRes.data?.is_deleted || ownerRes.data?.is_merged);
                dbCardMatch = {
                  generusId: cardRow.generus_id,
                  status: ownerDeleted ? "OWNER_DELETED" : cardRow.status,
                  ownerDeleted,
                };
              }

              if (deviceId) {
                await adminClient
                  .from("attendance_devices")
                  .update({
                    last_seen_at: receivedAt,
                    connectivity_status: "ONLINE",
                  })
                  .or(`id.eq.${deviceId},device_code.eq.${deviceId}`);
              }
            } catch {
              // Non-blocking fallback
            }
          }

          const tokenToUse = serviceRoleKey || publishableKey;
          const broadcastUrl = `${supabaseUrl}/realtime/v1/api/broadcast`;
          const payload = {
            uid: norm.normalized,
            rawUid: uid.trim(),
            uidNormalized: norm.normalized,
            uidFormat: norm.uidFormat,
            cardFrequency: norm.cardFrequency,
            cardType: cardType || null,
            readerType: "IOT_GATEWAY",
            deviceId: deviceId || "RFID-GW-DEFAULT",
            eventId: eventId || null,
            receivedAt,
            validatedByServer: true,
            dbCardStatus: dbCardMatch?.status || null,
            serverLatencyMs: Date.now() - startedAtMs,
          };

          const broadcastRes = await fetch(broadcastUrl, {
            method: "POST",
            headers: {
              apikey: tokenToUse,
              Authorization: `Bearer ${tokenToUse}`,
              "Content-Type": "application/json",
            },
            body: JSON.stringify({
              messages: [
                { topic: "rfid-scans", event: "scan", payload },
                { topic: "realtime:rfid-scans", event: "scan", payload },
              ],
            }),
          });

          if (!broadcastRes.ok) {
            const errText = await broadcastRes.text();
            throw new Error(
              `Supabase Realtime broadcast gagal (${broadcastRes.status}): ${errText}`,
            );
          }

          return jsonResponse({
            success: true,
            message: `Scan RFID/NFC UID '${norm.normalized}' tervalidasi dan disiarkan ke terminal aktif.`,
            payload,
          });
        } catch (err) {
          return jsonResponse(
            {
              success: false,
              error: err instanceof Error ? err.message : "Internal server error",
            },
            500,
          );
        }
      },
    },
  },
});
