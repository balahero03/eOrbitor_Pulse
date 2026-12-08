import { prisma } from '@/lib/prisma';
import { Decimal } from '@prisma/client/runtime/library';
import { istDateString } from '@/lib/istDate';
import { resolveQuoteValuesForLeads } from '@/lib/leadQuoteValue';

export interface DateRange {
  startDate: Date;
  endDate: Date;
}

const WON_STATUSES = ['WON', 'ORDER'] as const;
const LOST_STATUSES = ['LOST', 'DROPPED'] as const;
const CLOSED_STATUSES = ['WON', 'ORDER', 'LOST', 'DROPPED'] as const;

export type LeadOutcome = 'SUCCESS' | 'FAILURE' | 'ACTIVE';

export interface LeadDetailItem {
  id: string;
  leadNumber: string;
  name: string;
  company: string;
  ownerId: string;
  ownerName: string;
  roleOnLead: 'Owner' | 'Collaborator' | 'Quote Contributor';
  collaboratorNames: string[];
  quotesByUser: number;
  participantIds: string[];
  source: string;
  status: string;
  outcome: LeadOutcome;
  value: number;
  createdAt: string;
  closedAt: string | null;
}

export interface LeadDetailsReport {
  summary: {
    totalCreated: number;
    successCount: number;
    failureCount: number;
    activeCount: number;
    totalValue: number;
    successValue: number;
    failureValue: number;
    activeValue: number;
    winRate: number;
  };
  items: LeadDetailItem[];
}

function toNumber(val: Decimal | null | undefined): number {
  return val ? Number(val) : 0;
}

export class ReportCalculator {
  async getLeadDetails(userIds: string | string[], dateRange: DateRange): Promise<LeadDetailsReport> {
    const ids = Array.isArray(userIds) ? userIds : [userIds];
    if (ids.length === 0) {
      return {
        summary: {
          totalCreated: 0, successCount: 0, failureCount: 0, activeCount: 0,
          totalValue: 0, successValue: 0, failureValue: 0, activeValue: 0, winRate: 0,
        },
        items: [],
      };
    }

    // Find leads where any of `ids` created a quotation (either directly via leadId or via deal.leadId)
    const userQuotes = await prisma.quotation.findMany({
      where: {
        createdById: { in: ids },
        OR: [{ leadId: { not: null } }, { deal: { leadId: { not: null } } }],
      },
      select: {
        leadId: true,
        createdById: true,
        deal: { select: { leadId: true } },
      },
    });

    const quoteCreatorsByLead = new Map<string, string[]>();
    for (const q of userQuotes) {
      const lid = q.leadId ?? q.deal?.leadId;
      if (!lid) continue;
      const list = quoteCreatorsByLead.get(lid) ?? [];
      list.push(q.createdById);
      quoteCreatorsByLead.set(lid, list);
    }
    const quotedLeadIds = Array.from(quoteCreatorsByLead.keys());

    const leads = await prisma.lead.findMany({
      where: {
        deletedAt: null,
        createdAt: { gte: dateRange.startDate, lte: dateRange.endDate },
        OR: [
          { assignedToId: { in: ids } },
          { collaborators: { some: { userId: { in: ids } } } },
          ...(quotedLeadIds.length > 0 ? [{ id: { in: quotedLeadIds } }] : []),
        ],
      },
      select: {
        id: true,
        leadNumber: true,
        quoteNo: true,
        name: true,
        company: true,
        source: true,
        status: true,
        quoteValue: true,
        createdAt: true,
        closedAt: true,
        assignedToId: true,
        assignedTo: { select: { firstName: true, lastName: true } },
        collaborators: {
          select: {
            userId: true,
            user: { select: { firstName: true, lastName: true } },
          },
        },
      },
      orderBy: { createdAt: 'desc' },
    });

    const quoteMap = await resolveQuoteValuesForLeads(leads.map((l) => l.id));

    let successCount = 0;
    let failureCount = 0;
    let activeCount = 0;
    let totalValue = 0;
    let successValue = 0;
    let failureValue = 0;
    let activeValue = 0;

    const idSet = new Set(ids);
    const items: LeadDetailItem[] = leads.map((lead) => {
      const value = quoteMap.get(lead.id) ?? toNumber(lead.quoteValue);
      const outcome: LeadOutcome = (WON_STATUSES as readonly string[]).includes(lead.status)
        ? 'SUCCESS'
        : (LOST_STATUSES as readonly string[]).includes(lead.status)
          ? 'FAILURE'
          : 'ACTIVE';

      totalValue += value;
      if (outcome === 'SUCCESS') {
        successCount++;
        successValue += value;
      } else if (outcome === 'FAILURE') {
        failureCount++;
        failureValue += value;
      } else {
        activeCount++;
        activeValue += value;
      }

      const ownerName = lead.assignedTo
        ? `${lead.assignedTo.firstName} ${lead.assignedTo.lastName || ''}`.trim()
        : 'Unassigned';

      const collabUserIds = lead.collaborators.map((c) => c.userId);
      const collaboratorNames = lead.collaborators.map((c) =>
        `${c.user.firstName} ${c.user.lastName || ''}`.trim()
      );
      const quoteCreators = quoteCreatorsByLead.get(lead.id) ?? [];

      const roleOnLead: 'Owner' | 'Collaborator' | 'Quote Contributor' = idSet.has(lead.assignedToId)
        ? 'Owner'
        : collabUserIds.some((cid) => idSet.has(cid))
          ? 'Collaborator'
          : 'Quote Contributor';

      const participantIds = Array.from(new Set([
        lead.assignedToId,
        ...collabUserIds,
        ...quoteCreators,
      ].filter(Boolean)));

      return {
        id: lead.id,
        leadNumber: lead.leadNumber || lead.quoteNo || '—',
        name: lead.name,
        company: lead.company,
        ownerId: lead.assignedToId,
        ownerName,
        roleOnLead,
        collaboratorNames,
        quotesByUser: quoteCreators.length,
        participantIds,
        source: lead.source,
        status: lead.status,
        outcome,
        value,
        createdAt: istDateString(lead.createdAt),
        closedAt: lead.closedAt ? istDateString(lead.closedAt) : null,
      };
    });

    const decided = successCount + failureCount;
    const winRate = decided > 0 ? Math.round((successCount / decided) * 1000) / 10 : 0;

    return {
      summary: {
        totalCreated: items.length,
        successCount,
        failureCount,
        activeCount,
        totalValue,
        successValue,
        failureValue,
        activeValue,
        winRate,
      },
      items,
    };
  }

