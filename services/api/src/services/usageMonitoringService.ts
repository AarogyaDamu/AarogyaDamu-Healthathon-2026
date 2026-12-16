import crypto from 'node:crypto';
import type {
  DeviceVersionMetric,
  LoginTrendPoint,
  MonitoringEventType,
  MonitoringSurface,
  UsageEventIngestInput,
  UsageMonitoringSummaryResponse,
} from '@aarogyadamu/contracts';
import { prisma } from '../db/prisma';
import { env } from '../config/env';
import { runWithTenantContext } from '../db/tenantContext';
import { safeClinicalLog } from '../audit/clinicalAuditLogger';

const DEFAULT_RETENTION_DAYS = 90;
const recentUsageDedupMap = new Map<string, number>();

function isDuplicateClientEvent(params: {
  surface: string;
  eventType: string;
  sessionId?: string | null;
  devicePseudoId?: string | null;
  actorPseudoId?: string | null;
}): boolean {
  const now = Date.now();
  if (recentUsageDedupMap.size > 2000) {
    for (const [k, expiresAt] of recentUsageDedupMap.entries()) {
      if (expiresAt <= now) recentUsageDedupMap.delete(k);
    }
  }
  const identity = params.devicePseudoId || params.sessionId || params.actorPseudoId;
  if (!identity) return false;

  // Never double-count FIRST_OPEN for the same pseudonymous device within a server lifecycle
  if (params.eventType === 'FIRST_OPEN' && params.devicePseudoId) {
    const key = `first_open:${params.surface}:${params.devicePseudoId}`;
    if (recentUsageDedupMap.has(key)) return true;
    recentUsageDedupMap.set(key, now + 365 * 86_400_000);
    return false;
  }

  // Coalesce rapid client retries for idempotent open/visit telemetry (5-second window)
  if (
    params.eventType === 'PORTAL_VISIT' ||
    params.eventType === 'APP_OPEN' ||
    params.eventType === 'STARTUP_TIMING'
  ) {
    const key = `burst:${params.surface}:${params.eventType}:${identity}`;
    const existingExpiry = recentUsageDedupMap.get(key);
    if (existingExpiry && existingExpiry > now) return true;
    recentUsageDedupMap.set(key, now + 5000);
  }
  return false;
}

export interface RecordUsageEventParams {
  surface: MonitoringSurface;
  eventType: MonitoringEventType;
  userId?: string | null;
  practiceId?: string | null;
  sessionId?: string | null;
  devicePseudoId?: string | null;
  appVersion?: string | null;
  osVersion?: string | null;
  durationMs?: number | null;
  success?: boolean;
  errorCategory?: string | null;
  metadata?: Record<string, string | number | boolean | null>;
  occurredAt?: Date;
}

export function hashActorPseudoId(userId?: string | null): string | null {
  if (!userId || !userId.trim()) return null;
  const secret =
    process.env.RLS_CONTEXT_SECRET ||
    env.RLS_CONTEXT_SECRET ||
    env.JWT_SECRET ||
    'aarogya-monitoring-pseudo-salt';
  return crypto
    .createHmac('sha256', secret)
    .update(`actor:${userId.trim()}`)
    .digest('hex')
    .slice(0, 24);
}

export function sanitizeDevicePseudoId(raw?: string | null): string | null {
  if (!raw || !raw.trim()) return null;
  const trimmed = raw.trim();
  if (/^[A-Za-z0-9._-]{6,64}$/.test(trimmed)) {
    return trimmed;
  }
  return crypto.createHash('sha256').update(trimmed).digest('hex').slice(0, 24);
}

export async function resolveUserPracticeId(userId?: string | null): Promise<string | null> {
  if (!userId || !userId.trim()) return null;
  try {
    return await runWithTenantContext(
      { isSystemWorker: true, workerScope: 'ANALYTICS_WORKER' },
      async () => {
        const directMembership = await prisma.practiceMembership?.findFirst?.({
          where: { userId: userId.trim(), isActive: true },
          select: { practiceId: true },
          orderBy: { createdAt: 'asc' },
        });
        if (directMembership?.practiceId) {
          return directMembership.practiceId;
        }
        const assignment = await prisma.doctorPatientAssignment?.findFirst?.({
          where: { patientId: userId.trim(), status: 'ACTIVE' },
          select: { doctorId: true },
          orderBy: { createdAt: 'asc' },
        });
        if (!assignment?.doctorId) return null;
        const doctorMembership = await prisma.practiceMembership?.findFirst?.({
          where: { userId: assignment.doctorId, isActive: true },
          select: { practiceId: true },
          orderBy: { createdAt: 'asc' },
        });
        return doctorMembership?.practiceId || null;
      },
    );
  } catch {
    return null;
  }
}

