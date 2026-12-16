import { brandPalette } from "@yourworkspace/tokens/palettes";
import { useState } from "react";
import "./brand-motion.css";

export const YOURTASK_MARK = "/sites/yourtask.svg?v=590eec3726";

export function BrandMark({ size = 24 }: { size?: number }) {
  const [stroke, setStroke] = useState(0);

  return (
    <svg
      aria-hidden="true"
      className="appswitch-logo yourtask-mark"
      fill="none"
      height={size}
      onMouseEnter={() => setStroke((previous) => previous + 1)}
      viewBox="0 0 32 32"
      width={size}
    >
      <rect width="32" height="32" rx="7" fill={`var(--yws-brand-tile, ${brandPalette.tile})`} />
      <g
        stroke={`var(--yws-brand-foreground, ${brandPalette.foreground})`}
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <path
          d="M23.5 17.75v2.75a4 4 0 0 1-4 4h-8a4 4 0 0 1-4-4v-9a4 4 0 0 1 4-4h8a4 4 0 0 1 3.35 1.81"
          strokeWidth="1.8"
        />
        <path
          key={stroke}
          className="yourtask-mark__check"
          d="m11.5 15.75 3.5 3.5 10-10"
          pathLength="1"
          strokeWidth="2.25"
        />
      </g>
    </svg>
  );
}
