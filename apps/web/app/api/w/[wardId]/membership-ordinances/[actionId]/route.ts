import { deleteMembershipOrdinance, updateMembershipOrdinance } from '../mutate-action';

type Context = { params: Promise<{ wardId: string; actionId: string }> };

export async function PATCH(request: Request, { params }: Context) {
  const { wardId, actionId } = await params;
  return updateMembershipOrdinance(request, wardId, actionId);
}

export async function DELETE(_request: Request, { params }: Context) {
  const { wardId, actionId } = await params;
  return deleteMembershipOrdinance(wardId, actionId);
}