const ATTRIBUTION_TOKEN_TTL_MS = 30 * 24 * 60 * 60 * 1000;

function getAttributionSigningKey(): string {
  return (
    process.env.RLS_CONTEXT_SECRET ||
    env.RLS_CONTEXT_SECRET ||
    env.DOCTOR_INVITATION_SECRET ||
    env.JWT_SECRET
  );
}

export function signPracticeAttributionToken(
  practiceId: string,
  ttlMs: number = ATTRIBUTION_TOKEN_TTL_MS,
): string {
  const exp = Date.now() + ttlMs;
  const payload = Buffer.from(
    JSON.stringify({ pid: practiceId, scope: 'USAGE_ATTRIBUTION', exp }),
    'utf8',
  ).toString('base64url');
  const sig = crypto
    .createHmac('sha256', getAttributionSigningKey())
    .update(payload)
    .digest('base64url');
  return `v1.${payload}.${sig}`;
}

export async function verifyPracticeAttributionToken(
  rawToken?: string | null,
): Promise<string | null> {
  if (!rawToken || typeof rawToken !== 'string') return null;
  const parts = rawToken.trim().split('.');
  if (parts.length !== 3 || parts[0] !== 'v1') return null;
  const [, payloadB64, providedSig] = parts;
  if (!payloadB64 || !providedSig) return null;

  try {
    const expectedSig = crypto
      .createHmac('sha256', getAttributionSigningKey())
      .update(payloadB64)
      .digest('base64url');
    const a = Buffer.from(providedSig, 'utf8');
    const b = Buffer.from(expectedSig, 'utf8');
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      return null;
    }

    const decoded = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8')) as {
      pid?: string;
      scope?: string;
      exp?: number;
    };
    if (
      decoded.scope !== 'USAGE_ATTRIBUTION' ||
      typeof decoded.pid !== 'string' ||
      decoded.pid.length === 0 ||
      decoded.pid.length > 64 ||
      typeof decoded.exp !== 'number' ||
      decoded.exp <= Date.now()
    ) {
      return null;
    }

    const practice = await runWithTenantContext(
      { isSystemWorker: true, workerScope: 'ANALYTICS_WORKER' },
      async () =>
        prisma.practice?.findUnique?.({
          where: { id: decoded.pid! },
          select: { id: true },
        }),
    );
    return practice?.id || null;
  } catch {
    return null;
  }
}

export async function purgeExpiredUsageEvents(now: Date = new Date()): Promise<number> {
  try {
    const result = await runWithTenantContext(
      { isSystemWorker: true, workerScope: 'ANALYTICS_WORKER' },
      async () =>
        prisma.usageAnalyticsEvent.deleteMany({
          where: { retainUntil: { lt: now } },
        }),
    );
    return result.count;
  } catch {
    return 0;
  }
}

