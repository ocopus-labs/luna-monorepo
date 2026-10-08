import { tv, type VariantProps } from 'tailwind-variants';

/**
 * Button styles (PRD 00 §13.1). Every size keeps a ≥ 44 px hit area
 * (`FND-FR-89`): `sm` and `icon-sm` are drawn smaller but extend their target
 * with an invisible `after:` box; `touch` is the 48 px POS/KDS size.
 */
export const buttonVariants = tv({
  base: [
    'relative inline-flex shrink-0 cursor-pointer items-center justify-center gap-2 rounded-lg',
    'text-sm font-medium whitespace-nowrap transition-colors select-none',
    'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring',
    'disabled:pointer-events-none disabled:opacity-50',
    'aria-disabled:pointer-events-none aria-disabled:opacity-50',
    "[&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
  ],
  variants: {
    variant: {
      primary: 'bg-primary text-primary-foreground shadow-xs hover:bg-primary/90',
      secondary: 'bg-secondary text-secondary-foreground hover:bg-secondary/80',
      outline: 'border border-input bg-card text-foreground shadow-xs hover:bg-muted',
      ghost: 'text-foreground hover:bg-muted',
      destructive: 'bg-destructive text-destructive-foreground shadow-xs hover:bg-destructive/90',
      /** A quiet destructive action in a row (Revoke, Delete keys). */
      'destructive-ghost': 'text-destructive hover:bg-destructive/10',
      link: 'text-primary underline-offset-4 hover:underline',
    },
    size: {
      sm: 'h-9 px-3 after:absolute after:-inset-1',
      md: 'h-11 px-4',
      lg: 'h-12 px-6 text-base',
      touch: 'h-12 min-w-12 px-5 text-base',
      icon: 'size-11',
      'icon-sm': 'size-9 after:absolute after:-inset-1',
    },
    block: { true: 'w-full' },
  },
  defaultVariants: { variant: 'primary', size: 'md' },
});

export type ButtonVariant = NonNullable<VariantProps<typeof buttonVariants>['variant']>;
export type ButtonSize = NonNullable<VariantProps<typeof buttonVariants>['size']>;
