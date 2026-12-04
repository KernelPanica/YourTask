import { Button as SdkButton, type ButtonProps } from "@yourworkspace/ui";

export function Button({ children, className = "", variant = "primary", ...props }: ButtonProps) {
  return (
    <SdkButton {...props} variant={variant} className={`ui-button ui-button--${variant} ${className}`.trim()}>
      <span>{children}</span>
    </SdkButton>
  );
}
