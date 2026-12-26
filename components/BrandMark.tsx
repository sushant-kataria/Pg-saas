import React from 'react';
import { cn } from '@/lib/utils';

interface BrandMarkProps {
  className?: string;
  inverted?: boolean;
}

/** Placeholder mark until KirayePay has its own logo. */
const BrandMark: React.FC<BrandMarkProps> = ({ className, inverted }) => (
  <svg
    viewBox="0 0 64 64"
    aria-hidden="true"
    className={cn('block size-[3.75rem] shrink-0 pointer-events-none', inverted && 'text-white', className)}
  >
    <path
      d="M22 16v32M44 16 24 33l20 15"
      fill="none"
      stroke="currentColor"
      strokeWidth="7"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>
);

export default BrandMark;
