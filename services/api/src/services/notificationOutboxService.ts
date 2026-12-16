import { prisma } from '../db/prisma';
import { runWithTenantContext } from '../db/tenantContext';
import { safeClinicalLog } from '../audit/clinicalAuditLogger';

export interface OutboxEnqueueInput {
  notificationId: string;
  userId: string;
}

function getPrivacyMinimalPushPayload(type: string, category: string): { title: string; body: string } {
  if (type === 'APPOINTMENT_CONFIRMED') {
    return { title: 'Appointment Confirmed', body: 'Your appointment has been confirmed.' };
  }
  if (type === 'APPOINTMENT_DECLINED') {
    return { title: 'Appointment Update', body: 'Your appointment request has an update.' };
  }
  if (type === 'APPOINTMENT_RESCHEDULED') {
    return { title: 'Appointment Update', body: 'Your appointment time has been updated.' };
  }
  if (type === 'PRESCRIPTION_ISSUED' || type === 'PRESCRIPTION_UPDATED') {
    return { title: 'New Prescription', body: 'A new prescription is available in your Health Vault.' };
  }
  if (type === 'PRESCRIPTION_CANCELLED') {
    return { title: 'Prescription Update', body: 'A prescription in your Health Vault was updated.' };
  }
  if (category === 'APPOINTMENT') {
    return { title: 'Appointment Update', body: 'An update is available for your appointment.' };
  }
  return { title: 'Diabetes Care Update', body: 'You have a new care update in AarogyaDamu.' };
}

export async function enqueuePushOutboxJobs(input: OutboxEnqueueInput): Promise<number> {
  return runWithTenantContext(
    { isSystemWorker: true, workerScope: 'NOTIFICATION_WORKER', userId: input.userId, patientId: input.userId },
    async () => {
      const tokens = await prisma.devicePushToken.findMany({
        where: { userId: input.userId, isActive: true },
        select: { platform: true },
      });
      if (tokens.length === 0) return 0;

      const channels = new Set<'PUSH_EXPO' | 'PUSH_WEB'>();
      for (const t of tokens) {
        if (t.platform === 'WEB') channels.add('PUSH_WEB');
        else channels.add('PUSH_EXPO');
      }

      let created = 0;
      for (const channel of channels) {
        await prisma.notificationOutbox.create({
          data: {
            notificationId: input.notificationId,
            userId: input.userId,
            channel,
            status: 'PENDING',
            attemptCount: 0,
            maxAttempts: 5,
            nextAttemptAt: new Date(),
          },
        });
        created += 1;
      }
      return created;
    },
  );
}

