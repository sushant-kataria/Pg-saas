import React from 'react';
import { cn } from '@/lib/utils';

/** KirayePay's symbol. */
const BrandMark: React.FC<{ className?: string; inverted?: boolean }> = ({ className, inverted }) => (
  <img src={inverted ? '/symbol-white.svg' : '/icon.svg'} alt="" className={cn('block size-12 shrink-0', className)} />
);

export default BrandMark;
