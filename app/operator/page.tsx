import { notFound } from 'next/navigation';
import { operatorEnabled } from '@/lib/server/operator';
import { OperatorAccess } from '@/components/operator/operator-access';
import '@/components/operator/operator-workspace.css';
export const dynamic = 'force-dynamic';
export default function OperatorPage() {
  if (!operatorEnabled()) notFound();
  return <OperatorAccess />;
}
