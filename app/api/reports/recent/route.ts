import { NextRequest, NextResponse } from 'next/server';
import { withAuth, AuthUser } from '@/lib/middleware/auth';
import { prisma } from '@/lib/prisma';

export const GET = withAuth(async (_req: NextRequest, user: AuthUser) => {
  if (!['SUPER_ADMIN', 'ADMIN'].includes(user.role)) {
    return NextResponse.json({ message: 'Forbidden' }, { status: 403 });
  }

  const reports = await prisma.report.findMany({
    where: {
      OR: [{ createdById: user.id }, { userId: user.id }, { managerId: user.id }],
    },
    select: {
      id: true,
      type: true,
      userId: true,
      managerId: true,
      generatedAt: true,
      startDate: true,
      endDate: true,
      createdAt: true,
    },
    orderBy: { createdAt: 'desc' },
    take: 10,
  });

  const targetIds = Array.from(
    new Set(
      reports
        .map((r) => r.userId ?? r.managerId)
        .filter((id): id is string => Boolean(id))
    )
  );

  const users = targetIds.length
    ? await prisma.user.findMany({
        where: { id: { in: targetIds } },
        select: { id: true, firstName: true, lastName: true },
      })
    : [];
  const nameById = new Map(
    users.map((u) => [u.id, `${u.firstName} ${u.lastName || ''}`.trim()])
  );

  return NextResponse.json(
    reports.map((r) => ({
      ...r,
      targetName: nameById.get(r.userId ?? r.managerId ?? '') ?? null,
    }))
  );
});
