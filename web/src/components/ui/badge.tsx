import * as React from "react";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "@/lib/utils";

export const badgeVariants = cva(
  "inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs font-medium leading-4 whitespace-nowrap transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand-ring)] focus-visible:ring-offset-1 focus-visible:ring-offset-ds-surface",
  {
    variants: {
      variant: {
        neutral: "border-ds-hairline bg-ds-surface-muted text-ds-ink-secondary",
        brand: "border-transparent bg-brand-soft text-brand-soft-text",
        safe: "border-safe-border bg-safe-soft text-safe",
        caution: "border-caution-border bg-caution-soft text-caution-text",
        danger:
          "border-danger-border bg-danger-soft text-danger-text focus-visible:ring-danger/35",
        outline: "border-ds-hairline-strong bg-ds-surface text-ds-ink-secondary",
      },
    },
    defaultVariants: {
      variant: "neutral",
    },
  },
);

export interface BadgeProps
  extends React.HTMLAttributes<HTMLSpanElement>,
    VariantProps<typeof badgeVariants> {}

export const Badge = React.forwardRef<HTMLSpanElement, BadgeProps>(
  ({ className, variant, ...props }, ref) => (
    <span ref={ref} className={cn(badgeVariants({ variant }), className)} {...props} />
  ),
);

Badge.displayName = "Badge";
