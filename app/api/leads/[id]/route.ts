import { NextRequest, NextResponse } from 'next/server';
import { parseDateInput } from '@/lib/queryFilters';
import { prisma } from '@/lib/prisma';
import { withAuth, AuthUser } from '@/lib/middleware/auth';
import { NotFoundError, ForbiddenError, ValidationError } from '@/lib/errors';
import { parseMoneyField } from '@/lib/money';
import { assertAssignableUsers } from '@/lib/userRefs';
import { resolveQuoteValuesForLeads, resolveFirstQuoteDatesForLeads } from '@/lib/leadQuoteValue';

async function getTeamIds(managerId: string): Promise<string[]> {
  const team = await prisma.user.findMany({ where: { managerId }, select: { id: true } });
  return [managerId, ...team.map((u) => u.id)];
}

// Whether `user` may view or act on a lead assigned to `assignedToId`, using
// the same role-scoping rule as the leads list route: on-field sees only
// their own, backend sees self + their reports, admins see everything.
async function inScope(user: AuthUser, assignedToId: string | null): Promise<boolean> {
  if (['SUPER_ADMIN', 'ADMIN'].includes(user.role)) return true;
  if (user.role === 'ON_FIELD_TEAM') return assignedToId === user.id;
  if (user.role === 'BACKEND_TEAM') {
    if (!assignedToId) return false;
    const teamIds = await getTeamIds(user.id);
    return teamIds.includes(assignedToId);
  }
  return false;
}

export const GET = withAuth(async (_req: NextRequest, user: AuthUser) => {
  const id = _req.nextUrl.pathname.split('/').pop()!;

  const lead = await prisma.lead.findUnique({
    where: { id },
    include: {
      assignedTo: { select: { id: true, firstName: true, lastName: true } },
      broughtBy: { select: { id: true, firstName: true, lastName: true } },
      linkedCustomer: { select: { id: true, companyName: true } },
      followUps: { select: { id: true, type: true, scheduledDate: true, outcome: true, notes: true }, take: 10, orderBy: { createdAt: 'desc' } },
      // Ownership history for the People panel, newest first.
      transfers: {
        orderBy: { createdAt: 'desc' },
        take: 20,
        include: {
          fromUser: { select: { id: true, firstName: true, lastName: true } },
          toUser: { select: { id: true, firstName: true, lastName: true } },
          actedBy: { select: { id: true, firstName: true, lastName: true } },
        },
      },
    },
  });

  if (!lead || lead.deletedAt) throw new NotFoundError('Lead');
  if (!(await inScope(user, lead.assignedToId))) throw new ForbiddenError();

  let presalesUsers: any[] = [];
  if (lead.presalesIds && lead.presalesIds.length > 0) {
    presalesUsers = await prisma.user.findMany({
      where: { id: { in: lead.presalesIds } },
      select: { id: true, firstName: true, lastName: true },
    });
  }

  // A transfer awaiting a decision, so the panel can show who it is waiting on
  // and offer Accept/Decline to the person being handed the lead.
  const pendingTransfer = await prisma.approvalRequest.findFirst({
    where: { leadId: id, type: 'LEAD_TRANSFER', status: 'PENDING' },
    orderBy: { createdAt: 'desc' },
    select: {
      id: true,
      reason: true,
      createdAt: true,
      requestedByUser: { select: { id: true, firstName: true, lastName: true } },
      targetUser: { select: { id: true, firstName: true, lastName: true } },
    },
  });

  const [quoteValueMap, firstQuoteDateMap] = await Promise.all([
    resolveQuoteValuesForLeads([lead.id]),
    lead.rfqDate ? Promise.resolve(new Map<string, Date>()) : resolveFirstQuoteDatesForLeads([lead.id]),
  ]);
  const resolvedQuoteValue = quoteValueMap.get(lead.id);

  return NextResponse.json({
    ...lead,
    quoteValue: resolvedQuoteValue ?? (lead.quoteValue !== null && lead.quoteValue !== undefined ? Number(lead.quoteValue) : null),
    rfqDate: lead.rfqDate ?? firstQuoteDateMap.get(lead.id) ?? null,
    presalesUsers,
    pendingTransfer,
  });
});

