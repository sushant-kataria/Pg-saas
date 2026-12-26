import React from 'react';
import { APP_NAME } from '../lib/brand';
import { cn } from '@/lib/utils';

/** KirayePay's symbol and name together. Set the height with className. */
const BrandWordmark: React.FC<{ className?: string; inverted?: boolean }> = ({ className, inverted }) => {
  const size = cn('h-11 w-auto', className);
  if (inverted) return <img src="/logo-white.svg" alt={APP_NAME} className={size} />;
  return (
    <span className="inline-block">
      <img src="/logo.svg" alt={APP_NAME} className={cn(size, 'dark:hidden')} />
      <img src="/logo-dark.svg" alt={APP_NAME} className={cn(size, 'hidden dark:block')} />
    </span>
  );
};

export default BrandWordmark;