export async function recordUsageEvent(params: RecordUsageEventParams): Promise<void> {
  try {
    const analyticsModel = (prisma as any)?.usageAnalyticsEvent;
    if (!analyticsModel || typeof analyticsModel.create !== 'function') {
      return;
    }

    const occurredAt = params.occurredAt || new Date();
    const retainUntil = new Date(occurredAt.getTime() + DEFAULT_RETENTION_DAYS * 86_400_000);
    const actorPseudoId = hashActorPseudoId(params.userId);
    const devicePseudoId = sanitizeDevicePseudoId(params.devicePseudoId);
    const resolvedPracticeId =
      params.practiceId || (params.userId ? await resolveUserPracticeId(params.userId) : null);

    const metadataJson =
      params.metadata && Object.keys(params.metadata).length > 0
        ? JSON.stringify(params.metadata).slice(0, 1024)
        : null;

    await runWithTenantContext(
      {
        isSystemWorker: true,
        workerScope: 'ANALYTICS_WORKER',
        practiceId: resolvedPracticeId || undefined,
      },
      async () => {
        await analyticsModel.create({
          data: {
            practiceId: resolvedPracticeId || null,
            actorPseudoId,
            surface: params.surface,
            eventType: params.eventType,
            sessionId: params.sessionId || null,
            devicePseudoId,
            appVersion: params.appVersion ? params.appVersion.slice(0, 32) : null,
            osVersion: params.osVersion ? params.osVersion.slice(0, 64) : null,
            durationMs:
              typeof params.durationMs === 'number' && Number.isFinite(params.durationMs)
                ? Math.max(0, Math.min(86_400_000, Math.round(params.durationMs)))
                : null,
            success: params.success !== false,
            errorCategory: params.errorCategory ? params.errorCategory.slice(0, 80) : null,
            metadataJson,
            occurredAt,
            retainUntil,
          },
        });
      },
    );
  } catch (err: any) {
    // Non-blocking telemetry: never fail clinical workflows or unit tests if analytics is unavailable
    if (process.env.NODE_ENV !== 'test') {
      safeClinicalLog('warn', 'Usage analytics persistence skipped', {
        eventType: params.eventType,
        surface: params.surface,
        reason: err?.code || 'WRITE_ERROR',
      });
    }
  }
}

export async function recordClientIngestedUsageEvent(params: {
  input: UsageEventIngestInput;
  userId?: string | null;
  practiceId?: string | null;
}): Promise<{ accepted: boolean; deduplicated: boolean }> {
  const { input, userId, practiceId } = params;
  const actorPseudoId = hashActorPseudoId(userId);
  const devicePseudoId = sanitizeDevicePseudoId(input.devicePseudoId);
  if (
    isDuplicateClientEvent({
      surface: input.surface,
      eventType: input.eventType,
      sessionId: input.sessionId,
      devicePseudoId,
      actorPseudoId,
    })
  ) {
    return { accepted: true, deduplicated: true };
  }
  await recordUsageEvent({
    surface: input.surface,
    eventType: input.eventType,
    userId,
    practiceId,
    sessionId: input.sessionId,
    devicePseudoId,
    appVersion: input.appVersion,
    osVersion: input.osVersion,
    durationMs: input.durationMs,
    success: input.success,
    errorCategory: input.errorCategory,
    metadata: input.metadata,
  });
  return { accepted: true, deduplicated: false };
}

function buildLoginTrend(
  events: Array<{ occurredAt: Date; eventType: string; success: boolean }>,
  startDate: Date,
  endDate: Date,
): LoginTrendPoint[] {
  const buckets = new Map<string, { successCount: number; failureCount: number }>();

  const cursor = new Date(Date.UTC(startDate.getUTCFullYear(), startDate.getUTCMonth(), startDate.getUTCDate()));
  const endDay = new Date(Date.UTC(endDate.getUTCFullYear(), endDate.getUTCMonth(), endDate.getUTCDate()));
  let guard = 0;
  while (cursor <= endDay && guard < 90) {
    buckets.set(cursor.toISOString().slice(0, 10), { successCount: 0, failureCount: 0 });
    cursor.setUTCDate(cursor.getUTCDate() + 1);
    guard++;
  }

  for (const ev of events) {
    if (ev.eventType !== 'LOGIN_SUCCESS' && ev.eventType !== 'LOGIN_FAILED') continue;
    const day = ev.occurredAt.toISOString().slice(0, 10);
    const entry = buckets.get(day) || { successCount: 0, failureCount: 0 };
    if (ev.eventType === 'LOGIN_SUCCESS' && ev.success) {
      entry.successCount++;
    } else {
      entry.failureCount++;
    }
    buckets.set(day, entry);
  }

  return Array.from(buckets.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([date, counts]) => ({ date, ...counts }));
}

function computeAvgAndP95(values: number[]): { avg: number | null; p95: number | null } {
  if (values.length === 0) return { avg: null, p95: null };
  const sorted = [...values].sort((a, b) => a - b);
  const sum = sorted.reduce((acc, v) => acc + v, 0);
  const avg = Math.round(sum / sorted.length);
  const p95Index = Math.min(sorted.length - 1, Math.floor(0.95 * (sorted.length - 1)));
  return { avg, p95: sorted[p95Index] };
}