export const PATCH = withAuth(async (req: NextRequest, user: AuthUser) => {
  const id = req.nextUrl.pathname.split('/').pop()!;

  const existingLead = await prisma.lead.findUnique({
    where: { id },
    select: { status: true, heldFromStatus: true, assignedToId: true, deletedAt: true, closedAt: true },
  });
  if (!existingLead || (existingLead.deletedAt && !['SUPER_ADMIN', 'ADMIN'].includes(user.role))) throw new NotFoundError('Lead');
  if (!(await inScope(user, existingLead.assignedToId))) throw new ForbiddenError();

  const body = await req.json();
  const {
    name, email, phone, company, address, source, status, leadScore,
    assignedToId, broughtById, linkedCustomerId, qualificationNotes,
    remarks, quoteNo, quoteValue, rfqDate, followUpDate, expectedClosureDate,
    solutionAreas, oemNames, presalesIds, prospectDetails, closureDetails,
    deletedAt, closedAt,
  } = body;

  // ON_FIELD_TEAM cannot change core identity fields
  const isOnField = user.role === 'ON_FIELD_TEAM';
  if (isOnField && (name !== undefined || company !== undefined)) {
    throw new ForbiddenError('On-field team members cannot edit the lead name or company.');
  }
  // Reassignment is a manager/admin action — without this an on-field rep
  // could set assignedToId to themselves and take over any lead they can PATCH.
  if (isOnField && assignedToId !== undefined && assignedToId !== existingLead.assignedToId) {
    throw new ForbiddenError('On-field team members cannot reassign leads.');
  }

  // Same reasoning as the create route: an unknown id is a 500, and an
  // ex-employee's id silently orphans the lead out of every scoped list.
  await assertAssignableUsers([assignedToId, broughtById, ...(Array.isArray(presalesIds) ? presalesIds : [])]);

  let resolvedCustomerId = linkedCustomerId;

  // Enforce sequential pipeline progression
  // ON_HOLD and DROPPED can be set from any pipeline stage — skip sequential validation
  //
  // Resuming from ON_HOLD is measured from the stage the lead was parked at,
  // not from ON_HOLD itself. ON_HOLD has no place in the stage ordering, so it
  // scored -1 and the only move the rule would accept was to SUSPECT: a lead
  // paused during NEGOTIATION could not be resumed at NEGOTIATION, or anywhere
  // else it had reached. Comparing against `heldFromStatus` restores the lead
  // to where it left off without opening a way to skip stages — parking a
  // SUSPECT lead and resuming it still only offers SUSPECT and PROSPECT.
  const resumeFrom =
    existingLead.status === 'ON_HOLD' && existingLead.heldFromStatus
      ? existingLead.heldFromStatus
      : existingLead.status;

  const isReopen =
    (existingLead.deletedAt !== null ||
      existingLead.closedAt !== null ||
      ['WON', 'LOST', 'DROPPED', 'ORDER'].includes(existingLead.status)) &&
    (status === 'CLOSURE' || status === 'SUSPECT');

  if (status && status !== 'ON_HOLD' && status !== 'DROPPED') {
    const current = resumeFrom;
    const getStageIndex = (s: string) => {
      if (s === 'SUSPECT') return 0;
      if (s === 'PROSPECT') return 1;
      if (s === 'PROPOSAL' || s === 'APPROACH') return 2;
      if (s === 'NEGOTIATION') return 3;
      if (s === 'CLOSURE' || s === 'WON' || s === 'LOST') return 4;
      return -1;
    };

    const currentIdx = getStageIndex(current || '');
    const newIdx = getStageIndex(status);

    // Only allow moving to the next stage or allowed reversals (CLOSURE ↔ NEGOTIATION)
    const allowedReversals = [
      { from: 'CLOSURE', to: 'NEGOTIATION' },
      { from: 'NEGOTIATION', to: 'CLOSURE' },
    ];

    const isAllowedReversal = allowedReversals.some(r => r.from === current && r.to === status);
    const isNextStage = newIdx === currentIdx + 1 || (currentIdx === newIdx && (status === 'PROPOSAL' || status === 'APPROACH'));
    const isSkipNegotiation = (current === 'PROPOSAL' || current === 'APPROACH') && (status === 'CLOSURE' || status === 'WON' || status === 'LOST');
    // Coming off a hold, landing back on the exact stage it was parked at is
    // not a move at all — it is the resume. Without this the lead could only
    // go forwards from where it paused, never simply carry on.
    const isResumeInPlace = existingLead.status === 'ON_HOLD' && status === resumeFrom;

    if (!isAllowedReversal && !isNextStage && !isSkipNegotiation && !isResumeInPlace && !isReopen) {
      const stageNames = ['SUSPECT', 'PROSPECT', 'PROPOSAL', 'NEGOTIATION', 'CLOSURE'];
      const nextStage = currentIdx >= 0 && currentIdx < stageNames.length - 1
        ? stageNames[currentIdx + 1]
        : 'end of pipeline';
      throw new ValidationError(`Cannot skip stages. From ${current}, you must move to ${nextStage}. No stage skipping allowed.`);
    }
  }

  // Quote value arrives as free text from the stage forms; parsed once here
  // and reused for both the lead field and the deal sync below. A value that
  // does not parse is rejected rather than skipped: skipping meant an edit
  // answered 200 while leaving the old figure in place, so the user believed
  // they had changed a number that had not moved.
  const parsedQuoteValue = parseMoneyField(quoteValue, 'Quote value');

  const lead = await prisma.lead.update({
    where: { id },
    data: {
      ...(name !== undefined && { name }),
      ...(email !== undefined && { email }),
      ...(phone !== undefined && { phone }),
      ...(company !== undefined && { company }),
      ...(address !== undefined && { address }),
      ...(source !== undefined && { source }),
      ...(status !== undefined && { status: status as any }),
      // Remember the stage a hold was taken from, and forget it once the lead
      // is back in the pipeline, so a later hold cannot resume to a stale one.
      ...(status !== undefined && status !== existingLead.status && {
        heldFromStatus:
          status === 'ON_HOLD'
            ? (existingLead.status as any)
            : null,
      }),
      ...(leadScore !== undefined && { leadScore }),
      ...(assignedToId !== undefined && { assignedToId }),
      ...(broughtById !== undefined && { broughtById }),
      ...(resolvedCustomerId !== undefined && { linkedCustomerId: resolvedCustomerId }),
      ...(qualificationNotes !== undefined && { qualificationNotes }),
      ...(remarks !== undefined && { remarks }),
      ...(quoteNo !== undefined && { quoteNo }),
      ...(parsedQuoteValue !== undefined && { quoteValue: parsedQuoteValue }),
      ...(rfqDate !== undefined && { rfqDate: parseDateInput(rfqDate, 'RFQ date') ?? null }),
      ...(followUpDate !== undefined && { followUpDate: parseDateInput(followUpDate, 'follow-up date') ?? null }),
      ...(expectedClosureDate !== undefined && { expectedClosureDate: parseDateInput(expectedClosureDate, 'expected closure date') ?? null }),
      ...(solutionAreas !== undefined && { solutionAreas }),
      ...(oemNames !== undefined && { oemNames }),
      ...(presalesIds !== undefined && { presalesIds }),
      ...(prospectDetails !== undefined && { closureDetails: prospectDetails }),
      ...(closureDetails !== undefined && prospectDetails === undefined && { closureDetails }),
      ...(deletedAt !== undefined && { deletedAt }),
      ...(closedAt !== undefined && { closedAt }),
      ...((status === 'CLOSURE' || isReopen) && closedAt === undefined && { closedAt: null }),
    },
    include: {
      assignedTo: { select: { firstName: true, lastName: true } },
      linkedCustomer: { select: { id: true, companyName: true } },
    },
  });

  // Keep the lead's backing Deal (auto-created for pipeline reporting — see
  // leads/[id]/followups) in sync with the quote value and stage.
  if (parsedQuoteValue !== undefined || status === 'CLOSURE' || isReopen) {
    await prisma.deal.updateMany({
      where: { leadId: id },
      data: {
        ...(parsedQuoteValue !== undefined && { dealValue: parsedQuoteValue }),
        ...((status === 'CLOSURE' || isReopen) && { stage: 'CLOSURE' }),
      },
    });
  }

  return NextResponse.json(lead);
});

