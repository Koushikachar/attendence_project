import './globals.css';
import Pwa from '../components/Pwa.jsx';
import { IBM_Plex_Sans, IBM_Plex_Mono } from 'next/font/google';
const sans = IBM_Plex_Sans({ subsets: ['latin'], weight: ['400', '500', '600', '700'], variable: '--sans', display: 'swap' });
const mono = IBM_Plex_Mono({ subsets: ['latin'], weight: ['400', '500', '600'], variable: '--mono', display: 'swap' });
export const metadata = { title: 'Roll Call — Attendance & Goals', appleWebApp: { capable: true, title: 'Roll Call' }, icons: { icon: '/icon-192.png', apple: '/icon-192.png' } };
export const viewport = { themeColor: '#ffffff', viewportFit: 'cover' };
export default function RootLayout({ children }) {
  return <html lang="en" className={`${sans.variable} ${mono.variable}`}><body>{children}<Pwa /></body></html>;
}
