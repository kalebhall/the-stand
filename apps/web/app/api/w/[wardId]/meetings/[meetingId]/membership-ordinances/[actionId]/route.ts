import { deleteMembershipOrdinance, updateMembershipOrdinance } from '../../../../membership-ordinances/mutate-action';

type Context = { params: Promise<{ wardId: string; meetingId: string; actionId: string }> };

export async function PATCH(request: Request, { params }: Context) {
  const { wardId, meetingId, actionId } = await params;
  return updateMembershipOrdinance(request, wardId, actionId, meetingId);
}

export async function DELETE(_request: Request, { params }: Context) {
  const { wardId, meetingId, actionId } = await params;
  return deleteMembershipOrdinance(wardId, actionId, meetingId);
}