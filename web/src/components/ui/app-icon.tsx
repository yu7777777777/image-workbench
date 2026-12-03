import { HugeiconsIcon, type IconSvgElement } from "@hugeicons/react";
import { cn } from "@/lib/utils";

export function AppIcon({
  icon,
  className,
  strokeWidth = 1.8,
}: {
  icon: IconSvgElement;
  className?: string;
  strokeWidth?: number;
}) {
  return (
    <HugeiconsIcon
      icon={icon}
      strokeWidth={strokeWidth}
      aria-hidden="true"
      className={cn("size-4 shrink-0", className)}
    />
  );
}
