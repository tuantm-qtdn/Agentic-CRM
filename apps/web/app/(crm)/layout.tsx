import type { ReactNode } from 'react';
import { Shell } from '@/components/shell';

export default function CrmLayout({ children }: { children: ReactNode }) {
  return <Shell>{children}</Shell>;
}
