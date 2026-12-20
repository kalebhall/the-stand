import { createMembershipOrdinance } from '../../../membership-ordinances/create-action';

export async function POST(request: Request, context: { params: Promise<{ wardId: string; meetingId: string }> }) {
  const { wardId, meetingId } = await context.params;
  return createMembershipOrdinance(request, wardId, meetingId);
}