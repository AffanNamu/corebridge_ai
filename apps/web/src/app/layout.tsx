import type { Metadata, Viewport } from 'next';
import { AuthProvider } from '@/lib/auth';
import './globals.css';

export const metadata: Metadata = {
  title: 'ARO AI',
  description: 'One intelligence. Multiple Studios. Chat with ARO and create in the right Studio.',
};

export const viewport: Viewport = { width: 'device-width', initialScale: 1, themeColor: '#090818' };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body className="font-sans antialiased text-text-primary">
        <AuthProvider>{children}</AuthProvider>
      </body>
    </html>
  );
}
