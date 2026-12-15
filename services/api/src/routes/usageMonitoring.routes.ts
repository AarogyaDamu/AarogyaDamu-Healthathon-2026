import { Router, Request, Response } from 'express';
import rateLimit from 'express-rate-limit';
import jwt from 'jsonwebtoken';
import {
  UsageEventIngestSchema,
  UsageMonitoringSummaryQuerySchema,
} from '@aarogyadamu/contracts';
import { requireAuth, AuthTokenPayload } from '../middleware/auth';
import {
  resolvePracticeContext,
  requirePracticeMembership,
  requirePracticeRole,
  TenantRequest,
} from '../middleware/tenantMiddleware';
import { env } from '../config/env';
import { prisma } from '../db/prisma';
import { runWithTenantContext } from '../db/tenantContext';
import {
  formatUsageSummaryCsv,
  getUsageMonitoringSummary,
  recordClientIngestedUsageEvent,
  recordUsageEvent,
  resolveUserPracticeId,
  signPracticeAttributionToken,
  verifyPracticeAttributionToken,
} from '../services/usageMonitoringService';

const router = Router();

const telemetryRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: env.APP_ENV === 'development' ? 2000 : 300,
  standardHeaders: true,
  legacyHeaders: false,
});

export const APPROVED_ANDROID_APK_URL =
  process.env.APPROVED_ANDROID_APK_URL ||
  'https://expo.dev/artifacts/eas/ePxjpWGSDJAmCXPIM5kb1e6Vbk-EGRi4nuL30BupWG8.apk';

async function tryExtractVerifiedActor(req: Request): Promise<AuthTokenPayload | null> {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) return null;
  const token = authHeader.slice('Bearer '.length);
  try {
    const payload = jwt.verify(token, env.JWT_SECRET, {
      issuer: env.JWT_ISSUER,
      audience: env.JWT_AUDIENCE,
    });
    if (typeof payload === 'string') return null;
    const decoded = payload as AuthTokenPayload;
    if (!decoded?.id || !decoded?.sessionId) return null;

    const session = await runWithTenantContext({ userId: decoded.id }, async () =>
      prisma.authSession.findFirst({
        where: {
          id: decoded.sessionId,
          userId: decoded.id,
          revokedAt: null,
          expiresAt: { gt: new Date() },
        },
        include: { user: { select: { id: true, email: true, isSyntheticDemo: true, isClinician: true, isActive: true } } },
      }),
    );

    if (!session || session.user.isActive === false) {
      return null;
    }

    return {
      id: session.user.id,
      email: session.user.email,
      isSyntheticDemo: session.user.isSyntheticDemo,
      isClinician: session.user.isClinician,
      sessionId: session.id,
      iat: decoded.iat,
      exp: decoded.exp,
    };
  } catch {
    return null;
  }
}

/**
 * POST /api/monitoring/events
 * Accepts strictly schema-validated non-PHI usage & performance telemetry.
 * Pre-login Android/portal events (FIRST_OPEN, APP_OPEN, STARTUP_TIMING, ANDROID_CRASH, PORTAL_VISIT)
 * may be sent unauthenticated; clinical/feature events require a verified JWT.
 */
router.post('/events', telemetryRateLimiter, async (req: Request, res: Response): Promise<void> => {
  const parsed = UsageEventIngestSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({
      error: 'Invalid usage telemetry payload.',
      issues: parsed.error.issues,
    });
    return;
  }

  const actor = await tryExtractVerifiedActor(req);
  const preAuthAllowedEvents = new Set([
    'FIRST_OPEN',
    'APP_OPEN',
    'PORTAL_VISIT',
    'STARTUP_TIMING',
    'ANDROID_CRASH',
    'LOGIN_LATENCY',
  ]);

  if (!actor && !preAuthAllowedEvents.has(parsed.data.eventType)) {
    res.status(401).json({ error: 'Authentication required for user-scoped usage events.' });
    return;
  }

  let practiceId: string | null = null;
  if (actor?.id) {
    practiceId = await resolveUserPracticeId(actor.id);
  }
  if (!practiceId) {
    // Only trust a cryptographically signed practice attribution token (never an arbitrary x-practice-id header)
    const signedAttributionToken =
      req.header('x-practice-attribution-token') ||
      (typeof req.query.attributionToken === 'string' ? req.query.attributionToken : null);
    practiceId = await verifyPracticeAttributionToken(signedAttributionToken);
  }

  const ingestResult = await recordClientIngestedUsageEvent({
    input: parsed.data,
    userId: actor?.id || null,
    practiceId,
  });

  res.status(202).json(ingestResult);
});

