import { Suspense } from 'react';
import { connection } from 'next/server';
import { redirect } from 'next/navigation';
import { getAuthenticatedHost } from '@/lib/auth/host';
import HostDashboardClient from '@/components/host/HostDashboardClient';

async function HostGate() {
  // Explicitly opt out of prerendering before Supabase calls Date.now()
  await connection();

  const host = await getAuthenticatedHost();
  if (!host) {
    redirect('/login');
  }

  return <HostDashboardClient hostEmail={host.email ?? 'Host'} />;
}

export default function HostDashboardPage() {
  return (
    <Suspense
      fallback={
        <div className="flex min-h-screen items-center justify-center text-slate-300">
          Loading Host Control Desk...
        </div>
      }
    >
      <HostGate />
    </Suspense>
  );
}