  async getLeadMetrics(userId: string, dateRange: DateRange) {
    const { startDate, endDate } = dateRange;
    const base = { assignedToId: userId, deletedAt: null };
    const createdInRange = { createdAt: { gte: startDate, lte: endDate } };
    const closedInRange = { closedAt: { gte: startDate, lte: endDate } };

    const [total, closed, converted, byStatus, bySource] = await Promise.all([
      prisma.lead.count({ where: { ...base, ...createdInRange } }),
      prisma.lead.count({ where: { ...base, ...closedInRange, status: { in: [...CLOSED_STATUSES] } } }),
      prisma.lead.count({ where: { ...base, ...closedInRange, status: { in: [...WON_STATUSES] } } }),
      prisma.lead.groupBy({
        by: ['status'],
        where: { ...base, ...createdInRange },
        _count: true,
      }),
      prisma.lead.groupBy({
        by: ['source'],
        where: { ...base, ...createdInRange },
        _count: true,
      }),
    ]);

    return {
      total,
      closed,
      converted,
      byStatus: Object.fromEntries(byStatus.map(s => [s.status, s._count])),
      bySource: Object.fromEntries(bySource.map(s => [s.source, s._count])),
    };
  }

  async getRevenueMetrics(userId: string, dateRange: DateRange) {
    const { startDate, endDate } = dateRange;
    const closedInRange = { closedAt: { gte: startDate, lte: endDate } };

    const [pipelineAgg, wonLeads] = await Promise.all([
      prisma.deal.aggregate({
        where: { assignedToId: userId, createdAt: { gte: startDate, lte: endDate } },
        _sum: { dealValue: true },
      }),
      prisma.lead.findMany({
        where: { assignedToId: userId, deletedAt: null, ...closedInRange, status: { in: [...WON_STATUSES] } },
        select: { id: true, closedAt: true, quoteValue: true, source: true },
      }),
    ]);

    const quoteMap = await resolveQuoteValuesForLeads(wonLeads.map((l) => l.id));
    let total = 0;

    // Aggregate revenue by month.
    const monthMap: Record<string, { label: string; revenue: number }> = {};
    const sourceMap: Record<string, number> = {};
    for (const lead of wonLeads) {
      const val = quoteMap.get(lead.id) ?? toNumber(lead.quoteValue);
      total += val;
      sourceMap[lead.source] = (sourceMap[lead.source] || 0) + val;
      if (!lead.closedAt) continue;
      const key = istDateString(lead.closedAt).slice(0, 7);
      const label = lead.closedAt.toLocaleDateString('en-IN', {
        month: 'short', year: '2-digit', timeZone: 'Asia/Kolkata',
      });
      const bucket = monthMap[key] ?? (monthMap[key] = { label, revenue: 0 });
      bucket.revenue += val;
    }

    const average = wonLeads.length > 0 ? Math.round(total / wonLeads.length) : 0;

    return {
      total,
      pipeline: toNumber(pipelineAgg._sum.dealValue),
      average,
      byMonth: Object.entries(monthMap)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([, bucket]) => ({ month: bucket.label, revenue: bucket.revenue })),
      bySource: sourceMap,
    };
  }

  async getConversionMetrics(userId: string, dateRange: DateRange) {
    const { startDate, endDate } = dateRange;
    const createdInRange = { createdAt: { gte: startDate, lte: endDate } };

    const [allBySource, wonBySource, leadMetrics] = await Promise.all([
      prisma.lead.groupBy({
        by: ['source'],
        where: { assignedToId: userId, deletedAt: null, ...createdInRange },
        _count: true,
      }),
      prisma.lead.groupBy({
        by: ['source'],
        where: { assignedToId: userId, deletedAt: null, ...createdInRange, status: { in: [...WON_STATUSES] } },
        _count: true,
      }),
      this.getLeadMetrics(userId, dateRange),
    ]);

    const winRate = leadMetrics.closed > 0 ? (leadMetrics.converted / leadMetrics.closed) * 100 : 0;
    const wonInCohort = wonBySource.reduce((sum, w) => sum + w._count, 0);
    const conversionRate = leadMetrics.total > 0 ? (wonInCohort / leadMetrics.total) * 100 : 0;

    const bySource: Record<string, { total: number; won: number; rate: number }> = {};
    for (const row of allBySource) {
      const won = wonBySource.find(w => w.source === row.source)?._count ?? 0;
      bySource[row.source] = {
        total: row._count,
        won,
        rate: row._count > 0 ? Math.round((won / row._count) * 1000) / 10 : 0,
      };
    }

    return {
      winRate: Math.round(winRate * 10) / 10,
      conversionRate: Math.round(conversionRate * 10) / 10,
      bySource,
    };
  }

  async getActivityMetrics(userId: string, dateRange: DateRange) {
    const { startDate, endDate } = dateRange;
    // DailyActivity.date is a 'YYYY-MM-DD' string, so compare against string
    // bounds — and those rows are keyed on the IST calendar date, so the bounds
    // have to be derived the same way. toISOString() gave the UTC date, which
    // silently shifted the window by a day at the edges.
    const startStr = istDateString(startDate);
    const endStr = istDateString(endDate);

    const [dailyRecords, followupsCompleted, tasksCompleted] = await Promise.all([
      // Activities are the entries users log on their "My Activity" page.
      prisma.dailyActivity.findMany({
        where: { userId, date: { gte: startStr, lte: endStr } },
        select: { activities: true },
      }),
      prisma.followUp.count({
        where: {
          createdById: userId,
          actualDate: { gte: startDate, lte: endDate },
        },
      }),
      prisma.task.count({
        where: {
          assignedToId: userId,
          status: 'COMPLETED',
          completedAt: { gte: startDate, lte: endDate },
        },
      }),
    ]);

    // Total activity entries logged across all daily-activity records in range.
    let totalActivities = 0;
    for (const rec of dailyRecords) {
      try {
        const entries = JSON.parse(rec.activities || '[]');
        if (Array.isArray(entries)) totalActivities += entries.length;
      } catch {
        // ignore malformed entries
      }
    }

    return { total: totalActivities, followupsCompleted, tasksCompleted };
  }

  async getSalesCycleMetrics(userId: string, dateRange: DateRange) {
    const closedLeads = await prisma.lead.findMany({
      where: {
        assignedToId: userId,
        deletedAt: null,
        closedAt: { gte: dateRange.startDate, lte: dateRange.endDate },
        status: { in: [...CLOSED_STATUSES] },
      },
      select: { createdAt: true, closedAt: true },
    });

    if (closedLeads.length === 0) return { avgDuration: 0, median: 0 };

    const durations = closedLeads
      .filter(l => l.closedAt)
      .map(l => Math.floor((l.closedAt!.getTime() - l.createdAt.getTime()) / 86400000));

    const avg = Math.round(durations.reduce((a, b) => a + b, 0) / durations.length);
    const sorted = [...durations].sort((a, b) => a - b);
    const median = sorted[Math.floor(sorted.length / 2)];

    return { avgDuration: avg, median };
  }

  async getTopDeals(userId: string, dateRange: DateRange, limit = 10) {
    const deals = await prisma.lead.findMany({
      where: {
        assignedToId: userId,
        deletedAt: null,
        closedAt: { gte: dateRange.startDate, lte: dateRange.endDate },
        status: { in: [...WON_STATUSES] },
      },
      select: { id: true, name: true, company: true, quoteValue: true, closedAt: true, status: true },
    });

    const quoteMap = await resolveQuoteValuesForLeads(deals.map((d) => d.id));

    return deals
      .map((d) => ({
        id: d.id,
        dealName: `${d.company} — ${d.name}`,
        value: quoteMap.get(d.id) ?? toNumber(d.quoteValue),
        closedDate: d.closedAt?.toLocaleDateString('en-IN') ?? 'N/A',
        status: d.status,
      }))
      .sort((a, b) => b.value - a.value)
      .slice(0, limit);
  }

  async getPerformanceScore(userId: string, dateRange: DateRange) {
    const [conversion, revenue, activities, leads] = await Promise.all([
      this.getConversionMetrics(userId, dateRange),
      this.getRevenueMetrics(userId, dateRange),
      this.getActivityMetrics(userId, dateRange),
      this.getLeadMetrics(userId, dateRange),
    ]);

    // Scale the activity target to the report length: ~2 logged entries per day
    // earns full marks (min 20 to stay meaningful for very short ranges).
    const days = Math.max(
      1,
      Math.ceil((dateRange.endDate.getTime() - dateRange.startDate.getTime()) / 86400000),
    );
    const activityTarget = Math.max(20, days * 2);

    const winRateScore = Math.min((conversion.winRate / 100) * 30, 30);
    const revenueScore = Math.min((revenue.total / 5_000_000) * 40, 40);
    const activityScore = Math.min((activities.total / activityTarget) * 20, 20);
    const leadScore = Math.min((leads.total / 150) * 10, 10);

    const total = winRateScore + revenueScore + activityScore + leadScore;

    return {
      score: Math.min(Math.round(total * 10) / 10, 100),
      breakdown: {
        winRate: Math.round(winRateScore * 10) / 10,
        revenue: Math.round(revenueScore * 10) / 10,
        activity: Math.round(activityScore * 10) / 10,
        leads: Math.round(leadScore * 10) / 10,
      },
    };
  }

  async getDailyActivityMetrics(userId: string, dateRange: DateRange) {
    const startStr = istDateString(dateRange.startDate);
    const endStr   = istDateString(dateRange.endDate);

    const records = await prisma.dailyActivity.findMany({
      where: { userId, date: { gte: startStr, lte: endStr } },
      select: { date: true, loginTime: true, logoutTime: true, totalHours: true, activities: true },
      orderBy: { date: 'asc' },
    });

    let totalLoggedHours = 0;
    let totalActivityMinutes = 0;
    const dailyBreakdown: {
      date: string;
      loginTime: string | null;
      logoutTime: string | null;
      loggedHours: number;
      activityHours: number;
      activityCount: number;
      entries: any[];
    }[] = [];

    for (const rec of records) {
      let loggedHours = rec.totalHours ? Number(rec.totalHours) : 0;

      // Sanitize impossible/corrupted totalHours (>24h or <0h)
      if (loggedHours > 24 || loggedHours < 0) {
        if (rec.loginTime && rec.logoutTime) {
          let mins = (rec.logoutTime.getTime() - rec.loginTime.getTime()) / (1000 * 60);
          if (mins < 0 && mins > -1440) mins += 24 * 60;
          const h = Math.round((mins / 60) * 100) / 100;
          loggedHours = (h >= 0 && h <= 24) ? h : 0;
        } else {
          loggedHours = 0;
        }
      }

      totalLoggedHours += loggedHours;

      let entries: any[] = [];
      try { entries = JSON.parse(rec.activities || '[]'); } catch { entries = []; }

      // Sum minutes covered by activity entries that have timeIn+timeOut
      let coveredMinutes = 0;
      for (const e of entries) {
        if (e.timeIn && e.timeOut) {
          const [h1, m1] = e.timeIn.split(':').map(Number);
          const [h2, m2] = e.timeOut.split(':').map(Number);
          const mins = (h2 * 60 + m2) - (h1 * 60 + m1);
          if (mins > 0) coveredMinutes += mins;
        }
      }

      totalActivityMinutes += coveredMinutes;
      const activityHours = Math.round((coveredMinutes / 60) * 100) / 100;

      dailyBreakdown.push({
        date: rec.date,
        loginTime: rec.loginTime ? rec.loginTime.toISOString() : null,
        logoutTime: rec.logoutTime ? rec.logoutTime.toISOString() : null,
        loggedHours: Math.round(loggedHours * 100) / 100,
        activityHours,
        activityCount: entries.length,
        entries,
      });
    }

    return {
      totalLoggedHours: Math.round(totalLoggedHours * 100) / 100,
      totalActivityHours: Math.round((totalActivityMinutes / 60) * 100) / 100,
      daysPresent: records.length,
      dailyBreakdown,
    };
  }

  // Compare core metrics against the immediately preceding window of equal length.
  async getPeriodComparison(userId: string, dateRange: DateRange) {
    const { startDate, endDate } = dateRange;
    const spanMs = endDate.getTime() - startDate.getTime();
    const prevEnd = new Date(startDate.getTime() - 1);
    const prevStart = new Date(prevEnd.getTime() - spanMs);
    const prevRange: DateRange = { startDate: prevStart, endDate: prevEnd };

    const [curLeads, curRevenue, curConv, curAct, prevLeads, prevRevenue, prevConv, prevAct] = await Promise.all([
      this.getLeadMetrics(userId, dateRange),
      this.getRevenueMetrics(userId, dateRange),
      this.getConversionMetrics(userId, dateRange),
      this.getActivityMetrics(userId, dateRange),
      this.getLeadMetrics(userId, prevRange),
      this.getRevenueMetrics(userId, prevRange),
      this.getConversionMetrics(userId, prevRange),
      this.getActivityMetrics(userId, prevRange),
    ]);

    const delta = (cur: number, prev: number) =>
      prev === 0 ? (cur > 0 ? 100 : 0) : Math.round(((cur - prev) / prev) * 1000) / 10;

    return {
      previousPeriod: {
        startDate: istDateString(prevStart),
        endDate: istDateString(prevEnd),
      },
      metrics: {
        revenue:    { current: curRevenue.total, previous: prevRevenue.total, deltaPct: delta(curRevenue.total, prevRevenue.total) },
        leads:      { current: curLeads.total,   previous: prevLeads.total,   deltaPct: delta(curLeads.total, prevLeads.total) },
        converted:  { current: curLeads.converted, previous: prevLeads.converted, deltaPct: delta(curLeads.converted, prevLeads.converted) },
        winRate:    { current: curConv.winRate,  previous: prevConv.winRate,  deltaPct: delta(curConv.winRate, prevConv.winRate) },
        activities: { current: curAct.total,     previous: prevAct.total,     deltaPct: delta(curAct.total, prevAct.total) },
      },
    };
  }

  // Follow-up punctuality: completed follow-ups, on-time vs late vs scheduled date.
  async getFollowUpPunctuality(userId: string, dateRange: DateRange) {
    const { startDate, endDate } = dateRange;
    const followUps = await prisma.followUp.findMany({
      where: {
        createdById: userId,
        actualDate: { gte: startDate, lte: endDate, not: null },
      },
      select: { scheduledDate: true, actualDate: true },
    });

    let onTime = 0;
    let late = 0;
    let totalDelayDays = 0;
    for (const f of followUps) {
      if (!f.actualDate) continue;
      // A buffer of same calendar day counts as on-time.
      const delayMs = f.actualDate.getTime() - f.scheduledDate.getTime();
      if (delayMs <= 86400000) {
        onTime++;
      } else {
        late++;
        totalDelayDays += Math.floor(delayMs / 86400000);
      }
    }

    const completed = onTime + late;
    return {
      completed,
      onTime,
      late,
      onTimeRate: completed > 0 ? Math.round((onTime / completed) * 1000) / 10 : 0,
      avgDelayDays: late > 0 ? Math.round((totalDelayDays / late) * 10) / 10 : 0,
    };
  }

  // Loss analysis: lost/dropped leads grouped by closureReason.
  async getLossAnalysis(userId: string, dateRange: DateRange) {
    const { startDate, endDate } = dateRange;
    const lostLeads = await prisma.lead.findMany({
      where: {
        assignedToId: userId,
        deletedAt: null,
        closedAt: { gte: startDate, lte: endDate },
        status: { in: ['LOST', 'DROPPED'] },
      },
      select: { id: true, status: true, closureReason: true, quoteValue: true },
    });

    const quoteMap = await resolveQuoteValuesForLeads(lostLeads.map((l) => l.id));

    const reasonMap: Record<string, { count: number; lostValue: number }> = {};
    let lostCount = 0;
    let droppedCount = 0;
    let lostValue = 0;
    for (const l of lostLeads) {
      if (l.status === 'LOST') lostCount++; else droppedCount++;
      const val = quoteMap.get(l.id) ?? toNumber(l.quoteValue);
      lostValue += val;
      const reason = l.closureReason?.trim() || 'Unspecified';
      if (!reasonMap[reason]) reasonMap[reason] = { count: 0, lostValue: 0 };
      reasonMap[reason].count++;
      reasonMap[reason].lostValue += val;
    }

    const byReason = Object.entries(reasonMap)
      .map(([reason, d]) => ({ reason, count: d.count, lostValue: d.lostValue }))
      .sort((a, b) => b.count - a.count);

    return { totalLost: lostLeads.length, lostCount, droppedCount, lostValue, byReason };
  }

  // This employee's own deal pipeline by stage, with weighted forecast.
  async getEmployeePipeline(userId: string, dateRange: DateRange) {
    const deals = await prisma.deal.findMany({
      where: {
        assignedToId: userId,
        createdAt: { gte: dateRange.startDate, lte: dateRange.endDate },
      },
      select: { stage: true, dealValue: true, winProbability: true },
    });

    const stageOrder: Record<string, number> = {
      SUSPECT: 0, PROSPECT: 1, APPROACH: 2, NEGOTIATION: 3, CLOSURE: 4, ONGOING: 5,
    };

    const stageMap: Record<string, { dealCount: number; totalValue: number; weightedValue: number }> = {};
    let totalValue = 0;
    let weightedValue = 0;
    for (const d of deals) {
      const val = toNumber(d.dealValue);
      const weighted = (val * d.winProbability) / 100;
      totalValue += val;
      weightedValue += weighted;
      if (!stageMap[d.stage]) stageMap[d.stage] = { dealCount: 0, totalValue: 0, weightedValue: 0 };
      stageMap[d.stage].dealCount++;
      stageMap[d.stage].totalValue += val;
      stageMap[d.stage].weightedValue += weighted;
    }

    const stages = Object.entries(stageMap)
      .map(([stage, d]) => ({
        stage,
        dealCount: d.dealCount,
        totalValue: d.totalValue,
        weightedValue: Math.round(d.weightedValue),
      }))
      .sort((a, b) => (stageOrder[a.stage] ?? 99) - (stageOrder[b.stage] ?? 99));

    return {
      stages,
      totalDeals: deals.length,
      totalValue,
      weightedForecast: Math.round(weightedValue),
    };
  }

  async getTeamMetrics(managerId: string, dateRange: DateRange) {
    // SUPER_ADMIN and ADMIN see everyone; managers see their direct reports
    const caller = await prisma.user.findUnique({ where: { id: managerId }, select: { role: true } });
    const isGlobal = caller && ['SUPER_ADMIN', 'ADMIN'].includes(caller.role);

    const teamMembers = await prisma.user.findMany({
      where: isGlobal ? { isActive: true } : { managerId, isActive: true },
      select: { id: true, firstName: true, lastName: true, role: true },
    });

    if (teamMembers.length === 0) {
      return {
        members: [],
        totals: { totalLeads: 0, totalConverted: 0, totalFailed: 0, totalActive: 0, totalLeadValue: 0, totalRevenue: 0, totalActivities: 0 },
        average: { revenue: 0, leads: 0, winRate: 0 },
        leadDetails: await this.getLeadDetails([], dateRange),
      };
    }

    const teamLeadDetails = await this.getLeadDetails(teamMembers.map((m) => m.id), dateRange);
    const byParticipant = new Map<string, { total: number; success: number; failure: number; active: number; totalValue: number; successValue: number }>();
    for (const item of teamLeadDetails.items) {
      const participants = item.participantIds?.length ? item.participantIds : [item.ownerId];
      for (const pid of participants) {
        const bucket = byParticipant.get(pid) ?? { total: 0, success: 0, failure: 0, active: 0, totalValue: 0, successValue: 0 };
        bucket.total++;
        bucket.totalValue += item.value;
        if (item.outcome === 'SUCCESS') {
          bucket.success++;
          bucket.successValue += item.value;
        } else if (item.outcome === 'FAILURE') {
          bucket.failure++;
        } else {
          bucket.active++;
        }
        byParticipant.set(pid, bucket);
      }
    }

    const memberMetrics = await Promise.all(
      teamMembers.map(async member => {
        const [leadsM, revenueM, conversionM, activitiesM, dailyM] = await Promise.all([
          this.getLeadMetrics(member.id, dateRange),
          this.getRevenueMetrics(member.id, dateRange),
          this.getConversionMetrics(member.id, dateRange),
          this.getActivityMetrics(member.id, dateRange),
          this.getDailyActivityMetrics(member.id, dateRange),
        ]);
        const own = byParticipant.get(member.id) ?? { total: 0, success: 0, failure: 0, active: 0, totalValue: 0, successValue: 0 };
        return {
          userId: member.id,
          name: `${member.firstName} ${member.lastName}`,
          role: member.role,
          leads: own.total,
          converted: own.success,
          failed: own.failure,
          active: own.active,
          totalLeadValue: own.totalValue,
          revenue: revenueM.total,
          avgDealValue: revenueM.average,
          winRate: own.success + own.failure > 0 ? Math.round((own.success / (own.success + own.failure)) * 1000) / 10 : conversionM.winRate,
          activities: activitiesM.total,
          dailyActivity: dailyM,
        };
      })
    );

    const sorted = memberMetrics.sort((a, b) => b.revenue - a.revenue || b.leads - a.leads);
    const n = sorted.length;

    const totals = {
      totalLeads: teamLeadDetails.summary.totalCreated,
      totalConverted: teamLeadDetails.summary.successCount,
      totalFailed: teamLeadDetails.summary.failureCount,
      totalActive: teamLeadDetails.summary.activeCount,
      totalLeadValue: teamLeadDetails.summary.totalValue,
      totalRevenue: sorted.reduce((s, m) => s + m.revenue, 0),
      totalActivities: sorted.reduce((s, m) => s + m.activities, 0),
    };

    return {
      members: sorted.map((m, i) => ({ ...m, rank: i + 1 })),
      totals,
      average: {
        revenue: Math.round(totals.totalRevenue / n),
        leads: Math.round(totals.totalLeads / n),
        winRate: Math.round((sorted.reduce((s, m) => s + m.winRate, 0) / n) * 10) / 10,
      },
      leadDetails: teamLeadDetails,
    };
  }

  async getPipelineHealth(dateRange: DateRange) {
    const stageRows = await prisma.deal.groupBy({
      by: ['stage'],
      where: { createdAt: { gte: dateRange.startDate, lte: dateRange.endDate } },
      _count: true,
      _sum: { dealValue: true },
      _avg: { dealValue: true },
    });

    const stageOrder: Record<string, number> = {
      SUSPECT: 0, PROSPECT: 1, APPROACH: 2, NEGOTIATION: 3, CLOSURE: 4, ONGOING: 5,
    };

    const stages = stageRows
      .map(s => ({
        stage: s.stage,
        dealCount: s._count,
        totalValue: toNumber(s._sum.dealValue),
        avgValue: toNumber(s._avg.dealValue),
      }))
      .sort((a, b) => (stageOrder[a.stage] ?? 99) - (stageOrder[b.stage] ?? 99));

    const totalPipeline = stages.reduce((sum, s) => sum + s.totalValue, 0);
    const totalDeals = stages.reduce((sum, s) => sum + s.dealCount, 0);

    return { stages, forecast: { expectedRevenue: totalPipeline, totalDeals } };
  }
}

export const reportCalculator = new ReportCalculator();
