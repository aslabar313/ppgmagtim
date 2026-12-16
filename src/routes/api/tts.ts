// ============================================================================
// SERVER API ROUTE: /api/tts
// Neural Text-to-Speech via Gemini 3.8 Flash-Lite TTS (Backend-Only Key)
// Protects GEMINI_API_KEY in server env / Supabase app_settings, sends strictly
// notification text (NEVER biometric vectors/images), and caches WAV audio.
// ============================================================================

import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { resolveAuthenticatedRequestUser } from "@/lib/serverAuth";
import { getServerSupabaseClient } from "@/lib/presensi/serverSupabaseHydrator";

const ttsRequestSchema = z.object({
  text: z.string().trim().min(2).max(240),
  persona: z.enum(["cheerful_child", "gentle_announcement"]).default("cheerful_child"),
});

interface CachedTtsAudio {
  wavBase64: string;
  mimeType: string;
  cachedAtMs: number;
}

const serverAudioCache = new Map<string, CachedTtsAudio>();
const MAX_SERVER_AUDIO_CACHE = 80;
const CACHE_TTL_MS = 1000 * 60 * 60 * 6; // 6 hours

function jsonResp(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

async function resolveGeminiApiKey(): Promise<string> {
  const envKey = (process.env.GEMINI_API_KEY || "").trim();
  if (envKey) return envKey;
  const db = getServerSupabaseClient();
  if (!db) return "";
  try {
    const { data } = await db
      .from("app_settings")
      .select("gemini_api_key")
      .eq("id", 1)
      .maybeSingle();
    return String(data?.gemini_api_key || "").trim();
  } catch {
    return "";
  }
}

export const Route = createFileRoute("/api/tts")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const user = resolveAuthenticatedRequestUser(request);
        if (!user) {
          return jsonResp({ success: false, error: "Unauthorized" }, 401);
        }

        const raw = await request.json().catch(() => null);
        const parsed = ttsRequestSchema.safeParse(raw);
        if (!parsed.success) {
          return jsonResp({ success: false, error: "Teks notifikasi TTS tidak valid." }, 400);
        }

        const { text, persona } = parsed.data;
        const cacheKey = `${persona}::${text}`;
        const existing = serverAudioCache.get(cacheKey);
        if (existing && Date.now() - existing.cachedAtMs < CACHE_TTL_MS) {
          return jsonResp({
            success: true,
            cached: true,
            mimeType: existing.mimeType,
            audioBase64: existing.wavBase64,
          });
        }

        const apiKey = await resolveGeminiApiKey();
        if (!apiKey) {
          return jsonResp(
            {
              success: false,
              ttsAvailable: false,
              error: "GEMINI_API_KEY belum dikonfigurasi; gunakan fallback suara perangkat.",
            },
            503,
          );
        }

        const stylePrompt =
          persona === "cheerful_child"
            ? "Warm, cheerful, gentle young Indonesian child voice, smiling polite tone, clear Indonesian pronunciation, moderate friendly pace, never shouting or robotic"
            : "Warm, clear, friendly Indonesian announcement voice, gentle and polite";

        try {
          const controller = new AbortController();
          const timer = setTimeout(() => controller.abort(), 5000);
          const apiRes = await fetch("https://generativelanguage.googleapis.com/v1beta/interactions", {
            method: "POST",
            signal: controller.signal,
            headers: {
              "Content-Type": "application/json",
              "x-goog-api-key": apiKey,
            },
            body: JSON.stringify({
              model: "gemini-3.8-flash-lite-tts",
              input: [
                {
                  type: "user_input",
                  content: [
                    {
                      type: "text",
                      text,
                      annotations: [
                        {
                          type: "speech_metadata",
                          style: stylePrompt,
                        },
                      ],
                    },
                  ],
                },
              ],
              response_format: { type: "audio" },
              generation_config: {
                speech_config: [{ voice: "Leda" }],
              },
            }),
          });
          clearTimeout(timer);

          if (!apiRes.ok) {
            return jsonResp(
              {
                success: false,
                ttsAvailable: true,
                error: `Gemini TTS HTTP ${apiRes.status}`,
              },
              502,
            );
          }

          const json = (await apiRes.json().catch(() => null)) as {
            steps?: Array<{
              type?: string;
              content?: Array<{ type?: string; data?: string; mime_type?: string }>;
            }>;
            output_audio?: { data?: string; mime_type?: string };
          } | null;

          let audioData = json?.output_audio?.data || "";
          let mimeType = json?.output_audio?.mime_type || "audio/wav";
          if (!audioData && Array.isArray(json?.steps)) {
            for (let i = json.steps.length - 1; i >= 0; i--) {
              const step = json.steps[i];
              if (step?.type !== "model_output" || !Array.isArray(step.content)) continue;
              const audioBlock = step.content.find((c) => c?.type === "audio" && c.data);
              if (audioBlock?.data) {
                audioData = audioBlock.data;
                mimeType = audioBlock.mime_type || "audio/wav";
                break;
              }
            }
          }

          if (!audioData) {
            return jsonResp({ success: false, error: "Audio TTS tidak terbentuk." }, 502);
          }

          if (serverAudioCache.size >= MAX_SERVER_AUDIO_CACHE) {
            const oldestKey = serverAudioCache.keys().next().value;
            if (oldestKey) serverAudioCache.delete(oldestKey);
          }
          serverAudioCache.set(cacheKey, {
            wavBase64: audioData,
            mimeType,
            cachedAtMs: Date.now(),
          });

          return jsonResp({
            success: true,
            cached: false,
            mimeType,
            audioBase64: audioData,
          });
        } catch (err) {
          return jsonResp(
            {
              success: false,
              error: err instanceof Error ? err.message : "Gagal memproses Gemini TTS.",
            },
            502,
          );
        }
      },
    },
  },
});
