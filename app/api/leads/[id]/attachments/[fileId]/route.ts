import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { withAuth, AuthUser } from '@/lib/middleware/auth';
import { readStoredFile, fileResponseHeaders } from '@/lib/storage';
import { isLeadInScope } from '@/lib/leadScope';

async function inScope(user: AuthUser, leadId: string, assignedToId: string | null): Promise<boolean> {
  return isLeadInScope(user, leadId, assignedToId);
}

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string; fileId: string }> }
) {
  const { id, fileId } = await params;

  return withAuth(async (_req: NextRequest, user: AuthUser) => {
    const lead = await prisma.lead.findUnique({
      where: { id },
      select: { deletedAt: true, closureDetails: true, assignedToId: true },
    });

    if (!lead || lead.deletedAt) {
      return NextResponse.json({ message: 'Lead not found' }, { status: 404 });
    }
    if (!(await inScope(user, id, lead.assignedToId))) {
      return NextResponse.json({ message: 'Access denied' }, { status: 403 });
    }

    const attachments = (lead.closureDetails as any)?.attachments;
    const file = Array.isArray(attachments)
      ? attachments.find((a: any) => a?.id === fileId)
      : null;

    if (!file || !file.storagePath) {
      return NextResponse.json({ message: 'Attachment not found' }, { status: 404 });
    }

    const buffer = readStoredFile(file.storagePath);
    if (!buffer) {
      return NextResponse.json({ message: 'File is no longer available on the server' }, { status: 404 });
    }

    return new NextResponse(new Uint8Array(buffer), {
      status: 200,
      headers: fileResponseHeaders({
        storagePath: file.storagePath,
        filename: file.filename,
        size: buffer.length,
      }),
    });
  })(req);
}
