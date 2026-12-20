import { createMembershipOrdinance } from './create-action';

export async function POST(request: Request, context: { params: Promise<{ wardId: string }> }) {
  const { wardId } = await context.params;
  return createMembershipOrdinance(request, wardId);
}