const ADMIN_ROLES = ['SUPER_ADMIN', 'ADMIN'];

export const DELETE = withAuth(async (req: NextRequest, user: AuthUser) => {
  const id = req.nextUrl.pathname.split('/').pop()!;

  const lead = await prisma.lead.findUnique({
    where: { id },
    select: { assignedToId: true, deletedAt: true, name: true },
  });
  if (!lead || lead.deletedAt) throw new NotFoundError('Lead');
  if (!(await inScope(user, lead.assignedToId))) throw new ForbiddenError();

  const body = await req.json().catch(() => ({}));
  const { reason } = body;

  // Admins (SUPER_ADMIN / ADMIN) can delete leads immediately — no approval needed.
  if (ADMIN_ROLES.includes(user.role)) {
    const updated = await prisma.lead.update({
      where: { id },
      data: { deletedAt: new Date() },
    });
    return NextResponse.json({
      message: 'Lead deleted successfully',
      lead: { id: updated.id, name: updated.name },
    }, { status: 200 });
  }

  // Non-admins must go through the approval workflow.
  const approvalRequest = await prisma.approvalRequest.create({
    data: {
      type: 'LEAD_DELETE',
      entityType: 'LEAD',
      entityId: id,
      leadId: id,
      requestedBy: user.id,
      reason,
    },
    include: {
      lead: { select: { name: true, company: true } },
    },
  });

  return NextResponse.json({
    message: 'Deletion request submitted for approval',
    requestId: approvalRequest.id,
  }, { status: 200 });
});
