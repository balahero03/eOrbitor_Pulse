import { NextRequest, NextResponse } from 'next/server';
import { parseDateInput, requireDateInput, parseEnumParam } from '@/lib/queryFilters';
import { FollowUpType } from '@prisma/client';
import { prisma } from '@/lib/prisma';
import { withAuth, AuthUser } from '@/lib/middleware/auth';
import { ForbiddenError } from '@/lib/errors';
import { resolveQuoteValuesForLeads } from '@/lib/leadQuoteValue';


// POST /api/leads/[id]/followups
// Adds a follow-up to a lead. Auto-creates a stub customer+deal if the lead
// hasn't been converted yet, so the user never has to do it manually first.
export const POST = withAuth(async (
  req: NextRequest,
  user: AuthUser,
  { params }: { params: Promise<{ id: string }> }
) => {
  try {
    const { id: leadId } = await params;

    const body = await req.json();
    const { type, scheduledDate, notes, outcome } = body;

    if (!type || !scheduledDate) {
      return NextResponse.json({ message: 'type and scheduledDate are required' }, { status: 400 });
    }

    // Load the lead
    const lead = await prisma.lead.findUnique({
      where: { id: leadId },
      include: { linkedCustomer: true },
    });

    if (!lead || lead.deletedAt) {
      return NextResponse.json({ message: 'Lead not found' }, { status: 404 });
    }

    if (user.role === 'ON_FIELD_TEAM' && lead.assignedToId !== user.id) {
      throw new ForbiddenError();
    }
    if (user.role === 'BACKEND_TEAM') {
      const team = await prisma.user.findMany({ where: { managerId: user.id }, select: { id: true } });
      const teamIds = [user.id, ...team.map((u) => u.id)];
      if (!lead.assignedToId || !teamIds.includes(lead.assignedToId)) {
        throw new ForbiddenError();
      }
    }

    // Find or create a deal for this lead
    let dealId: string;

    // 1. Check if lead already has a deal
    const existingDeal = await prisma.deal.findFirst({
      where: { leadId },
    });

    if (existingDeal) {
      dealId = existingDeal.id;
    } else {
      // 2. Need a customerId — use linkedCustomer or create a stub one
      let customerId: string;

      if (lead.linkedCustomer) {
        customerId = lead.linkedCustomer.id;
      } else {
        // Create a stub customer so we can attach a deal
        const stubCustomer = await prisma.customer.create({
          data: {
            companyName: lead.company,
            gstNumber: `PENDING-${Date.now()}`,
            industry: 'Other',
            customerCategory: 'PROSPECT',
          },
        });
        customerId = stubCustomer.id;

        // Link the lead to this stub customer
        await prisma.lead.update({
          where: { id: leadId },
          data: { linkedCustomerId: customerId },
        });
      }

      // 3. Create a stub deal linked to lead + customer
      const quoteMap = await resolveQuoteValuesForLeads([leadId]);
      const dealValue = quoteMap.get(leadId) ?? lead.quoteValue ?? 0;
      const deal = await prisma.deal.create({
        data: {
          dealName: `${lead.name} - ${lead.company}`,
          dealValue,
          stage: 'SUSPECT',
          customerId,
          leadId,
          assignedToId: lead.assignedToId || user.id,
        },
      });
      dealId = deal.id;
    }

    // 4. Create the follow-up
    const followUp = await prisma.followUp.create({
      data: {
        dealId,
        leadId,
        type: parseEnumParam(type, FollowUpType, 'follow-up type')!,
        scheduledDate: requireDateInput(scheduledDate, 'scheduled date'),
        notes: notes || null,
        outcome: outcome || null,
        createdById: user.id,
      },
      select: {
        id: true,
        type: true,
        scheduledDate: true,
        outcome: true,
        notes: true,
      },
    });

    return NextResponse.json(followUp, { status: 201 });
  } catch (error: any) {
    console.error('Lead followup POST error:', error?.message, error?.code);
    return NextResponse.json({ message: error?.message || 'Internal server error' }, { status: 500 });
  }
});
