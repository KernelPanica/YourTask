import type { SVGProps } from "react";
import { studioIconPath } from "@yourworkspace/shell-ui";

type StudioIconProps = Omit<SVGProps<SVGSVGElement>, "name"> & {
  name: string;
  size?: number;
  filled?: boolean;
};

/** The shared Fluent artwork is decorative. Label the parent control in its own language. */
export function StudioIcon({ name, size = 20, filled = false, className = "", ...props }: StudioIconProps) {
  const d = studioIconPath(name, filled);
  if (!d) return null;
  return (
    <svg
      className={`yw-icon ${className}`.trim()}
      width={size}
      height={size}
      viewBox="0 0 20 20"
      fill="currentColor"
      aria-hidden="true"
      focusable="false"
      {...props}
    >
      <path d={d} />
    </svg>
  );
}
