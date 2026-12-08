import { prisma } from '@/lib/prisma';
import { AuthUser } from '@/lib/middleware/auth';

export async function getTeamUserIds(managerId: string): Promise<string[]> {
  const team = await prisma.user.findMany({ where: { managerId }, select: { id: true } });
  return [managerId, ...team.map((u) => u.id)];
}

/**
 * Checks whether `user` can view/work on a lead — either via primary ownership
 * (`assignedToId` / manager's team) or via `LeadCollaborator` membership.
 */
export async function isLeadInScope(
  user: AuthUser,
  leadId: string,
  assignedToId: string | null | undefined,
): Promise<boolean> {
  if (['SUPER_ADMIN', 'ADMIN'].includes(user.role)) return true;

  if (user.role === 'ON_FIELD_TEAM') {
    if (assignedToId === user.id) return true;
    const collab = await prisma.leadCollaborator.findUnique({
      where: { leadId_userId: { leadId, userId: user.id } },
      select: { id: true },
    });
    return !!collab;
  }

  if (user.role === 'BACKEND_TEAM') {
    const teamIds = await getTeamUserIds(user.id);
    if (assignedToId && teamIds.includes(assignedToId)) return true;
    const collab = await prisma.leadCollaborator.findFirst({
      where: { leadId, userId: { in: teamIds } },
      select: { id: true },
    });
    return !!collab;
  }

  return false;
}
