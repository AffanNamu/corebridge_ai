import type { Metadata, Viewport } from 'next';
import { AuthProvider } from '@/lib/auth';
import { THEME_BOOT_SCRIPT, ThemeProvider } from '@/lib/theme';
import { SpeechProvider } from '@/components/Speech';
import './globals.css';

export const metadata: Metadata = {
  title: 'ARO AI',
  description: 'One intelligence. Multiple Studios. Chat with ARO and create in the right Studio.',
  icons: {
    icon: [
      { url: '/brand/aro-icon-48.png', sizes: '48x48', type: 'image/png' },
      { url: '/brand/aro-icon.png', sizes: '512x512', type: 'image/png' },
    ],
    apple: { url: '/brand/aro-icon-180.png', sizes: '180x180' },
  },
};

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  themeColor: [
    { media: '(prefers-color-scheme: dark)', color: '#050905' },
    { media: '(prefers-color-scheme: light)', color: '#F5F9F5' },
  ],
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" data-theme="dark" suppressHydrationWarning>
      <head>
        {/* Sets the theme before the first paint, so there is no flash of the wrong one. */}
        <script dangerouslySetInnerHTML={{ __html: THEME_BOOT_SCRIPT }} />
      </head>
      <body className="font-sans antialiased text-text-primary">
        <AuthProvider>
          <ThemeProvider><SpeechProvider>{children}</SpeechProvider></ThemeProvider>
        </AuthProvider>
      </body>
    </html>
  );
}
