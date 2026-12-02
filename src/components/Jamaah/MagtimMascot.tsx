import React from "react";

interface MagtimMascotProps {
  variant?: "success" | "partial";
  className?: string;
}

/**
 * Lightweight inline SVG mascot ("Si Magtim") aligned with PPG Magetan Timur's
 * emerald-gold identity. Uses GPU-composited transform/opacity CSS keyframes
 * and respects prefers-reduced-motion automatically.
 */
export function MagtimMascot({ variant = "success", className = "" }: MagtimMascotProps) {
  const isPartial = variant === "partial";
  const accentRing = isPartial ? "from-amber-100 to-emerald-50" : "from-emerald-100 to-teal-50";

  return (
    <div
      aria-hidden="true"
      className={`relative inline-flex items-center justify-center w-24 h-24 rounded-full bg-gradient-to-br ${accentRing} border border-emerald-200/80 shadow-sm animate-mascot-enter motion-reduce:animate-none ${className}`}
    >
      {/* Subtle celebratory sparkles */}
      <span className="absolute -top-0.5 right-2 h-2.5 w-2.5 rounded-full bg-amber-400 animate-sparkle motion-reduce:animate-none" />
      <span
        className="absolute top-3 -left-1 h-2 w-2 rounded-full bg-emerald-400 animate-sparkle motion-reduce:animate-none"
        style={{ animationDelay: "0.4s" }}
      />

      <svg
        viewBox="0 0 120 120"
        className="w-20 h-20 overflow-visible"
        role="img"
        aria-label="Maskot Apresiasi PPG Magtim"
      >
        <g className="animate-mascot-nod motion-reduce:animate-none">
          {/* Shoulders / Koko emerald tunic */}
          <path
            d="M28 106 C28 84, 92 84, 92 106 Z"
            fill="#059669"
            stroke="#047857"
            strokeWidth="2"
          />
          {/* White collar accent */}
          <path d="M48 86 L60 98 L72 86" fill="none" stroke="#ECFDF5" strokeWidth="3.5" strokeLinecap="round" strokeLinejoin="round" />

          {/* Waving right hand */}
          <g className="animate-mascot-wave motion-reduce:animate-none">
            <path
              d="M84 86 C94 78, 102 68, 100 58"
              fill="none"
              stroke="#047857"
              strokeWidth="8"
              strokeLinecap="round"
            />
            <circle cx="100" cy="56" r="6.5" fill="#FDE68A" stroke="#D97706" strokeWidth="1.5" />
          </g>

          {/* Head */}
          <circle cx="60" cy="56" r="24" fill="#FDE68A" stroke="#D97706" strokeWidth="1.8" />

          {/* Warm cheeks */}
          <ellipse cx="44" cy="61" rx="4" ry="2.4" fill="#FCA5A5" opacity="0.65" />
          <ellipse cx="76" cy="61" rx="4" ry="2.4" fill="#FCA5A5" opacity="0.65" />

          {/* Friendly eyes */}
          <circle cx="51" cy="54" r="2.8" fill="#1E293B" />
          <circle cx="69" cy="54" r="2.8" fill="#1E293B" />
          <circle cx="52" cy="53" r="1" fill="#FFFFFF" />
          <circle cx="70" cy="53" r="1" fill="#FFFFFF" />

          {/* Joyful smile */}
          <path
            d="M52 64 Q60 71 68 64"
            fill="none"
            stroke="#92400E"
            strokeWidth="2.5"
            strokeLinecap="round"
          />

          {/* Emerald Kopiah / Peci with Gold Magtim Emblem */}
          <path
            d="M36 44 C37 26, 83 26, 84 44 Z"
            fill="#065F46"
            stroke="#064E3B"
            strokeWidth="1.8"
          />
          <rect x="35" y="40" width="50" height="6" rx="3" fill="#059669" />
          <circle cx="60" cy="34" r="3.5" fill="#FBBF24" />
        </g>

        {/* Success check badge */}
        <g className="animate-pop-in motion-reduce:animate-none" style={{ animationDelay: "0.28s" }}>
          <circle
            cx="93"
            cy="92"
            r="13"
            fill={isPartial ? "#D97706" : "#10B981"}
            stroke="#FFFFFF"
            strokeWidth="2.5"
          />
          {isPartial ? (
            <path d="M93 86 V93 M93 97 V98" stroke="#FFFFFF" strokeWidth="2.6" strokeLinecap="round" />
          ) : (
            <path
              d="M87 92 L91.5 96.5 L99.5 87.5"
              fill="none"
              stroke="#FFFFFF"
              strokeWidth="2.8"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          )}
        </g>
      </svg>
    </div>
  );
}
