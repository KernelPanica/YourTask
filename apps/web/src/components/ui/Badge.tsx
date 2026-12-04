import { Badge as SdkBadge, type BadgeProps as SdkBadgeProps } from "@yourworkspace/ui";

interface BadgeProps extends Omit<SdkBadgeProps, "tone"> {
  variant?: SdkBadgeProps["tone"];
}

export function Badge({ className = "", variant = "neutral", ...props }: BadgeProps) {
  return <SdkBadge {...props} tone={variant} className={`ui-badge ui-badge--${variant} ${className}`.trim()} />;
}