export async function getUsageMonitoringSummary(params: {
  practiceId: string;
  startDate: Date;
  endDate: Date;
  surface?: MonitoringSurface;
  excludeSynthetic?: boolean;
}): Promise<UsageMonitoringSummaryResponse> {
  const { practiceId, startDate, endDate, surface } = params;
  const now = new Date();
  const shouldExcludeSynthetic = params.excludeSynthetic ?? env.APP_ENV === 'production';
  const oneDayAgo = new Date(endDate.getTime() - 24 * 60 * 60 * 1000);
  const thirtyDaysAgo = new Date(endDate.getTime() - 30 * 24 * 60 * 60 * 1000);

  // Query UsageAnalyticsEvent strictly under the authenticated OWNER caller context (RLS-enforced!)
  const events = await prisma.usageAnalyticsEvent.findMany({
    where: {
      practiceId,
      ...(surface ? { surface } : {}),
      occurredAt: {
        gte: startDate,
        lte: endDate,
      },
    },
    orderBy: { occurredAt: 'desc' },
    take: 10000,
  });

  // Fetch non-PHI integer user/assignment counts strictly scoped to practiceId
  const practiceMembers = await prisma.practiceMembership.findMany({
    where: {
      practiceId,
      isActive: true,
      user: {
        isActive: true,
        ...(shouldExcludeSynthetic ? { isSyntheticDemo: false } : {}),
      },
    },
    select: {
      userId: true,
      user: { select: { isClinician: true, isSyntheticDemo: true } },
    },
  });

  const clinicianMembers = practiceMembers.filter((m) => m.user.isClinician);
  const clinicianIds = clinicianMembers.map((m) => m.userId);
  const registeredDoctors = clinicianIds.length;

  const activeAssignments =
    clinicianIds.length > 0
      ? await prisma.doctorPatientAssignment.findMany({
          where: {
            doctorId: { in: clinicianIds },
            status: 'ACTIVE',
            patient: {
              isActive: true,
              ...(shouldExcludeSynthetic ? { isSyntheticDemo: false } : {}),
            },
          },
          select: { patientId: true },
        })
      : [];

  const assignedPatientIds = Array.from(new Set(activeAssignments.map((a) => a.patientId)));
  const assignedPatientCount = activeAssignments.length;
  const registeredPatients = assignedPatientIds.length;

  // Count active non-revoked, unexpired AuthSessions strictly scoped to this clinic under SESSION_WORKER
  const [doctorActiveSessions, patientActiveSessions] = await runWithTenantContext(
    { isSystemWorker: true, workerScope: 'SESSION_WORKER' },
    async () =>
      Promise.all([
        clinicianIds.length > 0
          ? prisma.authSession.count({
              where: {
                revokedAt: null,
                expiresAt: { gt: now },
                user: {
                  id: { in: clinicianIds },
                  isClinician: true,
                  isActive: true,
                  ...(shouldExcludeSynthetic ? { isSyntheticDemo: false } : {}),
                },
              },
            })
          : Promise.resolve(0),
        assignedPatientIds.length > 0
          ? prisma.authSession.count({
              where: {
                revokedAt: null,
                expiresAt: { gt: now },
                user: {
                  id: { in: assignedPatientIds },
                  isClinician: false,
                  isActive: true,
                  ...(shouldExcludeSynthetic ? { isSyntheticDemo: false } : {}),
                },
              },
            })
          : Promise.resolve(0),
      ]),
  );

  // Also fetch 30-day Android events anchored to endDate so MAD & version breakdown remain accurate
  const androidEvents =
    startDate <= thirtyDaysAgo && (!surface || surface === 'ANDROID_APP')
      ? events.filter((e) => e.surface === 'ANDROID_APP')
      : surface && surface !== 'ANDROID_APP'
        ? []
        : await prisma.usageAnalyticsEvent.findMany({
            where: {
              practiceId,
              surface: 'ANDROID_APP',
              occurredAt: { gte: thirtyDaysAgo, lte: endDate },
            },
            orderBy: { occurredAt: 'desc' },
            take: 10000,
          });

  const doctorEvents = events.filter((e) => e.surface === 'DOCTOR_PORTAL');
  const patientPortalEvents = events.filter(
    (e) => e.surface === 'PATIENT_PORTAL' || e.surface === 'ANDROID_APP',
  );
  const windowAndroidEvents = events.filter((e) => e.surface === 'ANDROID_APP');

  const countByType = (list: typeof events, eventType: MonitoringEventType): number =>
    list.filter((e) => e.eventType === eventType).length;

  const doctorLogouts = doctorEvents.filter((e) => e.eventType === 'LOGOUT');
  const doctorDurations = doctorLogouts
    .map((e) => e.durationMs)
    .filter((d): d is number => typeof d === 'number' && d >= 0);
  const lastDoctorLogin = doctorEvents.find((e) => e.eventType === 'LOGIN_SUCCESS' && e.success);

  const patientLogouts = patientPortalEvents.filter((e) => e.eventType === 'LOGOUT');
  const patientDurations = patientLogouts
    .map((e) => e.durationMs)
    .filter((d): d is number => typeof d === 'number' && d >= 0);
  const lastPatientActivity = patientPortalEvents[0] || null;

  // Android aggregations
  const dauDevices = new Set<string>();
  const mauDevices = new Set<string>();
  const versionMap = new Map<string, { appVersion: string; osVersion: string; count: number; devices: Set<string> }>();

  for (const ev of androidEvents) {
    if (ev.devicePseudoId) {
      if (ev.occurredAt >= oneDayAgo) dauDevices.add(ev.devicePseudoId);
      if (ev.occurredAt >= thirtyDaysAgo) mauDevices.add(ev.devicePseudoId);
    }
  }

  for (const ev of windowAndroidEvents) {
    if (ev.appVersion || ev.osVersion) {
      const appVersion = ev.appVersion || 'unknown';
      const osVersion = ev.osVersion || 'unknown';
      const key = `${appVersion}||${osVersion}`;
      const bucket = versionMap.get(key) || {
        appVersion,
        osVersion,
        count: 0,
        devices: new Set<string>(),
      };
      bucket.count++;
      if (ev.devicePseudoId) bucket.devices.add(ev.devicePseudoId);
      versionMap.set(key, bucket);
    }
  }

  const versionDistribution: DeviceVersionMetric[] = Array.from(versionMap.values()).map((b) => ({
    appVersion: b.appVersion,
    osVersion: b.osVersion,
    eventCount: b.count,
    uniqueDevices: b.devices.size,
  }));

  const crashEvents = windowAndroidEvents.filter((e) => e.eventType === 'ANDROID_CRASH');
  const crashBucket = new Map<string, number>();
  for (const c of crashEvents) {
    const cat = c.errorCategory || 'UNCLASSIFIED_CRASH';
    crashBucket.set(cat, (crashBucket.get(cat) || 0) + 1);
  }

  const startupTimings = windowAndroidEvents
    .filter((e) => e.eventType === 'STARTUP_TIMING' && typeof e.durationMs === 'number')
    .map((e) => e.durationMs as number);
  const loginLatencies = windowAndroidEvents
    .filter(
      (e) =>
        (e.eventType === 'LOGIN_LATENCY' || e.eventType === 'LOGIN_SUCCESS') &&
        typeof e.durationMs === 'number',
    )
    .map((e) => e.durationMs as number);

  const startupStats = computeAvgAndP95(startupTimings);
  const loginStats = computeAvgAndP95(loginLatencies);
  const lastSync = windowAndroidEvents.find((e) => e.eventType === 'SYNC_SUCCESS');

  return {
    window: {
      startDate: startDate.toISOString(),
      endDate: endDate.toISOString(),
    },
    practiceId,
    doctorUsage: {
      registeredDoctors,
      portalVisits: countByType(doctorEvents, 'PORTAL_VISIT'),
      successfulLogins: doctorEvents.filter((e) => e.eventType === 'LOGIN_SUCCESS' && e.success).length,
      failedLogins: countByType(doctorEvents, 'LOGIN_FAILED'),
      lastSuccessfulLoginAt: lastDoctorLogin ? lastDoctorLogin.occurredAt.toISOString() : null,
      activeTokenSessions: doctorActiveSessions,
      assignedPatientCount,
      patientRecordsOpened: countByType(doctorEvents, 'PATIENT_RECORD_OPENED'),
      reportsUploaded: countByType(doctorEvents, 'REPORT_UPLOADED'),
      reportsReviewed: countByType(doctorEvents, 'REPORT_REVIEWED'),
      doctorNotesCreated: countByType(doctorEvents, 'DOCTOR_NOTE_CREATED'),
      logoutCount: doctorLogouts.length,
      avgSessionDurationMs: computeAvgAndP95(doctorDurations).avg,
      loginTrend: buildLoginTrend(doctorEvents, startDate, endDate),
    },
    patientUsage: {
      registeredPatients,
      portalOpens:
        countByType(patientPortalEvents, 'PORTAL_VISIT') +
        countByType(patientPortalEvents, 'APP_OPEN'),
      successfulLogins: patientPortalEvents.filter((e) => e.eventType === 'LOGIN_SUCCESS' && e.success).length,
      failedLogins: countByType(patientPortalEvents, 'LOGIN_FAILED'),
      lastActiveAt: lastPatientActivity ? lastPatientActivity.occurredAt.toISOString() : null,
      activeTokenSessions: patientActiveSessions,
      healthDashboardOpens: countByType(patientPortalEvents, 'DASHBOARD_OPENED'),
      medicalReportsViewed: countByType(patientPortalEvents, 'REPORT_VIEWED'),
      reportsDownloaded: countByType(patientPortalEvents, 'REPORT_DOWNLOADED'),
      healthObservationsAdded: countByType(patientPortalEvents, 'OBSERVATION_ADDED'),
      medicinesInventoryAccesses: countByType(patientPortalEvents, 'MEDICINES_ACCESSED'),
      logoutCount: patientLogouts.length,
      avgSessionDurationMs: computeAvgAndP95(patientDurations).avg,
      loginTrend: buildLoginTrend(patientPortalEvents, startDate, endDate),
    },
    androidUsage: {
      apkDownloads: events.filter((e) => e.eventType === 'APK_DOWNLOAD').length,
      firstOpenObservations: windowAndroidEvents.filter((e) => e.eventType === 'FIRST_OPEN').length,
      dailyActiveDevices: dauDevices.size,
      monthlyActiveDevices: mauDevices.size,
      crashes: crashEvents.length,
      crashCategories: Array.from(crashBucket.entries()).map(([category, count]) => ({
        category,
        count,
      })),
      avgStartupTimeMs: startupStats.avg,
      p95StartupTimeMs: startupStats.p95,
      avgLoginLatencyMs: loginStats.avg,
      p95LoginLatencyMs: loginStats.p95,
      lastSuccessfulSyncAt: lastSync ? lastSync.occurredAt.toISOString() : null,
      versionDistribution,
    },
    semanticsNotes: [
      'APK download counts represent tracked downloads from the approved endpoint and do NOT prove device installation.',
      'First-open counts observe initial app launch telemetry only and do NOT guarantee persistent installation.',
      'Active token sessions count unrevoked, unexpired AuthSessions and do NOT prove an actively interacting person.',
      'A session represents an authentication lifecycle, which is distinct from daily/monthly active pseudonymous devices.',
      'Zero patient clinical values, diagnoses, notes, or PII are stored in usage analytics.',
    ],
    generatedAt: now.toISOString(),
  };
}

