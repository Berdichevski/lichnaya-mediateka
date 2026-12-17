import { getCurrentUser } from '@/app/own-auth';
import AuthClient from '@/app/auth/auth-client';
import { safeReturnPath } from '@/lib/request-security';

export const dynamic = 'force-dynamic';

export default async function AuthPage({ searchParams }: { searchParams?: Promise<{ return_to?: string }> }) {
  const params = await searchParams;
  const returnTo = safeReturnPath(params?.return_to);
  return <AuthClient user={await getCurrentUser()} returnTo={returnTo} />;
}
