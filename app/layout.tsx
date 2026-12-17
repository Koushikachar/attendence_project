import './globals.css';
import './desk.css';
import type { Metadata, Viewport } from 'next';
import type { ReactNode } from 'react';
import Pwa from '../components/Pwa';
import { IBM_Plex_Sans, IBM_Plex_Mono } from 'next/font/google';
const sans = IBM_Plex_Sans({ subsets: ['latin'], weight: ['400', '500', '600', '700'], variable: '--sans', display: 'swap' });
const mono = IBM_Plex_Mono({ subsets: ['latin'], weight: ['400', '500', '600'], variable: '--mono', display: 'swap' });
export const metadata: Metadata = { title: 'Employee Management System', appleWebApp: { capable: true, title: 'EMS' }, icons: { icon: '/icon-192.png', apple: '/icon-192.png' } };
export const viewport: Viewport = { themeColor: '#ffffff', viewportFit: 'cover' };
export default function RootLayout({ children }: { children: ReactNode }) {
  return <html lang="en" className={`${sans.variable} ${mono.variable}`}><body>{children}<Pwa /></body></html>;
}