export function formatUsageSummaryCsv(summary: UsageMonitoringSummaryResponse): string {
  const rows: Array<[string, string, string | number]> = [
    ['Window', 'startDate', summary.window.startDate],
    ['Window', 'endDate', summary.window.endDate],
    ['DoctorUsage', 'registeredDoctors', summary.doctorUsage.registeredDoctors],
    ['DoctorUsage', 'portalVisits', summary.doctorUsage.portalVisits],
    ['DoctorUsage', 'successfulLogins', summary.doctorUsage.successfulLogins],
    ['DoctorUsage', 'failedLogins', summary.doctorUsage.failedLogins],
    ['DoctorUsage', 'lastSuccessfulLoginAt', summary.doctorUsage.lastSuccessfulLoginAt || ''],
    ['DoctorUsage', 'activeTokenSessions', summary.doctorUsage.activeTokenSessions],
    ['DoctorUsage', 'assignedPatientCount', summary.doctorUsage.assignedPatientCount],
    ['DoctorUsage', 'patientRecordsOpened', summary.doctorUsage.patientRecordsOpened],
    ['DoctorUsage', 'reportsUploaded', summary.doctorUsage.reportsUploaded],
    ['DoctorUsage', 'reportsReviewed', summary.doctorUsage.reportsReviewed],
    ['DoctorUsage', 'doctorNotesCreated', summary.doctorUsage.doctorNotesCreated],
    ['DoctorUsage', 'logoutCount', summary.doctorUsage.logoutCount],
    ['DoctorUsage', 'avgSessionDurationMs', summary.doctorUsage.avgSessionDurationMs ?? ''],
    ['PatientUsage', 'registeredPatients', summary.patientUsage.registeredPatients],
    ['PatientUsage', 'portalOpens', summary.patientUsage.portalOpens],
    ['PatientUsage', 'successfulLogins', summary.patientUsage.successfulLogins],
    ['PatientUsage', 'failedLogins', summary.patientUsage.failedLogins],
    ['PatientUsage', 'lastActiveAt', summary.patientUsage.lastActiveAt || ''],
    ['PatientUsage', 'activeTokenSessions', summary.patientUsage.activeTokenSessions],
    ['PatientUsage', 'healthDashboardOpens', summary.patientUsage.healthDashboardOpens],
    ['PatientUsage', 'medicalReportsViewed', summary.patientUsage.medicalReportsViewed],
    ['PatientUsage', 'reportsDownloaded', summary.patientUsage.reportsDownloaded],
    ['PatientUsage', 'healthObservationsAdded', summary.patientUsage.healthObservationsAdded],
    ['PatientUsage', 'medicinesInventoryAccesses', summary.patientUsage.medicinesInventoryAccesses],
    ['PatientUsage', 'logoutCount', summary.patientUsage.logoutCount],
    ['PatientUsage', 'avgSessionDurationMs', summary.patientUsage.avgSessionDurationMs ?? ''],
    ['AndroidUsage', 'apkDownloads', summary.androidUsage.apkDownloads],
    ['AndroidUsage', 'firstOpenObservations', summary.androidUsage.firstOpenObservations],
    ['AndroidUsage', 'dailyActiveDevices', summary.androidUsage.dailyActiveDevices],
    ['AndroidUsage', 'monthlyActiveDevices', summary.androidUsage.monthlyActiveDevices],
    ['AndroidUsage', 'crashes', summary.androidUsage.crashes],
    ['AndroidUsage', 'avgStartupTimeMs', summary.androidUsage.avgStartupTimeMs ?? ''],
    ['AndroidUsage', 'p95StartupTimeMs', summary.androidUsage.p95StartupTimeMs ?? ''],
    ['AndroidUsage', 'avgLoginLatencyMs', summary.androidUsage.avgLoginLatencyMs ?? ''],
    ['AndroidUsage', 'p95LoginLatencyMs', summary.androidUsage.p95LoginLatencyMs ?? ''],
    ['AndroidUsage', 'lastSuccessfulSyncAt', summary.androidUsage.lastSuccessfulSyncAt || ''],
    ...summary.doctorUsage.loginTrend.map<[string, string, string | number]>((t) => [
      'DoctorLoginTrend',
      t.date,
      `success:${t.successCount};failed:${t.failureCount}`,
    ]),
    ...summary.patientUsage.loginTrend.map<[string, string, string | number]>((t) => [
      'PatientLoginTrend',
      t.date,
      `success:${t.successCount};failed:${t.failureCount}`,
    ]),
    ...summary.androidUsage.crashCategories.map<[string, string, string | number]>((c) => [
      'AndroidCrashCategory',
      c.category,
      c.count,
    ]),
    ...summary.androidUsage.versionDistribution.map<[string, string, string | number]>((v) => [
      'AndroidVersionDistribution',
      `${v.appVersion}|${v.osVersion}`,
      `events:${v.eventCount};devices:${v.uniqueDevices}`,
    ]),
  ];

  const escapeCsv = (val: string | number): string => {
    const s = String(val);
    if (/[",\r\n]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
    return s;
  };

  return ['section,metric,value', ...rows.map((r) => r.map(escapeCsv).join(','))].join('\n');
}

