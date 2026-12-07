import { prisma } from '@/lib/prisma';

/**
 * Resolves the effective quote value for a batch of leads from their linked quotations.
 * Priority:
 *  1. Most recently accepted quotation (`status === 'ACCEPTED'`, ordered by `approvedAt` / `createdAt` desc)
 *  2. Most recent quotation of any status (`createdAt` desc)
 */
export async function resolveQuoteValuesForLeads(leadIds: string[]): Promise<Map<string, number>> {
  const result = new Map<string, number>();
  if (leadIds.length === 0) return result;

  const quotations = await prisma.quotation.findMany({
    where: {
      OR: [
        { leadId: { in: leadIds } },
        { deal: { leadId: { in: leadIds } } },
      ],
    },
    select: {
      leadId: true,
      status: true,
      totalAmount: true,
      approvedAt: true,
      createdAt: true,
      deal: { select: { leadId: true } },
    },
    orderBy: { createdAt: 'desc' },
  });

  // Group quotations by effective leadId
  const byLead = new Map<string, typeof quotations>();
  for (const q of quotations) {
    const effectiveLeadId = q.leadId ?? q.deal?.leadId;
    if (!effectiveLeadId) continue;
    const list = byLead.get(effectiveLeadId) ?? [];
    list.push(q);
    byLead.set(effectiveLeadId, list);
  }

  for (const [leadId, list] of byLead.entries()) {
    const accepted = list
      .filter((q) => q.status === 'ACCEPTED')
      .sort((a, b) => {
        const ta = (a.approvedAt ?? a.createdAt).getTime();
        const tb = (b.approvedAt ?? b.createdAt).getTime();
        return tb - ta;
      });

    const chosen = accepted[0] ?? list[0];
    if (chosen) {
      result.set(leadId, Number(chosen.totalAmount));
    }
  }

  return result;
}

/**
 * Resolves the earliest quotation date (`issueDate ?? createdAt`) for a batch of leads,
 * used as a fallback for `Lead.rfqDate` when no RFQ date was manually entered.
 */
export async function resolveFirstQuoteDatesForLeads(leadIds: string[]): Promise<Map<string, Date>> {
  const result = new Map<string, Date>();
  if (leadIds.length === 0) return result;

  const quotations = await prisma.quotation.findMany({
    where: {
      OR: [
        { leadId: { in: leadIds } },
        { deal: { leadId: { in: leadIds } } },
      ],
    },
    select: {
      leadId: true,
      issueDate: true,
      createdAt: true,
      deal: { select: { leadId: true } },
    },
    orderBy: [{ issueDate: 'asc' }, { createdAt: 'asc' }],
  });

  for (const q of quotations) {
    const effectiveLeadId = q.leadId ?? q.deal?.leadId;
    if (!effectiveLeadId || result.has(effectiveLeadId)) continue;
    result.set(effectiveLeadId, q.issueDate ?? q.createdAt);
  }

  return result;
}

/**
 * Syncs `Lead.quoteValue` in the database from its quotations (last accepted quote, else last quote),
 * and auto-fills `Lead.rfqDate` from the first quotation's issue date only if `rfqDate` is currently blank.
 */
export async function syncLeadQuoteValue(leadId: string): Promise<void> {
  const [valueMap, dateMap] = await Promise.all([
    resolveQuoteValuesForLeads([leadId]),
    resolveFirstQuoteDatesForLeads([leadId]),
  ]);

  const val = valueMap.get(leadId);
  if (val !== undefined) {
    await prisma.lead.update({
      where: { id: leadId },
      data: { quoteValue: val },
    });
  }

  const firstQuoteDate = dateMap.get(leadId);
  if (firstQuoteDate) {
    await prisma.lead.updateMany({
      where: { id: leadId, rfqDate: null },
      data: { rfqDate: firstQuoteDate },
    });
  }
}
