import { z } from 'zod';

export const MonitoringSurfaceEnum = z.enum([
  'DOCTOR_PORTAL',
  'PATIENT_PORTAL',
  'ANDROID_APP',
  'API',
]);
export type MonitoringSurface = z.infer<typeof MonitoringSurfaceEnum>;

export const MonitoringEventTypeEnum = z.enum([
  'PORTAL_VISIT',
  'LOGIN_SUCCESS',
  'LOGIN_FAILED',
  'LOGOUT',
  'PATIENT_RECORD_OPENED',
  'REPORT_UPLOADED',
  'REPORT_REVIEWED',
  'DOCTOR_NOTE_CREATED',
  'DASHBOARD_OPENED',
  'REPORT_VIEWED',
  'REPORT_DOWNLOADED',
  'OBSERVATION_ADDED',
  'MEDICINES_ACCESSED',
  'APK_DOWNLOAD',
  'FIRST_OPEN',
  'APP_OPEN',
  'ANDROID_CRASH',
  'STARTUP_TIMING',
  'LOGIN_LATENCY',
  'SYNC_SUCCESS',
]);
export type MonitoringEventType = z.infer<typeof MonitoringEventTypeEnum>;

const FORBIDDEN_PHI_KEYS = new Set([
  'password',
  'passwordhash',
  'token',
  'refreshtoken',
  'jwt',
  'secret',
  'email',
  'fullname',
  'name',
  'phone',
  'phonenumber',
  'diagnosis',
  'notes',
  'approvednotetext',
  'structurednote',
  'extracteddata',
  'rawocrtext',
  'glucose',
  'numericvalue',
  'medication',
  'medicinename',
  'dosage',
  'symptoms',
]);

export const UsageEventIngestSchema = z
  .object({
    surface: MonitoringSurfaceEnum,
    eventType: MonitoringEventTypeEnum,
    sessionId: z.string().trim().min(4).max(128).optional(),
    devicePseudoId: z.string().trim().min(6).max(128).optional(),
    appVersion: z.string().trim().min(1).max(32).optional(),
    osVersion: z.string().trim().min(1).max(64).optional(),
    durationMs: z.number().int().min(0).max(86_400_000).optional(),
    success: z.boolean().optional().default(true),
    errorCategory: z.string().trim().min(1).max(80).optional(),
    metadata: z
      .record(z.string().max(48), z.union([z.string().max(120), z.number(), z.boolean(), z.null()]))
      .optional()
      .superRefine((meta, ctx) => {
        if (!meta) return;
        for (const key of Object.keys(meta)) {
          if (FORBIDDEN_PHI_KEYS.has(key.toLowerCase())) {
            ctx.addIssue({
              code: 'custom',
              path: [key],
              message: `Clinical or PII field '${key}' is prohibited in usage analytics.`,
            });
          }
        }
      }),
  })
  .strict();
export type UsageEventIngestInput = z.input<typeof UsageEventIngestSchema>;

export const UsageMonitoringSummaryQuerySchema = z.object({
  startDate: z.string().datetime().optional(),
  endDate: z.string().datetime().optional(),
  surface: MonitoringSurfaceEnum.optional(),
});
export type UsageMonitoringSummaryQuery = z.infer<typeof UsageMonitoringSummaryQuerySchema>;

export interface LoginTrendPoint {
  date: string;
  successCount: number;
  failureCount: number;
}

export interface DeviceVersionMetric {
  appVersion: string;
  osVersion: string;
  eventCount: number;
  uniqueDevices: number;
}

export interface UsageMonitoringSummaryResponse {
  window: {
    startDate: string;
    endDate: string;
  };
  practiceId: string;
  doctorUsage: {
    registeredDoctors: number;
    portalVisits: number;
    successfulLogins: number;
    failedLogins: number;
    lastSuccessfulLoginAt: string | null;
    activeTokenSessions: number;
    assignedPatientCount: number;
    patientRecordsOpened: number;
    reportsUploaded: number;
    reportsReviewed: number;
    doctorNotesCreated: number;
    logoutCount: number;
    avgSessionDurationMs: number | null;
    loginTrend: LoginTrendPoint[];
  };
  patientUsage: {
    registeredPatients: number;
    portalOpens: number;
    successfulLogins: number;
    failedLogins: number;
    lastActiveAt: string | null;
    activeTokenSessions: number;
    healthDashboardOpens: number;
    medicalReportsViewed: number;
    reportsDownloaded: number;
    healthObservationsAdded: number;
    medicinesInventoryAccesses: number;
    logoutCount: number;
    avgSessionDurationMs: number | null;
    loginTrend: LoginTrendPoint[];
  };
  androidUsage: {
    apkDownloads: number;
    firstOpenObservations: number;
    dailyActiveDevices: number;
    monthlyActiveDevices: number;
    crashes: number;
    crashCategories: Array<{ category: string; count: number }>;
    avgStartupTimeMs: number | null;
    p95StartupTimeMs: number | null;
    avgLoginLatencyMs: number | null;
    p95LoginLatencyMs: number | null;
    lastSuccessfulSyncAt: string | null;
    versionDistribution: DeviceVersionMetric[];
  };
  semanticsNotes: string[];
  generatedAt: string;
}
