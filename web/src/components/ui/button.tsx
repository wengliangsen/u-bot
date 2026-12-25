import * as React from "react";
import { Slot } from "@radix-ui/react-slot";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "@/lib/utils";

export const buttonVariants = cva(
  "inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-md font-medium transition-colors cursor-pointer select-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand-ring)] focus-visible:ring-offset-1 focus-visible:ring-offset-ds-surface disabled:pointer-events-none disabled:opacity-50 aria-disabled:pointer-events-none aria-disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:size-4 [&_svg]:shrink-0",
  {
    variants: {
      variant: {
        primary:
          "border border-transparent bg-brand-cta text-brand-cta-fg hover:bg-brand-cta-hover",
        secondary:
          "border border-ds-hairline-strong bg-ds-surface text-ds-ink hover:bg-ds-surface-subtle",
        ghost:
          "border border-transparent bg-transparent text-ds-ink-secondary hover:bg-ds-surface-muted hover:text-ds-ink",
        danger:
          "border border-transparent bg-danger text-white hover:bg-danger-hover focus-visible:ring-danger/35",
        "danger-outline":
          "border border-danger-border bg-ds-surface text-danger hover:bg-danger-soft focus-visible:ring-danger/35",
      },
      size: {
        sm: "h-8 px-2.5 text-xs",
        md: "h-9 px-3.5 text-sm",
        icon: "h-8 w-8 p-0",
      },
    },
    defaultVariants: {
      variant: "primary",
      size: "md",
    },
  },
);

export interface ButtonProps
  extends React.ButtonHTMLAttributes<HTMLButtonElement>,
    VariantProps<typeof buttonVariants> {
  asChild?: boolean;
}

export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  (
    {
      className,
      variant,
      size,
      asChild = false,
      type,
      disabled,
      onClick,
      tabIndex,
      "aria-disabled": ariaDisabled,
      ...props
    },
    ref,
  ) => {
    const classes = cn(buttonVariants({ variant, size }), className);

    if (asChild) {
      return (
        <Slot
          ref={ref}
          className={classes}
          {...(type !== undefined ? { type } : undefined)}
          {...props}
          aria-disabled={disabled ? true : ariaDisabled}
          tabIndex={disabled ? -1 : tabIndex}
          onClick={
            disabled
              ? (event) => {
                  event.preventDefault();
                  event.stopPropagation();
                }
              : onClick
          }
        />
      );
    }

    return (
      <button
        ref={ref}
        type={type ?? "button"}
        disabled={disabled}
        aria-disabled={ariaDisabled}
        tabIndex={tabIndex}
        onClick={onClick}
        className={classes}
        {...props}
      />
    );
  },
);

Button.displayName = "Button";
