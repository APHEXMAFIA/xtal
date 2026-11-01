import { operatorRequest } from '@/lib/server/operator';
export const dynamic = 'force-dynamic';
export const maxDuration = 30;
export async function POST(request: Request, context: {params: Promise<{operation:string}>}) {
  return operatorRequest(request,(await context.params).operation);
}