export async function processPendingOutboxJobs(fetcher: typeof fetch = fetch): Promise<{
  processed: number;
  dispatched: number;
  failed: number;
}> {
  const now = new Date();
  return runWithTenantContext({ isSystemWorker: true, workerScope: 'NOTIFICATION_WORKER' }, async () => {
    const jobs = await prisma.notificationOutbox.findMany({
      where: {
        status: { in: ['PENDING', 'FAILED'] },
        nextAttemptAt: { lte: now },
      },
      include: {
        notification: true,
      },
      orderBy: { nextAttemptAt: 'asc' },
      take: 25,
    });

    let dispatched = 0;
    let failed = 0;

    for (const job of jobs) {
      if (job.attemptCount >= job.maxAttempts) {
        await prisma.notificationOutbox.update({
          where: { id: job.id },
          data: { status: 'DEAD_LETTER', lastError: job.lastError || 'Max retry attempts reached' },
        });
        continue;
      }

      const activeTokens = await prisma.devicePushToken.findMany({
        where: {
          userId: job.userId,
          isActive: true,
          platform: job.channel === 'PUSH_WEB' ? 'WEB' : { in: ['EXPO', 'ANDROID', 'IOS'] },
        },
      });

      if (activeTokens.length === 0) {
        await prisma.notificationOutbox.update({
          where: { id: job.id },
          data: {
            status: 'DEAD_LETTER',
            attemptCount: job.attemptCount + 1,
            lastError: `No active ${job.channel} device tokens registered.`,
          },
        });
        continue;
      }

      const { title, body } = getPrivacyMinimalPushPayload(job.notification.type, job.notification.category);

      if (job.channel === 'PUSH_EXPO') {
        const expoTokens = activeTokens.filter((t) =>
          t.token.startsWith('ExponentPushToken[') || t.token.startsWith('ExpoPushToken['),
        );
        if (expoTokens.length === 0) {
          await prisma.notificationOutbox.update({
            where: { id: job.id },
            data: {
              status: 'DEAD_LETTER',
              attemptCount: job.attemptCount + 1,
              lastError: 'No valid Expo push token format registered.',
            },
          });
          continue;
        }

        try {
          const messages = expoTokens.map((t) => ({
            to: t.token,
            sound: 'default',
            title,
            body,
            data: {
              notificationId: job.notification.id,
              type: job.notification.type,
              link: job.notification.link,
            },
          }));
          const resp = await fetcher('https://exp.host/--/api/v2/push/send', {
            method: 'POST',
            headers: {
              Accept: 'application/json',
              'Content-Type': 'application/json',
            },
            body: JSON.stringify(messages),
          });
          const payload = (await resp.json().catch(() => ({}))) as {
            data?: Array<{ status?: string; id?: string; message?: string; details?: { error?: string } }>;
          };
          const tickets = Array.isArray(payload.data) ? payload.data : [];
          let acceptedTicketId: string | null = null;
          let errorReason: string | null = null;

          for (let i = 0; i < tickets.length; i++) {
            const ticket = tickets[i];
            if (ticket?.status === 'ok' && ticket.id) {
              acceptedTicketId = ticket.id;
            } else {
              errorReason = ticket?.details?.error || ticket?.message || `HTTP ${resp.status}`;
              if (ticket?.details?.error === 'DeviceNotRegistered' && expoTokens[i]) {
                await prisma.devicePushToken.update({
                  where: { id: expoTokens[i].id },
                  data: { isActive: false },
                });
              }
            }
          }

          if (acceptedTicketId) {
            await prisma.notificationOutbox.update({
              where: { id: job.id },
              data: {
                status: 'DISPATCHED',
                attemptCount: job.attemptCount + 1,
                providerTicketId: acceptedTicketId,
                receiptStatus: 'PROVIDER_ACCEPTED',
                lastError: null,
              },
            });
            dispatched += 1;
          } else {
            const nextAttempt = job.attemptCount + 1;
            const backoffMs = Math.min(30_000 * Math.pow(2, nextAttempt), 3600_000);
            await prisma.notificationOutbox.update({
              where: { id: job.id },
              data: {
                status: nextAttempt >= job.maxAttempts ? 'DEAD_LETTER' : 'FAILED',
                attemptCount: nextAttempt,
                nextAttemptAt: new Date(Date.now() + backoffMs),
                lastError: errorReason || `Expo push rejected (HTTP ${resp.status})`,
              },
            });
            failed += 1;
          }
        } catch (err: any) {
          const nextAttempt = job.attemptCount + 1;
          const backoffMs = Math.min(30_000 * Math.pow(2, nextAttempt), 3600_000);
          await prisma.notificationOutbox.update({
            where: { id: job.id },
            data: {
              status: nextAttempt >= job.maxAttempts ? 'DEAD_LETTER' : 'FAILED',
              attemptCount: nextAttempt,
              nextAttemptAt: new Date(Date.now() + backoffMs),
              lastError: err?.message || 'Expo push network error',
            },
          });
          failed += 1;
        }
      } else {
        // PUSH_WEB: requires server VAPID keys; never fabricate delivery when unconfigured
        const vapidConfigured = Boolean(process.env.VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY);
        if (!vapidConfigured) {
          await prisma.notificationOutbox.update({
            where: { id: job.id },
            data: {
              status: 'DEAD_LETTER',
              attemptCount: job.attemptCount + 1,
              lastError: 'Web Push VAPID credentials not configured on server.',
            },
          });
          safeClinicalLog('warn', 'Web Push not dispatched: VAPID credentials not configured.', {
            outboxId: job.id,
            notificationId: job.notificationId,
          });
          failed += 1;
        }
      }
    }

    return { processed: jobs.length, dispatched, failed };
  });
}

