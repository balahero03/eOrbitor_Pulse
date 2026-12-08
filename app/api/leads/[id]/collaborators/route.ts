import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { withAuth, AuthUser } from '@/lib/middleware/auth';
import { NotFoundError, ForbiddenError, ValidationError } from '@/lib/errors';
import { assertAssignableUsers } from '@/lib/userRefs';
import { createNotification } from '@/lib/notify';

function canManageCollaborators(user: AuthUser, lead: { assignedToId: string; broughtById: string | null }): boolean {
  if (['SUPER_ADMIN', 'ADMIN'].includes(user.role)) return true;
  return lead.assignedToId === user.id || lead.broughtById === user.id;
}

export const POST = withAuth(async (
  req: NextRequest,
  user: AuthUser,
  { params }: { params: Promise<{ id: string }> }
) => {
  const { id: leadId } = await params;

  const lead = await prisma.lead.findUnique({
    where: { id: leadId },
    select: { id: true, name: true, company: true, assignedToId: true, broughtById: true, deletedAt: true },
  });
  if (!lead || lead.deletedAt) throw new NotFoundError('Lead');
  if (!canManageCollaborators(user, lead)) {
    throw new ForbiddenError('Only the lead manager or an admin can add people to this lead.');
  }

  const body = await req.json();
  const rawIds: string[] = Array.isArray(body.userIds)
    ? body.userIds
    : body.userId
      ? [body.userId]
      : [];

  const candidateIds = Array.from(new Set(rawIds.filter((x) => typeof x === 'string' && x.trim())));
  if (candidateIds.length === 0) {
    throw new ValidationError('Select at least one user to add.');
  }

  await assertAssignableUsers(candidateIds);

  // Exclude the primary owner (already assigned) and existing collaborators
  const toAdd = candidateIds.filter((uid) => uid !== lead.assignedToId);
  if (toAdd.length === 0) {
    throw new ValidationError('Selected user is already the primary owner of this lead.');
  }

  const existing = await prisma.leadCollaborator.findMany({
    where: { leadId, userId: { in: toAdd } },
    select: { userId: true },
  });
  const existingSet = new Set(existing.map((e) => e.userId));
  const newUserIds = toAdd.filter((uid) => !existingSet.has(uid));

  if (newUserIds.length > 0) {
    await prisma.leadCollaborator.createMany({
      data: newUserIds.map((userId) => ({
        leadId,
        userId,
        addedById: user.id,
      })),
      skipDuplicates: true,
    });

    await prisma.activityLog.create({
      data: {
        userId: user.id,
        action: 'UPDATE',
        entityType: 'LEAD',
        entityId: leadId,
        leadId,
        changes: { collaboratorsAdded: newUserIds },
      },
    });

    const actorName = `${user.firstName || ''} ${user.lastName || ''}`.trim() || user.email;
    await Promise.all(
      newUserIds.map((uid) =>
        createNotification(
          uid,
          'LEAD_ASSIGNED',
          'Added to lead',
          `${actorName} added you as a collaborator on "${lead.name}" (${lead.company}).`,
          'LEAD',
          leadId,
        )
      )
    );
  }

  const collaborators = await prisma.leadCollaborator.findMany({
    where: { leadId },
    orderBy: { createdAt: 'asc' },
    include: {
      user: { select: { id: true, firstName: true, lastName: true, email: true, role: true } },
      addedBy: { select: { id: true, firstName: true, lastName: true } },
    },
  });

  return NextResponse.json({ collaborators });
});

export const DELETE = withAuth(async (
  req: NextRequest,
  user: AuthUser,
  { params }: { params: Promise<{ id: string }> }
) => {
  const { id: leadId } = await params;
  const userId = new URL(req.url).searchParams.get('userId');
  if (!userId) throw new ValidationError('userId is required');

  const lead = await prisma.lead.findUnique({
    where: { id: leadId },
    select: { id: true, assignedToId: true, broughtById: true, deletedAt: true },
  });
  if (!lead || lead.deletedAt) throw new NotFoundError('Lead');
  if (!canManageCollaborators(user, lead)) {
    throw new ForbiddenError('Only the lead manager or an admin can remove people from this lead.');
  }

  await prisma.leadCollaborator.deleteMany({
    where: { leadId, userId },
  });

  await prisma.activityLog.create({
    data: {
      userId: user.id,
      action: 'UPDATE',
      entityType: 'LEAD',
      entityId: leadId,
      leadId,
      changes: { collaboratorRemoved: userId },
    },
  });

  const collaborators = await prisma.leadCollaborator.findMany({
    where: { leadId },
    orderBy: { createdAt: 'asc' },
    include: {
      user: { select: { id: true, firstName: true, lastName: true, email: true, role: true } },
      addedBy: { select: { id: true, firstName: true, lastName: true } },
    },
  });

  return NextResponse.json({ collaborators });
});
