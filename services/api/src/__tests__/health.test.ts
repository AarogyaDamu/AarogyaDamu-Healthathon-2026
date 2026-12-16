import request from 'supertest';
import crypto from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import app, { prisma, isOriginAllowed } from '../server';
import { runWithTenantContext } from '../db/tenantContext';

describe('health endpoints', () => {
  it('correctly validates allowed and rejected origins', () => {
    // Exact configured origins
    expect(isOriginAllowed('http://localhost:5173')).toBe(true);
    expect(isOriginAllowed('http://localhost:8081')).toBe(true);

    // Dynamic dev origins (alternate ports, loopback IP, private LAN)
    expect(isOriginAllowed('http://localhost:5174')).toBe(true);
    expect(isOriginAllowed('http://localhost:3000')).toBe(true);
    expect(isOriginAllowed('http://127.0.0.1:5173')).toBe(true);
    expect(isOriginAllowed('http://127.0.0.1:5174')).toBe(true);
    expect(isOriginAllowed('http://192.168.1.100:5173')).toBe(true);
    expect(isOriginAllowed('http://10.0.0.5:8081')).toBe(true);
    expect(isOriginAllowed('http://my-mac.local:8081')).toBe(true);

    // Malicious external origins rejected
    expect(isOriginAllowed('https://malicious-site.com')).toBe(false);
    expect(isOriginAllowed('http://attacker.xyz:5173')).toBe(false);
  });

  it('allows CORS from alternate local dev origins without throwing 500 error', async () => {
    const response = await request(app)
      .get('/health/live')
      .set('Origin', 'http://localhost:5174');

    expect(response.status).toBe(200);
    expect(response.headers['access-control-allow-origin']).toBe('http://localhost:5174');
  });

  it('does not crash with 500 error when receiving unallowed origin', async () => {
    const response = await request(app)
      .get('/health/live')
      .set('Origin', 'https://malicious-site.com');

    // Should return 200 for health endpoint without CORS allow header
    expect(response.status).toBe(200);
    expect(response.headers['access-control-allow-origin']).toBeUndefined();
  });

  it('keeps liveness independent of database readiness', async () => {
    const response = await request(app).get('/health/live');

    expect(response.status).toBe(200);
    expect(response.body.status).toBe('healthy');
  });

  it('reports database readiness without exposing connection details', async () => {
    const response = await request(app).get('/health/ready');

    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({
      status: 'ready',
      checks: { database: 'available' },
    });
    expect(JSON.stringify(response.body)).not.toContain('DATABASE_URL');
  });

  it('does not query the restricted security vault during recurring readiness checks', async () => {
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => undefined);

    try {
      const response = await request(app).get('/health/ready');

      expect([200, 503]).toContain(response.status);
      expect(errorSpy.mock.calls.flat().join(' ')).not.toMatch(/_security_vault|42501|permission denied/i);
    } finally {
      errorSpy.mockRestore();
    }
  });

  it('rejects a client configured for a different environment', async () => {
    const response = await request(app)
      .get('/health/ready')
      .set('X-Aarogyadamu-Environment', 'production');

    expect(response.status).toBe(409);
    expect(response.body.code).toBe('ENVIRONMENT_MISMATCH');
  });

  it('does not report push delivery when only a device token is registered', async () => {
    const cleanupUrl = process.env.AAROGYADAMU_TEST_ADMIN_DATABASE_URL;
    if (!cleanupUrl) throw new Error('Isolated test cleanup database connection is required.');
    const parsedCleanupUrl = new URL(cleanupUrl);
    const cleanupDatabase = parsedCleanupUrl.pathname.replace(/^\//, '').split('?')[0];
    if (
      !['localhost', '127.0.0.1', '::1', '[::1]'].includes(parsedCleanupUrl.hostname) ||
      !cleanupDatabase.endsWith('_test')
    ) {
      throw new Error('Health test cleanup connection must target a local *_test database.');
    }
    const cleanupPrisma = new PrismaClient({ datasources: { db: { url: cleanupUrl } } });
    const user = await cleanupPrisma.user.create({
      data: {
        email: `health.push-readiness.${crypto.randomUUID()}@aarogyadamu.local`,
        passwordHash: 'test-hash',
      },
    });

    try {
      const { NotificationService } = await import('../services/notificationService');
      await runWithTenantContext({ userId: user.id, role: 'PATIENT' }, async () => {
        await prisma.devicePushToken.create({
          data: {
            userId: user.id,
            token: `ExponentPushToken[health-readiness-${user.id}]`,
            platform: 'EXPO',
            isActive: true,
          },
        });
        await prisma.notificationPreference.create({
          data: { userId: user.id, pushEnabled: true },
        });

        const notification = await NotificationService.createCareNotification({
          userId: user.id,
          type: 'HEALTH_READINESS_TEST',
          title: 'Readiness test',
          message: 'Synthetic notification test.',
        });

        expect(notification?.channel).toBe('IN_APP');
        expect(notification?.deliveryStatus).toBe('DELIVERED');
        const stored = await prisma.careNotification.findUnique({
          where: { id: notification?.id },
        });
        expect(stored?.channel).toBe('IN_APP');
        expect(stored?.deliveryStatus).toBe('DELIVERED');

        const pushNotification = await NotificationService.createCareNotification({
          userId: user.id,
          type: 'HEALTH_READINESS_PUSH_TEST',
          title: 'Push readiness test',
          message: 'Synthetic push readiness test.',
          channel: 'PUSH',
        });
        expect(pushNotification?.channel).toBe('PUSH');
        expect(pushNotification?.deliveryStatus).toBe('CREATED');
        expect(pushNotification?.deliveredAt).toBeNull();
      });
    } finally {
      try {
        await cleanupPrisma.user.delete({ where: { id: user.id } });
      } finally {
        await cleanupPrisma.$disconnect();
      }
    }
  });
});
