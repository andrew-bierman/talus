import { Slot } from "@radix-ui/react-slot";
import { forwardRef, type ButtonHTMLAttributes } from "react";
import { cn } from "@/lib/utils";

export type ButtonVariant = "default" | "primary" | "destructive" | "outline" | "secondary" | "ghost" | "subtle" | "link";
export type ButtonSize = "default" | "sm" | "lg" | "icon";

const VARIANT_CLASSES: Record<ButtonVariant, string> = {
  default: "btn btn-primary",
  primary: "btn btn-primary",
  secondary: "btn",
  outline: "btn ring-1 ring-line",
  destructive: "btn bg-danger text-white font-semibold hover:bg-danger hover:brightness-105",
  ghost: "btn btn-ghost",
  subtle: "btn btn-subtle",
  link: "inline-flex items-center gap-1 text-accent underline-offset-4 hover:underline",
};

const SIZE_CLASSES: Record<ButtonSize, string> = {
  default: "",
  sm: "btn-sm",
  lg: "min-h-10 px-5 text-[13.5px]",
  icon: "btn-icon",
};

export function buttonVariants({
  variant = "default",
  size = "default",
  className,
}: {
  variant?: ButtonVariant;
  size?: ButtonSize;
  className?: string;
} = {}): string {
  return cn(VARIANT_CLASSES[variant], SIZE_CLASSES[size], className);
}

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  asChild?: boolean;
}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { className, variant = "default", size = "default", asChild = false, type = "button", ...props },
  ref,
) {
  const Comp = asChild ? Slot : "button";
  return (
    <Comp
      ref={ref}
      data-slot="button"
      data-variant={variant}
      data-size={size}
      {...(asChild ? {} : { type })}
      className={buttonVariants({ variant, size, className })}
      {...props}
    />
  );
});
