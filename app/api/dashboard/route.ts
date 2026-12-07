import { NextRequest, NextResponse } from 'next/server';
import { LeadStatus } from '@prisma/client';
import { prisma } from '@/lib/prisma';
import { withAuth, AuthUser } from '@/lib/middleware/auth';
import { istToday, startOfIstDay, endOfIstDay } from '@/lib/istDate';
import { resolveQuoteValuesForLeads } from '@/lib/leadQuoteValue';

/**
 * "Won this month", measured the way the reports engine measures it.
 *
 * Three things were wrong with the previous inline version, and they compounded:
 * it filtered on `updatedAt`, so simply editing a lead won months ago counted
 * it again in the current month; it omitted `deletedAt: null`, so deleted leads
 * still scored; and it built the month boundary from the server's local time,
 * which on a UTC container starts the month at 05:30 IST on the 1st and drops
 * anything closed before then. lib/reports/calculator.ts already uses closedAt
 * throughout, so the dashboard and the reports page disagreed on the same
 * figure.
 */
function wonThisMonthWhere(scope: Record<string, unknown>) {
  const monthStart = startOfIstDay(`${istToday().slice(0, 7)}-01`);
  return {
    ...scope,
    status: { in: [LeadStatus.WON, LeadStatus.ORDER] },
    deletedAt: null,
    closedAt: { gte: monthStart },
  };
}

function formatPendingActivities(followUps: any[], tasks: any[]) {
  const list = [
    ...followUps.map((f) => ({
      id: f.id,
      kind: 'FOLLOW_UP',
      type: f.type,
      title: f.lead
        ? `${f.lead.name || 'Lead'}${f.lead.company ? ` (${f.lead.company})` : ''}`
        : (f.deal?.customer?.companyName || 'Scheduled Follow-up'),
      subtitle: f.notes || `${f.type} follow-up`,
      scheduledDate: f.scheduledDate ? f.scheduledDate.toISOString() : null,
      userName: f.createdBy ? `${f.createdBy.firstName} ${f.createdBy.lastName}`.trim() : null,
      leadId: f.leadId,
      dealId: f.dealId,
      href: f.leadId ? `/leads/${f.leadId}` : '/followups',
    })),
    ...tasks.map((t) => ({
      id: t.id,
      kind: 'TASK',
      type: 'TASK',
      title: t.title,
      subtitle: `Priority: ${t.priority} · Status: ${t.status}`,
      scheduledDate: t.dueDate ? t.dueDate.toISOString() : null,
      userName: t.assignedTo ? `${t.assignedTo.firstName} ${t.assignedTo.lastName}`.trim() : null,
      priority: t.priority,
      href: `/tasks`,
    })),
  ];

  list.sort((a, b) => {
    if (!a.scheduledDate) return 1;
    if (!b.scheduledDate) return -1;
    return new Date(a.scheduledDate).getTime() - new Date(b.scheduledDate).getTime();
  });

  return list;
}

