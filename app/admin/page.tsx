import { notFound } from 'next/navigation';
import { requireCurrentUser } from '@/app/own-auth';
import { readAdminOverview } from '@/lib/admin-data';
import AdminClient from './admin-client';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Администрирование — RenFlix', robots: { index: false, follow: false } };

export default async function AdminPage() {
  const user = await requireCurrentUser('/admin');
  if (!user.isAdmin) notFound();
  return <AdminClient initial={await readAdminOverview(0, 0, '')} />;
}
