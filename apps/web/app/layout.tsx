import './globals.css';
import type { ReactNode } from 'react';

export const metadata = { title: 'Agentic CRM', description: 'CRM có AI agent cho doanh nghiệp Việt Nam' };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="vi">
      <body>{children}</body>
    </html>
  );
}