export const GET = withAuth(async (req: NextRequest, user: AuthUser) => {
  const { id: userId, role } = user;

  // Surfaced on every role's dashboard as a nudge toward Profile — a login
  // ID isn't a verified mailbox, and "forgot password" self-service only
  // works once a verified recovery email is on file.
  const recoveryEmail = await prisma.user.findUnique({
    where: { id: userId },
    select: { personalEmail: true, personalEmailVerifiedAt: true },
  });
  const needsRecoveryEmail = !recoveryEmail?.personalEmail || !recoveryEmail?.personalEmailVerifiedAt;

  // ── ON FIELD TEAM: personal daily dashboard ────────────────────────────
  if (role === 'ON_FIELD_TEAM') {
    // IST day boundaries, not the server's. On a UTC container "today" began at
    // 05:30 IST, so between midnight and 05:30 the rep's own dashboard showed
    // yesterday's follow-ups as today's and hid the ones actually due.
    const today = startOfIstDay(istToday());
    const todayEnd = endOfIstDay(istToday());

    const [
      myLeadsTotal,
      followUpsToday,
      overdueFollowUps,
      myOpenTasks,
      myOverdueTasks,
      tasksToday,
      recentLeads,
      upcomingFollowUps,
      leadsByStatus,
      wonThisMonth,
    ] = await Promise.all([
      prisma.lead.count({ where: { assignedToId: userId, deletedAt: null } }),
      prisma.lead.findMany({
        where: { assignedToId: userId, deletedAt: null, followUpDate: { gte: today, lte: todayEnd } },
        select: { id: true, name: true, company: true, status: true, followUpDate: true, quoteNo: true },
        orderBy: { followUpDate: 'asc' },
      }),
      prisma.lead.findMany({
        where: {
          assignedToId: userId, deletedAt: null,
          followUpDate: { lt: today },
          status: { notIn: ['WON', 'LOST', 'DROPPED', 'REJECTED', 'CONVERTED'] },
        },
        select: { id: true, name: true, company: true, status: true, followUpDate: true, quoteNo: true },
        orderBy: { followUpDate: 'asc' },
        take: 10,
      }),
      prisma.task.count({ where: { assignedToId: userId, status: { not: 'COMPLETED' } } }),
      prisma.task.count({ where: { assignedToId: userId, status: { not: 'COMPLETED' }, dueDate: { lt: today } } }),
      prisma.task.findMany({
        where: { assignedToId: userId, status: { not: 'COMPLETED' }, dueDate: { gte: today, lte: todayEnd } },
        select: { id: true, title: true, priority: true, dueDate: true, status: true },
        orderBy: { priority: 'asc' },
      }),
      prisma.lead.findMany({
        where: { assignedToId: userId, deletedAt: null },
        select: { id: true, name: true, company: true, status: true, quoteNo: true, quoteValue: true, updatedAt: true },
        orderBy: { updatedAt: 'desc' },
        take: 5,
      }),
      prisma.lead.findMany({
        where: {
          assignedToId: userId, deletedAt: null,
          followUpDate: { gt: todayEnd, lte: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000) },
        },
        select: { id: true, name: true, company: true, status: true, followUpDate: true, quoteNo: true },
        orderBy: { followUpDate: 'asc' },
        take: 8,
      }),
      prisma.lead.groupBy({
        by: ['status'],
        where: { assignedToId: userId, deletedAt: null },
        _count: true,
      }),
      prisma.lead.count({ where: wonThisMonthWhere({ assignedToId: userId }) }),
    ]);

    const announcements = await prisma.announcement.findMany({
      where: { isPublished: true, OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }] },
      orderBy: [{ priority: 'desc' }, { publishedAt: 'desc' }],
      select: { id: true, title: true, content: true, priority: true, publishedAt: true, expiresAt: true },
    });

    const [pendingFollowUps, pendingTasks] = await Promise.all([
      prisma.followUp.findMany({
        where: { createdById: userId, actualDate: null },
        take: 8,
        orderBy: { scheduledDate: 'asc' },
        select: {
          id: true, type: true, scheduledDate: true, notes: true, leadId: true, dealId: true,
          lead: { select: { id: true, name: true, company: true, leadNumber: true } },
          deal: { select: { id: true, dealName: true, customer: { select: { companyName: true } } } },
          createdBy: { select: { id: true, firstName: true, lastName: true } },
        },
      }),
      prisma.task.findMany({
        where: { assignedToId: userId, status: { not: 'COMPLETED' } },
        take: 8,
        orderBy: [{ dueDate: 'asc' }, { priority: 'asc' }],
        select: {
          id: true, title: true, priority: true, status: true, dueDate: true,
          assignedTo: { select: { id: true, firstName: true, lastName: true } },
        },
      }),
    ]);
    const pendingActivities = formatPendingActivities(pendingFollowUps, pendingTasks);

    const recentLeadQuoteMap = await resolveQuoteValuesForLeads(recentLeads.map((l) => l.id));
    const enrichedRecentLeads = recentLeads.map((l) => ({
      ...l,
      quoteValue: recentLeadQuoteMap.get(l.id) ?? (l.quoteValue !== null && l.quoteValue !== undefined ? Number(l.quoteValue) : null),
    }));

    return NextResponse.json({
      role: 'ON_FIELD_TEAM',
      needsRecoveryEmail,
      today: today.toISOString(),
      stats: {
        myLeadsTotal, openTasks: myOpenTasks, overdueTasks: myOverdueTasks,
        followUpsToday: followUpsToday.length, overdueFollowUps: overdueFollowUps.length, wonThisMonth,
        pendingActivities: pendingActivities.length,
      },
      followUpsToday, overdueFollowUps, tasksToday, recentLeads: enrichedRecentLeads, upcomingFollowUps, leadsByStatus,
      pendingActivities,
      announcements,
    });
  }

  // ── BACKEND TEAM: team-level metrics ───────────────────────────────
  if (role === 'BACKEND_TEAM') {
    const subs = await prisma.user.findMany({
      where: { managerId: userId },
      select: { id: true, firstName: true, lastName: true },
    });
    const teamIds = [userId, ...subs.map((u) => u.id)];
    const today = startOfIstDay(istToday());

    const [
      teamLeads, teamDeals, teamWonThisMonth,
      teamOpenTasks, teamOverdueTasks, teamFollowUpsOverdue,
      pipelineByStage, recentLeads,
    ] = await Promise.all([
      prisma.lead.count({
        where: {
          OR: [{ assignedToId: { in: teamIds } }, { broughtById: { in: teamIds } }],
          deletedAt: null,
        },
      }),
      prisma.deal.count({ where: { assignedToId: { in: teamIds }, stage: { notIn: ['CLOSURE', 'ONGOING'] } } }),
      prisma.lead.count({ where: wonThisMonthWhere({ assignedToId: { in: teamIds } }) }),
      prisma.task.count({ where: { assignedToId: { in: teamIds }, status: { not: 'COMPLETED' } } }),
      prisma.task.count({ where: { assignedToId: { in: teamIds }, status: { not: 'COMPLETED' }, dueDate: { lt: today } } }),
      prisma.lead.count({
        where: {
          assignedToId: { in: teamIds }, deletedAt: null,
          followUpDate: { lt: today },
          status: { notIn: ['WON', 'LOST', 'DROPPED', 'REJECTED', 'CONVERTED'] },
        },
      }),
      prisma.deal.groupBy({
        by: ['stage'],
        where: { assignedToId: { in: teamIds } },
        _sum: { dealValue: true },
        _count: { id: true },
      }).catch(() => []),
      prisma.lead.findMany({
        where: { assignedToId: { in: teamIds }, deletedAt: null },
        select: {
          id: true, name: true, company: true, status: true,
          assignedTo: { select: { firstName: true, lastName: true } },
        },
        orderBy: { updatedAt: 'desc' },
        take: 5,
      }),
    ]);

    const leaderboard = await Promise.all(
      subs.map(async (u) => {
        const [wonCount, leadCount, pipelineAgg] = await Promise.all([
          prisma.lead.count({ where: wonThisMonthWhere({ assignedToId: u.id }) }),
          prisma.lead.count({ where: { assignedToId: u.id, deletedAt: null } }),
          prisma.deal.aggregate({
            where: { assignedToId: u.id, stage: { notIn: ['CLOSURE', 'ONGOING'] } },
            _sum: { dealValue: true },
          }),
        ]);
        return {
          userId: u.id, name: `${u.firstName} ${u.lastName}`,
          wonThisMonth: wonCount, activeLeads: leadCount,
          pipelineValue: Number(pipelineAgg._sum.dealValue || 0),
        };
      })
    );

    const announcements = await prisma.announcement.findMany({
      where: { isPublished: true, OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }] },
      orderBy: [{ priority: 'desc' }, { publishedAt: 'desc' }],
      select: { id: true, title: true, content: true, priority: true, publishedAt: true, expiresAt: true },
    });

    const [
      pendingFollowUps, pendingTasks, totalTeamPendingFollowUps, totalTeamPendingTasks,
    ] = await Promise.all([
      prisma.followUp.findMany({
        where: { createdById: { in: teamIds }, actualDate: null },
        take: 10,
        orderBy: { scheduledDate: 'asc' },
        select: {
          id: true, type: true, scheduledDate: true, notes: true, leadId: true, dealId: true,
          lead: { select: { id: true, name: true, company: true, leadNumber: true } },
          deal: { select: { id: true, dealName: true, customer: { select: { companyName: true } } } },
          createdBy: { select: { id: true, firstName: true, lastName: true } },
        },
      }),
      prisma.task.findMany({
        where: { assignedToId: { in: teamIds }, status: { not: 'COMPLETED' } },
        take: 10,
        orderBy: [{ dueDate: 'asc' }, { priority: 'asc' }],
        select: {
          id: true, title: true, priority: true, status: true, dueDate: true,
          assignedTo: { select: { id: true, firstName: true, lastName: true } },
        },
      }),
      prisma.followUp.count({ where: { createdById: { in: teamIds }, actualDate: null } }),
      prisma.task.count({ where: { assignedToId: { in: teamIds }, status: { not: 'COMPLETED' } } }),
    ]);
    const pendingActivities = formatPendingActivities(pendingFollowUps, pendingTasks);

    return NextResponse.json({
      role: 'BACKEND_TEAM',
      needsRecoveryEmail,
      teamName: `${subs.length + 1} member team`,
      stats: {
        teamLeads, teamDeals, teamWonThisMonth, teamOpenTasks, teamOverdueTasks, teamFollowUpsOverdue,
        teamPendingActivities: totalTeamPendingFollowUps + totalTeamPendingTasks,
      },
      teamMembers: subs.map((u) => ({ id: u.id, name: `${u.firstName} ${u.lastName}` })),
      leaderboard,
      pipeline: (pipelineByStage as any[]).map((s) => ({
        stage: s.stage, value: Number(s._sum?.dealValue || 0), count: s._count?.id || 0,
      })),
      recentLeads,
      pendingActivities,
      announcements,
    });
  }

  // ── ADMIN / SUPER_ADMIN: org-level KPIs ─────────────────────────────
  const todayStr = istToday();
  const today = startOfIstDay(todayStr);
  const year = Number(todayStr.slice(0, 4));
  const month = Number(todayStr.slice(5, 7));
  const monthStart = startOfIstDay(`${todayStr.slice(0, 7)}-01`);
  const prevYear = month === 1 ? year - 1 : year;
  const prevMonth = month === 1 ? 12 : month - 1;
  const lastMonthStart = startOfIstDay(`${prevYear}-${String(prevMonth).padStart(2, '0')}-01`);

  const [
    totalLeads, totalCustomers, activeDeals, overdueTasks,
    pendingApprovals, totalUsers, monthRevenue, lastMonthRevenue, pipelineByStage, recentActivity,
    pendingFollowUps, pendingTasks, totalPendingFollowUps, totalPendingTasks,
  ] = await Promise.all([
    prisma.lead.count({ where: { deletedAt: null } }),
    prisma.customer.count({ where: { deletedAt: null } }),
    prisma.deal.count({ where: { stage: { notIn: ['CLOSURE', 'ONGOING'] } } }),
    prisma.task.count({ where: { status: { not: 'COMPLETED' }, dueDate: { lt: today } } }),
    prisma.approvalRequest.count({ where: { status: 'PENDING' } }),
    prisma.user.count({ where: { isActive: true } }),
    prisma.order.aggregate({ where: { paymentStatus: 'COMPLETED', deletedAt: null, createdAt: { gte: monthStart } }, _sum: { totalAmount: true } }),
    prisma.order.aggregate({ where: { paymentStatus: 'COMPLETED', deletedAt: null, createdAt: { gte: lastMonthStart, lt: monthStart } }, _sum: { totalAmount: true } }),
    prisma.deal.groupBy({ by: ['stage'], where: { stage: { notIn: ['CLOSURE', 'ONGOING'] } }, _sum: { dealValue: true }, _count: { id: true } }).catch(() => []),
    prisma.activityLog.findMany({
      orderBy: { createdAt: 'desc' },
      take: 12,
      select: {
        id: true,
        action: true,
        entityType: true,
        entityId: true,
        leadId: true,
        quotationId: true,
        dealId: true,
        customerId: true,
        createdAt: true,
        changes: true,
        user: { select: { firstName: true, lastName: true, role: true } },
      },
    }),
    prisma.followUp.findMany({
      where: { actualDate: null },
      take: 12,
      orderBy: { scheduledDate: 'asc' },
      select: {
        id: true,
        type: true,
        scheduledDate: true,
        notes: true,
        leadId: true,
        dealId: true,
        lead: { select: { id: true, name: true, company: true, leadNumber: true } },
        deal: { select: { id: true, dealName: true, customer: { select: { companyName: true } } } },
        createdBy: { select: { id: true, firstName: true, lastName: true } },
      },
    }),
    prisma.task.findMany({
      where: { status: { not: 'COMPLETED' } },
      take: 12,
      orderBy: [{ dueDate: 'asc' }, { priority: 'asc' }],
      select: {
        id: true,
        title: true,
        priority: true,
        status: true,
        dueDate: true,
        assignedTo: { select: { id: true, firstName: true, lastName: true } },
      },
    }),
    prisma.followUp.count({ where: { actualDate: null } }),
    prisma.task.count({ where: { status: { not: 'COMPLETED' } } }),
  ]);

  const pendingActivities = formatPendingActivities(pendingFollowUps, pendingTasks);

  const dealsPipelineValue = await prisma.deal.aggregate({
    where: { stage: { notIn: ['CLOSURE', 'ONGOING'] } },
    _sum: { dealValue: true },
  });

  const announcements = await prisma.announcement.findMany({
    where: { isPublished: true, OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }] },
    orderBy: [{ priority: 'desc' }, { publishedAt: 'desc' }],
    take: 5,
    select: { id: true, title: true, content: true, priority: true, publishedAt: true, expiresAt: true },
  });

  return NextResponse.json({
    role: 'ADMIN',
    needsRecoveryEmail,
    kpis: {
      totalLeads, totalCustomers, activeDeals,
      dealsPipelineValue: Number(dealsPipelineValue._sum.dealValue || 0),
      overdueTasks,
      monthRevenue: Number(monthRevenue._sum.totalAmount || 0),
      lastMonthRevenue: Number(lastMonthRevenue._sum.totalAmount || 0),
      totalUsers, pendingApprovals,
      pendingActivitiesCount: totalPendingFollowUps + totalPendingTasks,
      pendingFollowUpsCount: totalPendingFollowUps,
      pendingTasksCount: totalPendingTasks,
    },
    pipeline: (pipelineByStage as any[]).map((s) => ({
      stage: s.stage, value: Number(s._sum?.dealValue || 0), count: s._count?.id || 0,
    })),
    recentActivity: recentActivity.map((a) => ({
      id: a.id,
      action: a.action,
      entity: a.entityType,
      entityId: a.entityId,
      leadId: a.leadId,
      quotationId: a.quotationId,
      dealId: a.dealId,
      customerId: a.customerId,
      userName: a.user ? `${a.user.firstName} ${a.user.lastName}`.trim() : null,
      changes: a.changes,
      createdAt: a.createdAt.toISOString(),
    })),
    pendingActivities,
    announcements,
  });
});
