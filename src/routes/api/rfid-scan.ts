// ============================================================================
// SERVER API ROUTE: /api/rfid-scan
// Secure Hardware Gateway Endpoint for Network / Microcontroller RFID Readers
// No hardcoded secret tokens; validates device token on server before broadcast.
// ============================================================================

import { createFileRoute } from "@tanstack/react-router";
import { createClient } from "@supabase/supabase-js";
import crypto from "node:crypto";
import { z } from "zod";

const rfidScanPayloadSchema = z.object({
  uid: z.string().trim().min(4).max(64),
  deviceId: z
    .string()
    .trim()
    .regex(/^[a-zA-Z0-9_-]{2,80}$/, "deviceId hanya boleh huruf, angka, - atau _")
    .optional(),
  eventId: z.string().trim().min(2).max(100).optional(),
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
          message:
            "PPG Magtim RFID Gateway API online. Kirim POST JSON { uid, deviceId, eventId, token }.",
        });
      },
      POST: async ({ request }) => {
        try {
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

          const { uid, deviceId, eventId, token } = parsed.data;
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

          if (!supabaseUrl || (!serviceRoleKey && !publishableKey)) {
            return jsonResponse(
              { success: false, error: "Konfigurasi Supabase server belum lengkap." },
              500,
            );
          }

          const receivedAt = new Date().toISOString();

          // Optional best-effort server validation/logging when DB tables are available
          let dbCardMatch: { generusId?: string; status?: string } | null = null;
          if (serviceRoleKey) {
            try {
              const adminClient = createClient(supabaseUrl, serviceRoleKey, {
                auth: { persistSession: false, autoRefreshToken: false },
              });
              const { data: cardRow } = await adminClient
                .from("rfid_cards")
                .select("generus_id, status")
                .eq("card_uid", uid)
                .maybeSingle();
              if (cardRow) {
                dbCardMatch = {
                  generusId: cardRow.generus_id,
                  status: cardRow.status,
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
              // Non-blocking: tables may still be pending Agent 1 migration
            }
          }

          const tokenToUse = serviceRoleKey || publishableKey;
          const broadcastUrl = `${supabaseUrl}/realtime/v1/api/broadcast`;
          const payload = {
            uid,
            deviceId: deviceId || "RFID-GW-DEFAULT",
            eventId: eventId || null,
            receivedAt,
            validatedByServer: true,
            dbCardStatus: dbCardMatch?.status || null,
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
            message: `Scan RFID UID '${uid}' tervalidasi dan disiarkan ke terminal aktif.`,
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
