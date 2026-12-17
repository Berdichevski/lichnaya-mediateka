import type { Metadata } from 'next';
import './globals.css';
import QueueDock from '@/app/components/queue-dock';
import ActivityHeartbeat from '@/app/components/activity-heartbeat';

export const metadata: Metadata = {
  title: 'RenFlix — кино всегда рядом',
  description: 'Личная онлайн-кинотека с сериалами, фильмами, субтитрами и продолжением просмотра.',
  icons: {
    icon: '/favicon.svg',
    shortcut: '/favicon.svg',
    apple: '/favicon.svg',
  },
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="ru" className="">
      <body>{children}<QueueDock /><ActivityHeartbeat /></body>
    </html>
  );
}
