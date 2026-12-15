import { Response } from 'express';
import { prisma } from '../db/prisma';

export interface RealtimeNotificationEvent {
  eventType:
    | 'APPOINTMENT_CONFIRMED'
    | 'APPOINTMENT_DECLINED'
    | 'APPOINTMENT_RESCHEDULED'
    | 'APPOINTMENT_CANCELLED'
    | 'PRESCRIPTION_ISSUED'
    | 'PRESCRIPTION_UPDATED'
    | 'PRESCRIPTION_CANCELLED'
    | 'CARE_NOTIFICATION';
  notificationId: string;
  category: string;
  title: string;
  message: string;
  link?: string | null;
  resourceId?: string | null;
  resourceType?: 'APPOINTMENT' | 'PRESCRIPTION' | null;
  status?: string | null;
  timestamp: string;
}

interface Subscriber {
  res: Response;
  userId: string;
  sessionId: string;
  expiresAt: Date;
  heartbeatTimer: NodeJS.Timeout;
  sessionCheckTimer: NodeJS.Timeout;
}

class RealtimeNotificationHub {
  private readonly subscribersByUser = new Map<string, Set<Subscriber>>();

  subscribe(userId: string, sessionId: string, expiresAt: Date, res: Response): () => void {
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();

    res.write(`event: connected\ndata: ${JSON.stringify({ status: 'connected', timestamp: new Date().toISOString() })}\n\n`);

    const heartbeatTimer = setInterval(() => {
      if (!res.writableEnded) {
        res.write(`: heartbeat ${Date.now()}\n\n`);
      }
    }, 25000);

    const sessionCheckTimer = setInterval(async () => {
      try {
        if (expiresAt.getTime() <= Date.now()) {
          this.closeSubscriber(sub, 'SESSION_EXPIRED');
          return;
        }
        const session = await prisma.authSession.findUnique({
          where: { id: sessionId },
          select: { revokedAt: true, expiresAt: true },
        });
        if (!session || session.revokedAt || session.expiresAt.getTime() <= Date.now()) {
          this.closeSubscriber(sub, 'SESSION_REVOKED');
        }
      } catch {
        // Keep stream alive on transient DB error; next check will verify
      }
    }, 30000);

    const sub: Subscriber = {
      res,
      userId,
      sessionId,
      expiresAt,
      heartbeatTimer,
      sessionCheckTimer,
    };

    let set = this.subscribersByUser.get(userId);
    if (!set) {
      set = new Set();
      this.subscribersByUser.set(userId, set);
    }
    set.add(sub);

    const cleanup = () => {
      clearInterval(heartbeatTimer);
      clearInterval(sessionCheckTimer);
      const userSet = this.subscribersByUser.get(userId);
      if (userSet) {
        userSet.delete(sub);
        if (userSet.size === 0) {
          this.subscribersByUser.delete(userId);
        }
      }
    };

    res.on('close', cleanup);
    return cleanup;
  }

  private closeSubscriber(sub: Subscriber, reason: string): void {
    try {
      if (!sub.res.writableEnded) {
        sub.res.write(`event: session_closed\ndata: ${JSON.stringify({ reason })}\n\n`);
        sub.res.end();
      }
    } catch {
      // ignore
    } finally {
      clearInterval(sub.heartbeatTimer);
      clearInterval(sub.sessionCheckTimer);
      const userSet = this.subscribersByUser.get(sub.userId);
      if (userSet) {
        userSet.delete(sub);
        if (userSet.size === 0) {
          this.subscribersByUser.delete(sub.userId);
        }
      }
    }
  }

  publishToUser(userId: string, event: RealtimeNotificationEvent): number {
    const userSet = this.subscribersByUser.get(userId);
    if (!userSet || userSet.size === 0) return 0;

    let delivered = 0;
    const payload = `id: ${event.notificationId}\nevent: ${event.eventType}\ndata: ${JSON.stringify(event)}\n\n`;
    for (const sub of userSet) {
      if (sub.expiresAt.getTime() <= Date.now()) {
        this.closeSubscriber(sub, 'SESSION_EXPIRED');
        continue;
      }
      if (!sub.res.writableEnded) {
        sub.res.write(payload);
        delivered += 1;
      }
    }
    return delivered;
  }

  getActiveSubscriberCount(userId?: string): number {
    if (userId) return this.subscribersByUser.get(userId)?.size ?? 0;
    let total = 0;
    for (const s of this.subscribersByUser.values()) total += s.size;
    return total;
  }
}

export const realtimeNotificationHub = new RealtimeNotificationHub();

