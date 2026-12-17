import type React from 'react';
import type { Metadata, Viewport } from 'next';
import { Caveat_Brush, JetBrains_Mono, Nunito, Playfair_Display } from 'next/font/google';
import { PublicEnvScript } from '@/components/PublicEnvScript';
import { MusicPlayer } from '@/components/organisms/taylor/music-player';
import { TaylorBackdrop } from '@/components/organisms/taylor/backdrop';
import { Toaster } from '@/components/ui/sonner';
import { LanguageProvider } from '@/lib/hooks/useLanguage';
import { MotionProvider } from '@/lib/providers/motion-provider';
import './globals.css';

const nunito = Nunito({
  subsets: ['latin', 'latin-ext'],
  variable: '--font-nunito',
  display: 'swap',
});

const playfair = Playfair_Display({
  subsets: ['latin', 'latin-ext'],
  variable: '--font-playfair',
  display: 'swap',
});

const jetbrainsMono = JetBrains_Mono({
  subsets: ['latin', 'cyrillic'],
  weight: ['400', '700'],
  variable: '--font-jetbrains-mono',
  display: 'swap',
});

const caveatBrush = Caveat_Brush({
  subsets: ['latin', 'latin-ext'],
  weight: '400',
  variable: '--font-caveat-brush',
  display: 'swap',
});

export const metadata: Metadata = {
  title: 'Minepanel',
  description: 'Minecraft Server Management Panel',
  icons: {
    icon: '/favicon.ico',
  },
};

export const viewport: Viewport = {
  themeColor: '#0b0a1e',
};

export default function RootLayout({ children }: { readonly children: React.ReactNode }) {
  return (
    <html lang="en" translate="no" suppressHydrationWarning className={`${nunito.variable} ${playfair.variable} ${caveatBrush.variable} ${jetbrainsMono.variable}`}>
      <head>
        {/* The panel ships its own translations; browser translation rewrites
            React-owned text nodes and breaks hydration. */}
        <meta name="google" content="notranslate" />
        <PublicEnvScript />
      </head>
      <body>
        <TaylorBackdrop />
        <MotionProvider>
          <LanguageProvider>
            {children}
            <MusicPlayer />
            <Toaster />
          </LanguageProvider>
        </MotionProvider>
      </body>
    </html>
  );
}
