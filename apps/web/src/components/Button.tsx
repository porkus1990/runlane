import type { ButtonHTMLAttributes } from 'react';

const VARIANTS = {
  primary: 'bg-accent text-accent-text hover:opacity-90',
  secondary: 'border border-border bg-surface hover:bg-surface-2',
  ghost: 'hover:bg-surface-2',
};

export function Button({
  variant = 'primary',
  className = '',
  type = 'button',
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: keyof typeof VARIANTS }) {
  return (
    <button
      type={type}
      className={`form-button min-h-11 cursor-pointer rounded-control px-4 font-medium disabled:cursor-default disabled:opacity-60 ${VARIANTS[variant]} ${className}`}
      {...props}
    />
  );
}
