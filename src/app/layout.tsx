
import type {Metadata} from 'next';
import { Inter } from 'next/font/google';
import './globals.css';
import { FirebaseClientProvider } from '@/firebase/client-provider';

const inter = Inter({
  subsets: ['latin'],
  weight: ['400', '500', '600', '700', '800'],
  display: 'swap',
  variable: '--font-inter',
});

export const metadata: Metadata = {
  title: 'ChitFund Pro | Admin Management',
  description: 'Professional Chit Fund Management Application',
  appleWebApp: {
    capable: true,
    statusBarStyle: 'default',
    title: 'ChitFund Pro',
  },
  icons: {
    icon: [
      { url: '/favicon-16x16.png?v=3', sizes: '16x16', type: 'image/png' },
      { url: '/favicon-32x32.png?v=3', sizes: '32x32', type: 'image/png' },
      { url: '/favicon-48x48.png?v=3', sizes: '48x48', type: 'image/png' },
      { url: '/favicon-64x64.png?v=3', sizes: '64x64', type: 'image/png' },
      { url: '/favicon.ico?v=3', sizes: 'any' }
    ],
    shortcut: '/favicon-32x32.png?v=3',
    apple: [
      { url: '/apple-touch-icon.png?v=3', sizes: '180x180', type: 'image/png' }
    ],
  },
  manifest: '/manifest.json?v=3',
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" className={inter.variable}>
      <body className="font-body antialiased selection:bg-accent/30 selection:text-accent-foreground">
        <FirebaseClientProvider>
          {children}
        </FirebaseClientProvider>
      </body>
    </html>
  );
}
