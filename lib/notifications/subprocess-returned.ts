import { UserRole } from '@prisma/client'
import prisma from '@/lib/db/prisma'
import { sendSubProcessReturnedEmail } from '@/lib/email'
import { SubProcessTypeLabels } from '@/lib/types/affiliation.types'

/**
 * Alerts for a sub-process marked RETURNED (Devuelto): one row in the process attention bell and
 * one email per recipient. Recipients are the affiliation creator and every SUPER_ADMIN, active
 * only, never the user who returned it.
 *
 * Best effort: this never throws, so a failing database write or email cannot undo or block the
 * status change that already happened. Failures are logged.
 */
export async function notifySubProcessReturned({
  subProcessId,
  actorId,
  reason,
}: {
  subProcessId: string
  actorId: string
  reason: string
}): Promise<void> {
  try {
    const subProcess = await prisma.affiliationSubProcess.findUnique({
      where: { id: subProcessId },
      select: {
        id: true,
        type: true,
        affiliationId: true,
        affiliation: {
          select: { affiliationNumber: true, createdById: true, client: { select: { fullName: true } } },
        },
      },
    })
    if (!subProcess) return

    const recipients = await prisma.user.findMany({
      where: {
        isActive: true,
        id: { not: actorId },
        OR: [{ role: UserRole.SUPER_ADMIN }, { id: subProcess.affiliation.createdById }],
      },
      select: { id: true, email: true, name: true },
    })
    if (recipients.length === 0) return

    await prisma.processEventNotification.createMany({
      data: recipients.map((user) => ({
        type: 'SUBPROCESS_RETURNED' as const,
        userId: user.id,
        subProcessId,
        actorId,
        reason,
      })),
    })

    const actor = await prisma.user.findUnique({ where: { id: actorId }, select: { name: true, email: true } })
    const actorName = actor?.name?.trim() || actor?.email || 'Un usuario'
    const path = `/dashboard/affiliations/${subProcess.affiliationId}/subprocess/${subProcess.id}`

    const results = await Promise.allSettled(
      recipients.map((user) =>
        sendSubProcessReturnedEmail({
          to: user.email,
          recipientName: user.name?.trim() || user.email,
          actorName,
          reason,
          subProcessLabel: SubProcessTypeLabels[subProcess.type],
          clientName: subProcess.affiliation.client.fullName,
          affiliationNumber: subProcess.affiliation.affiliationNumber,
          path,
        })
      )
    )
    results.forEach((result, index) => {
      if (result.status === 'rejected') {
        console.error('notifySubProcessReturned: email failed', recipients[index].id, result.reason)
      }
    })
  } catch (error) {
    console.error('notifySubProcessReturned failed', error)
  }
}