/**
 * GET /api/monitoring/apk/download
 * Tracked approved APK distribution endpoint.
 * Note: An HTTP download observation does NOT establish physical device installation.
 */
router.get('/apk/download', telemetryRateLimiter, async (req: Request, res: Response): Promise<void> => {
  const appVersion = typeof req.query.appVersion === 'string' ? req.query.appVersion : '1.0.5';
  const osVersion = typeof req.query.osVersion === 'string' ? req.query.osVersion : undefined;
  const signedAttributionToken =
    req.header('x-practice-attribution-token') ||
    (typeof req.query.attributionToken === 'string' ? req.query.attributionToken : null);
  const practiceId = await verifyPracticeAttributionToken(signedAttributionToken);

  await recordUsageEvent({
    surface: 'ANDROID_APP',
    eventType: 'APK_DOWNLOAD',
    practiceId,
    appVersion,
    osVersion,
    metadata: {
      downloadDoesNotProveInstall: true,
    },
  });

  if (req.query.redirect === 'true') {
    res.redirect(302, APPROVED_ANDROID_APK_URL);
    return;
  }

  res.json({
    tracked: true,
    artifactUrl: APPROVED_ANDROID_APK_URL,
    packageId: 'in.panumirge.aarogyadamu',
    version: appVersion,
    semanticsNote: 'Download tracked; download does not establish installation.',
  });
});

/**
 * GET /api/monitoring/summary
 * Owner-only aggregated usage dashboard endpoint (Doctor, Patient, Android).
 * Protected strictly by existing Practice OWNER RBAC + PostgreSQL RLS.
 */
router.get(
  '/summary',
  requireAuth,
  resolvePracticeContext,
  requirePracticeMembership,
  requirePracticeRole(['OWNER']),
  async (req: TenantRequest, res: Response): Promise<void> => {
    const parsed = UsageMonitoringSummaryQuerySchema.safeParse(req.query);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid date range or filter.', issues: parsed.error.issues });
      return;
    }

    const now = new Date();
    const defaultStart = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
    const startDate = parsed.data.startDate ? new Date(parsed.data.startDate) : defaultStart;
    const endDate = parsed.data.endDate ? new Date(parsed.data.endDate) : now;

    if (startDate > endDate) {
      res.status(400).json({ error: 'startDate must not be after endDate.' });
      return;
    }

    const summary = await getUsageMonitoringSummary({
      practiceId: req.practiceId!,
      startDate,
      endDate,
      surface: parsed.data.surface,
    });

    res.json({
      ...summary,
      practiceAttributionToken: signPracticeAttributionToken(req.practiceId!),
    });
  },
);

/**
 * GET /api/monitoring/export
 * Owner-only CSV / JSON export of aggregated non-PHI usage metrics.
 */
router.get(
  '/export',
  requireAuth,
  resolvePracticeContext,
  requirePracticeMembership,
  requirePracticeRole(['OWNER']),
  async (req: TenantRequest, res: Response): Promise<void> => {
    const parsed = UsageMonitoringSummaryQuerySchema.safeParse(req.query);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid export query parameters.' });
      return;
    }

    const now = new Date();
    const startDate = parsed.data.startDate
      ? new Date(parsed.data.startDate)
      : new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
    const endDate = parsed.data.endDate ? new Date(parsed.data.endDate) : now;

    if (startDate > endDate) {
      res.status(400).json({ error: 'startDate must not be after endDate.' });
      return;
    }

    const summary = await getUsageMonitoringSummary({
      practiceId: req.practiceId!,
      startDate,
      endDate,
      surface: parsed.data.surface,
    });

    const format = req.query.format === 'json' ? 'json' : 'csv';
    if (format === 'json') {
      res.setHeader('Content-Disposition', 'attachment; filename="aarogyadamu-usage-report.json"');
      res.json({
      ...summary,
      practiceAttributionToken: signPracticeAttributionToken(req.practiceId!),
    });
      return;
    }

    const csv = formatUsageSummaryCsv(summary);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="aarogyadamu-usage-report.csv"');
    res.send(csv);
  },
);

export default router;

