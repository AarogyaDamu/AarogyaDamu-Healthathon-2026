import type {
  AgentProposalsResponse,
  AgentProposalReviewPayload,
  AgentProposalReviewResponse,
  AgentPlanResponse,
  AgentActionResponse,
  DoctorAppointmentItem,
  AppointmentStatus,
  DoctorAvailabilitySlot,
  DoctorScheduleSetting,
  DoctorTimeOffItem,
  JourneyProgressSummary,
  HealthInsight,
  JourneyMilestoneItem,
  CgmDevicesResponse,
  ConnectCgmDevicePayload,
  CgmDeviceMutationResponse,
  CgmReadingsResponse,
  CgmMetricsResponse,
  CgmUploadCsvResponse,
  CgmTimeframe,
  CgmTargetRangeType,
  UsageEventIngestInput,
  UsageMonitoringSummaryResponse,
} from './types';

const viteEnv = (typeof import.meta !== 'undefined' && (import.meta as any).env) || {};
const configuredApiBase = viteEnv.VITE_API_URL?.trim();
if (viteEnv.PROD && (viteEnv.VITE_APP_ENV === 'staging' || viteEnv.VITE_APP_ENV === 'production')) {
  if (!configuredApiBase) {
    throw new Error('Production web builds require VITE_API_URL to be configured.');
  }
  let parsedApiBase: URL;
  try {
    parsedApiBase = new URL(configuredApiBase);
  } catch {
    throw new Error('Production web builds require VITE_API_URL to be a valid HTTPS URL.');
  }
  if (
    parsedApiBase.protocol !== 'https:' ||
    parsedApiBase.username.length > 0 ||
    parsedApiBase.password.length > 0 ||
    ['localhost', '127.0.0.1'].includes(parsedApiBase.hostname.toLowerCase())
  ) {
    throw new Error('Staging and production web builds require a credential-free, reachable HTTPS API URL.');
  }
}
export function resolveApiBaseUrl(rawUrl?: string): string {
  const configured = (rawUrl || viteEnv.VITE_API_URL || '')
    .trim()
    .replace(/\/+$/, '');
  if (!configured) {
    if (viteEnv.PROD) {
      throw new Error('API URL must be configured through VITE_API_URL.');
    }
    return 'https://invalid.local/api';
  }
  return configured.endsWith('/api') ? configured : `${configured}/api`;
}

export const API_BASE = resolveApiBaseUrl(configuredApiBase);
const TOKEN_KEY = 'aarogyadamu_token';
const REFRESH_TOKEN_KEY = 'aarogyadamu_refresh_token';
const TARGET_PATIENT_KEY = 'aarogyadamu_target_patient_id';
const SESSION_ACTIVE_KEY = 'aarogyadamu_session_active';
const CSRF_STORAGE_KEY = 'aarogyadamu_csrf_token';

// Short-lived access token held strictly in memory to resist XSS exfiltration
let inMemoryAccessToken: string | null = null;
let refreshInProgress: Promise<string | null> | null = null;

export const WEB_STANDARD_TIMEOUT_MS = 25000;
export const WEB_AUTH_TIMEOUT_MS = 65000;
export const WEB_LONG_RUNNING_TIMEOUT_MS = 65000;
const WEB_SLOW_REQUEST_NOTICE_MS = 2500;

export class ApiError extends Error {
  public retryAfterSeconds?: number;
  public requestId?: string;

  constructor(
    public status: number,
    message: string,
    public data?: unknown,
    extra: { retryAfterSeconds?: number; requestId?: string } = {}
  ) {
    super(message);
    this.name = 'ApiError';
    this.retryAfterSeconds = extra.retryAfterSeconds;
    this.requestId = extra.requestId;
  }
}

export function extractRetryAfterSeconds(
  headers?: { get?: (name: string) => string | null } | null,
  body?: unknown,
): number | undefined {
  const rec = body && typeof body === 'object' ? (body as Record<string, unknown>) : null;
  if (rec && typeof rec.retryAfterSeconds === 'number' && Number.isFinite(rec.retryAfterSeconds) && rec.retryAfterSeconds > 0) {
    return Math.ceil(rec.retryAfterSeconds);
  }
  const retryAfter = headers?.get?.('Retry-After') || headers?.get?.('retry-after');
  if (retryAfter) {
    const numeric = Number(retryAfter);
    if (Number.isFinite(numeric) && numeric > 0) return Math.ceil(numeric);
    const parsedDate = Date.parse(retryAfter);
    if (!Number.isNaN(parsedDate)) {
      const diff = Math.ceil((parsedDate - Date.now()) / 1000);
      if (diff > 0) return diff;
    }
  }
  const rateLimitReset = headers?.get?.('RateLimit-Reset') || headers?.get?.('ratelimit-reset');
  if (rateLimitReset) {
    const numeric = Number(rateLimitReset);
    if (Number.isFinite(numeric) && numeric > 0) {
      if (numeric > 1_000_000_000) {
        const diff = Math.ceil(numeric - Date.now() / 1000);
        return diff > 0 ? diff : undefined;
      }
      return Math.ceil(numeric);
    }
  }
  return undefined;
}

export function resolveWebRequestTimeoutMs(
  targetPath: string,
  isFormData: boolean,
  explicitTimeoutMs?: number,
): number {
  if (typeof explicitTimeoutMs === 'number' && explicitTimeoutMs > 0) {
    return explicitTimeoutMs;
  }
  if (isFormData || targetPath.includes('/recordings')) {
    return WEB_LONG_RUNNING_TIMEOUT_MS;
  }
  if (
    targetPath.includes('/auth/login') ||
    targetPath.includes('/auth/refresh') ||
    targetPath.includes('/auth/me')
  ) {
    return WEB_AUTH_TIMEOUT_MS;
  }
  return WEB_STANDARD_TIMEOUT_MS;
}

function generateWebRequestId(): string {
  return `dc-web-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}
export function getCsrfToken(): string | null {
  if (typeof document !== 'undefined') {
    const match = document.cookie.match(/(?:^|;\s*)aarogyadamu_csrf_token=([^;]+)/);
    if (match) return decodeURIComponent(match[1]);
  }
  try {
    return sessionStorage.getItem(CSRF_STORAGE_KEY);
  } catch {
    return null;
  }
}

export function hasExistingSession(): boolean {
  if (inMemoryAccessToken) return true;
  if (getAuthToken()) return true;
  if (getStoredRefreshToken()) return true;
  if (getCsrfToken()) return true;
  try {
    return localStorage.getItem(SESSION_ACTIVE_KEY) === 'true';
  } catch {
    return false;
  }
}

// A CSRF token alone can be left behind by an interrupted login. Only a
// previously established session should produce an expiry notice.
function hadConfirmedSession(): boolean {
  if (inMemoryAccessToken || getStoredToken() || getStoredRefreshToken()) return true;
  try {
    return localStorage.getItem(SESSION_ACTIVE_KEY) === 'true';
  } catch {
    return false;
  }
}

export function getAuthToken(): string | null {
  if (inMemoryAccessToken) return inMemoryAccessToken;
  try {
    return localStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
}
export const getStoredToken = getAuthToken;

export function setAuthToken(token: string | null): void {
  inMemoryAccessToken = token;
  try {
    if (!token) {
      localStorage.removeItem(TOKEN_KEY);
      localStorage.removeItem(REFRESH_TOKEN_KEY);
      localStorage.removeItem(SESSION_ACTIVE_KEY);
      sessionStorage.removeItem(CSRF_STORAGE_KEY);
    } else {
      localStorage.setItem(SESSION_ACTIVE_KEY, 'true');
    }
  } catch (err) {
    console.error('Failed to update auth token storage', err);
  }
}
export const setStoredToken = setAuthToken;

export function clearAuthToken(): void {
  inMemoryAccessToken = null;
  if (typeof document !== 'undefined') {
    try {
      document.cookie = 'aarogyadamu_csrf_token=; Max-Age=0; path=/; SameSite=Lax';
    } catch {}
  }
  try {
    localStorage.removeItem(TOKEN_KEY);
    localStorage.removeItem(REFRESH_TOKEN_KEY);
    localStorage.removeItem(SESSION_ACTIVE_KEY);
    sessionStorage.removeItem(CSRF_STORAGE_KEY);
  } catch (err) {
    console.error('Failed to clear authentication token storage', err);
  }
}
export const removeStoredToken = clearAuthToken;

export function getStoredRefreshToken(): string | null {
  try {
    return localStorage.getItem(REFRESH_TOKEN_KEY);
  } catch {
    return null;
  }
}

/**
 * Stores the short-lived access token in memory while ensuring the refresh token
 * is managed via HttpOnly cookies and purged from localStorage.
 */
export function setAuthSession(token: string, _refreshToken?: string, csrfToken?: string): void {
  void _refreshToken;
  inMemoryAccessToken = token;
  try {
    // Purge legacy refresh token from localStorage (migration security enforcement)
    localStorage.removeItem(REFRESH_TOKEN_KEY);
    localStorage.removeItem(TOKEN_KEY);
    localStorage.setItem(SESSION_ACTIVE_KEY, 'true');
    if (csrfToken) {
      sessionStorage.setItem(CSRF_STORAGE_KEY, csrfToken);
    }
  } catch (err) {
    console.error('Failed to update authentication session storage', err);
  }
}

export function getActiveTargetPatientId(): string | null {
  try {
    return localStorage.getItem(TARGET_PATIENT_KEY);
  } catch {
    return null;
  }
}

export function setActiveTargetPatientId(patientId: string | null): void {
  try {
    if (patientId) {
      localStorage.setItem(TARGET_PATIENT_KEY, patientId);
    } else {
      localStorage.removeItem(TARGET_PATIENT_KEY);
    }
  } catch (err) {
    console.error('Failed to update target patient storage', err);
  }
}

export interface WebApiFetchOptions extends RequestInit {
  timeoutMs?: number;
  responseType?: 'json' | 'blob';
  onSlowRequest?: () => void;
}

export async function refreshAccessToken(): Promise<string | null> {
  if (!hasExistingSession()) {
    return null;
  }
  if (refreshInProgress) return refreshInProgress;

  refreshInProgress = (async () => {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), WEB_AUTH_TIMEOUT_MS);
    const csrfToken = getCsrfToken();
    const legacyRefreshToken = getStoredRefreshToken();

    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'X-Aarogyadamu-Environment': viteEnv.VITE_APP_ENV || 'development',
    };
    if (csrfToken) {
      headers['X-CSRF-Token'] = csrfToken;
    }

    let response: Response;
    try {
      response = await fetch(`${API_BASE}/auth/refresh`, {
        method: 'POST',
        headers,
        credentials: 'include',
        body: legacyRefreshToken ? JSON.stringify({ refreshToken: legacyRefreshToken }) : JSON.stringify({}),
        signal: controller.signal,
      });
    } catch (error) {
      // Network failure, offline, or timeout - distinguish from confirmed expired session
      throw error;
    } finally {
      clearTimeout(timeoutId);
    }

    if (response.status === 401) {
      // Confirmed session expired or revoked on server.
      const hadSession = hadConfirmedSession();
      clearAuthToken();
      if (hadSession) {
        window.dispatchEvent(
          new CustomEvent('aarogyadamu:session_expired', {
            detail: { message: 'Your session has expired. Please sign in again.' },
          })
        );
      }
      return null;
    }

    if (response.status === 403) {
      // CSRF rejection is an authentication failure for cookie refresh. A
      // different permission failure must not erase the local session.
      let errorData: { error?: string } | null = null;
      try { errorData = await response.json(); } catch {}
      if (errorData?.error !== 'CSRF validation failed for cookie-based session refresh.') {
        throw new ApiError(403, 'Session refresh was denied by the server.', errorData);
      }
      const hadSession = hadConfirmedSession();
      clearAuthToken();
      if (hadSession) {
        window.dispatchEvent(new CustomEvent('aarogyadamu:session_expired', {
          detail: { message: 'Your session has expired. Please sign in again.' },
        }));
      }
      return null;
    }

    if (response.status === 400) {
      // No refresh token available (initial visit / Incognito / clean state)
      clearAuthToken();
      return null;
    }

    if (!response.ok) {
      // Temporary server error (500, 502, 503, etc.) - do not wipe session
      throw new ApiError(response.status, `Server returned ${response.status} during session refresh.`);
    }

    const csrfHeader = response.headers?.get?.('x-csrf-token') || null;
    const session = await response.json() as { token?: string; refreshToken?: string; csrfToken?: string };
    if (!session.token) {
      clearAuthToken();
      return null;
    }
    const newCsrf = csrfHeader || session.csrfToken;
    setAuthSession(session.token, session.refreshToken, newCsrf);
    return session.token;
  })();

  try {
    return await refreshInProgress;
  } finally {
    refreshInProgress = null;
  }
}

export async function apiFetch<T>(
  endpoint: string,
  options: WebApiFetchOptions = {}
): Promise<T> {
  // If a silent refresh is already in-flight, await its completion before dispatching
  if (refreshInProgress) {
    try {
      await refreshInProgress;
    } catch {
      // Fall through to let request execute or handle 401
    }
  }

  const token = getAuthToken();
  const targetPatientId = getActiveTargetPatientId();
  const csrfToken = getCsrfToken();

  const isFormData = options.body instanceof FormData;
  const requestId =
    ((options.headers as Record<string, string>)?.['X-Request-Id']) || generateWebRequestId();
  const headers: Record<string, string> = {
    ...(isFormData ? {} : { 'Content-Type': 'application/json' }),
    'X-Aarogyadamu-Environment': viteEnv.VITE_APP_ENV || 'development',
    'X-Request-Id': requestId,
    'X-Client-Surface': 'doctor_web',
    ...((options.headers as Record<string, string>) || {}),
  };

  if (token) {
    headers['Authorization'] = `Bearer ${token}`;
  }
  if (targetPatientId && !headers['X-Target-Patient-Id']) {
    headers['X-Target-Patient-Id'] = targetPatientId;
  }
  if (csrfToken && !headers['X-CSRF-Token']) {
    headers['X-CSRF-Token'] = csrfToken;
  }

  const cleanEndpoint = endpoint.startsWith('/') ? endpoint : `/${endpoint}`;
  const normalizedEndpoint = cleanEndpoint.replace(/^\/api(\/|$)/i, '$1');
  const targetPath = normalizedEndpoint.startsWith('/') ? normalizedEndpoint : `/${normalizedEndpoint}`;

  // Use 65s timeout for auth & cold-start paths so free-tier service wakes succeed cleanly
  const timeoutMs = resolveWebRequestTimeoutMs(targetPath, isFormData, options.timeoutMs);

  let controller: AbortController | null = null;
  let timeoutId: ReturnType<typeof setTimeout> | null = null;
  let slowTimerId: ReturnType<typeof setTimeout> | null = null;
  let signal = options.signal;

  if (!signal) {
    controller = new AbortController();
    signal = controller.signal;
    timeoutId = setTimeout(() => {
      controller?.abort();
    }, timeoutMs);
  }

  if (typeof options.onSlowRequest === 'function') {
    slowTimerId = setTimeout(() => {
      options.onSlowRequest?.();
    }, WEB_SLOW_REQUEST_NOTICE_MS);
  }

  let response: Response;
  const { onSlowRequest: _omitSlowCb, timeoutMs: _omitTimeout, responseType: _omitRespType, ...fetchOptions } = options;

  try {
    response = await fetch(`${API_BASE}${targetPath}`, {
      ...fetchOptions,
      credentials: 'include',
      headers,
      signal,
    });
  } catch (error: unknown) {
    if ((error as any)?.name === 'AbortError' || signal?.aborted) {
      throw new ApiError(
        408,
        `Request timed out after ${Math.round(timeoutMs / 1000)} seconds. Please check your connection and try again.`,
        undefined,
        { requestId },
      );
    }
    const errorMsg =
      error instanceof Error ? error.message : 'Unknown network failure';
    window.dispatchEvent(
      new CustomEvent('aarogyadamu:offline', {
        detail: { message: errorMsg },
      })
    );
    throw new ApiError(0, 'Unable to connect to the Diabetes Care server.', undefined, { requestId });
  } finally {
    if (timeoutId) {
      clearTimeout(timeoutId);
    }
    if (slowTimerId) {
      clearTimeout(slowTimerId);
    }
  }

  if (response.status === 401) {
    const isAuthEndpoint = [
      '/auth/login',
      '/auth/refresh',
    ].includes(targetPath);

    const canRefresh = !isAuthEndpoint && hasExistingSession();

    if (canRefresh) {
      let refreshedToken: string | null = null;
      try {
        if (token && inMemoryAccessToken && token !== inMemoryAccessToken) {
          // Token was already refreshed by another concurrent request while this request was in flight
          refreshedToken = inMemoryAccessToken;
        } else {
          refreshedToken = await refreshAccessToken();
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Unknown network failure';
        window.dispatchEvent(new CustomEvent('aarogyadamu:offline', { detail: { message } }));
        throw new ApiError(0, 'Unable to refresh the Diabetes Care session.');
      }

      if (refreshedToken) {
        try {
          response = await fetch(`${API_BASE}${targetPath}`, {
            ...fetchOptions,
            credentials: 'include',
            headers: { ...headers, Authorization: `Bearer ${refreshedToken}` },
            signal,
          });
        } catch (error) {
          const message = error instanceof Error ? error.message : 'Unknown network failure';
          window.dispatchEvent(new CustomEvent('aarogyadamu:offline', { detail: { message } }));
          throw new ApiError(0, 'Unable to connect to the Diabetes Care server.');
        }
      }
    }
  }

  if (response.status === 401) {
    const isAuthEndpoint = [
      '/auth/login',
      '/auth/refresh',
    ].includes(targetPath);

    let errorData: any = null;
    try {
      errorData = await response.json();
    } catch {
      // Body not JSON
    }

    if (isAuthEndpoint) {
      const authErrorMessage =
        (typeof errorData?.error === 'string'
          ? errorData.error
          : typeof errorData?.error?.message === 'string'
            ? errorData.error.message
            : typeof errorData?.message === 'string'
              ? errorData.message
              : 'Invalid email or password.');
      throw new ApiError(401, authErrorMessage, errorData);
    }

    const hadSession = hadConfirmedSession();
    clearAuthToken();
    if (hadSession) {
      window.dispatchEvent(
        new CustomEvent('aarogyadamu:session_expired', {
          detail: { message: 'Your session has expired. Please sign in again.' },
        })
      );
    }
    throw new ApiError(401, 'Your session has expired. Please sign in again.', errorData);
  }

  if (response.status === 403) {
    let errorData: any = null;
    try {
      errorData = await response.json();
    } catch {
      // Body not JSON
    }
    const message =
      (typeof errorData?.error === 'string'
        ? errorData.error
        : typeof errorData?.error?.message === 'string'
          ? errorData.error.message
          : typeof errorData?.message === 'string'
            ? errorData.message
            : 'Access denied for this patient view.');
    window.dispatchEvent(
      new CustomEvent('aarogyadamu:permission_denied', {
        detail: { message },
      })
    );
    throw new ApiError(403, message, errorData);
  }

  if (!response.ok) {
    let errorData: any = null;
    try {
      errorData = await response.json();
    } catch {
      // Body not JSON
    }

    const politeStatusDefaults: Record<number, string> = {
      401: 'Your session has expired. Please sign in again.',
      403: 'You do not have authorization to access or perform this clinical action.',
      404: 'The requested clinical record was not found.',
      429: 'The clinic system is currently busy. Please wait a moment and try again.',
      500: 'A temporary service issue occurred. Please try again shortly.',
    };

    let rawMessage =
      (typeof errorData?.error === 'string'
        ? errorData.error
        : typeof errorData?.error?.message === 'string'
          ? errorData.error.message
          : typeof errorData?.message === 'string'
            ? errorData.message
            : typeof errorData === 'string'
              ? errorData
              : politeStatusDefaults[response.status] || `Unable to complete request (${response.status})`);

    const retryAfterSeconds =
      response.status === 429
        ? extractRetryAfterSeconds(response.headers, errorData)
        : undefined;

    // Soften hard error language while preserving rate-limit wait clarity
    if (response.status === 429) {
      rawMessage = retryAfterSeconds
        ? `Too many attempts. Please wait ${retryAfterSeconds} seconds before trying again.`
        : 'The clinic system is currently busy. Please pause a moment before retrying.';
    } else if (rawMessage.toLowerCase().includes('too many requests') || rawMessage.includes('429')) {
      rawMessage = 'The clinic system is currently busy. Please pause a moment before retrying.';
    } else if (rawMessage.toLowerCase().includes('access denied') || rawMessage.toLowerCase().includes('authorization')) {
      rawMessage = 'Notice: Active authorization is required to perform actions for this patient.';
    } else if (rawMessage.toLowerCase().includes('forbidden') || rawMessage.includes('403')) {
      rawMessage = 'You do not have permission to access this clinical record.';
    }

    throw new ApiError(response.status, rawMessage, errorData, { retryAfterSeconds, requestId });
  }

  if (options.responseType === 'blob') {
    return response.blob() as Promise<T>;
  }
  return response.json();
}

/** Fetches a protected binary such as a private medical report preview. */
export async function apiFetchBlob(endpoint: string, options: WebApiFetchOptions = {}): Promise<Blob> {
  return apiFetch<Blob>(endpoint, { ...options, responseType: 'blob' });
}

/**
 * P0.7.6 Governed Agentic Proposals & Action Client APIs
 */

export async function getAgentProposals(params?: {
  patientId?: string;
  status?: string;
  limit?: number;
}): Promise<AgentProposalsResponse> {
  const query = new URLSearchParams();
  if (params?.patientId) query.set('patientId', params.patientId);
  if (params?.status) query.set('status', params.status);
  if (params?.limit) query.set('limit', String(params.limit));
  const queryString = query.toString();
  return apiFetch<AgentProposalsResponse>(`/agent/proposals${queryString ? `?${queryString}` : ''}`);
}

export async function reviewAgentProposal(
  actionId: string,
  payload: AgentProposalReviewPayload,
  patientId?: string
): Promise<AgentProposalReviewResponse> {
  const headers: Record<string, string> = {};
  if (patientId) {
    headers['X-Target-Patient-Id'] = patientId;
  }
  return apiFetch<AgentProposalReviewResponse>(`/agent/proposals/${actionId}/clinician-review`, {
    method: 'POST',
    headers,
    body: JSON.stringify(payload),
  });
}

export async function getAgentPlan(planId: string): Promise<AgentPlanResponse> {
  return apiFetch<AgentPlanResponse>(`/agent/plans/${planId}`);
}

export async function getAgentAction(actionId: string): Promise<AgentActionResponse> {
  return apiFetch<AgentActionResponse>(`/agent/actions/${actionId}`);
}

/**
 * Phase 4: Doctor Appointment Management & Availability APIs
 */
export async function getDoctorAppointments(params?: {
  status?: string;
  patientId?: string;
  visitType?: string;
  filter?: string;
  date?: string;
}): Promise<{ appointments: DoctorAppointmentItem[] }> {
  const query = new URLSearchParams();
  if (params?.status) query.set('status', params.status);
  if (params?.patientId) query.set('patientId', params.patientId);
  if (params?.visitType) query.set('visitType', params.visitType);
  if (params?.filter) query.set('filter', params.filter);
  if (params?.date) query.set('date', params.date);
  const qs = query.toString();
  return apiFetch<{ appointments: DoctorAppointmentItem[] }>(
    `/coordination/appointments${qs ? `?${qs}` : ''}`
  );
}

export async function updateAppointmentStatus(
  appointmentId: string,
  payload: {
    status: AppointmentStatus;
    rejectionReason?: string;
    cancellationReason?: string;
    newScheduledAt?: string;
    newDurationMinutes?: number;
  }
): Promise<{ appointment: DoctorAppointmentItem }> {
  return apiFetch<{ appointment: DoctorAppointmentItem }>(
    `/coordination/appointments/${encodeURIComponent(appointmentId)}/status`,
    {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }
  );
}

export async function getDoctorAvailability(
  doctorId: string,
  date: string
): Promise<{
  date: string;
  doctorId: string;
  doctorName: string;
  clinicName: string;
  slotDurationMinutes?: number;
  isWorkingDay: boolean;
  message?: string;
  slots: DoctorAvailabilitySlot[];
}> {
  return apiFetch(
    `/coordination/doctors/${encodeURIComponent(doctorId)}/availability?date=${encodeURIComponent(date)}`
  );
}

export async function getDoctorScheduleSettings(): Promise<{
  availabilities: DoctorScheduleSetting[];
  timeOffs: DoctorTimeOffItem[];
}> {
  return apiFetch('/coordination/doctor/availability');
}

export async function updateDoctorScheduleSettings(
  schedules: DoctorScheduleSetting[]
): Promise<{ success: boolean; message: string }> {
  return apiFetch('/coordination/doctor/availability', {
    method: 'PUT',
    body: JSON.stringify({ schedules }),
  });
}

export async function createDoctorTimeOff(payload: {
  startDate: string;
  endDate: string;
  reason?: string;
}): Promise<{ timeOff: DoctorTimeOffItem }> {
  return apiFetch('/coordination/doctor/time-off', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function deleteDoctorTimeOff(
  id: string
): Promise<{ success: boolean; message: string }> {
  return apiFetch(`/coordination/doctor/time-off/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });
}

export async function getQuestionnaireDefinition(): Promise<{
  protocol: string;
  version: string;
  alignment: string;
  disclaimer: string;
  totalQuestions: number;
  questions: any[];
}> {
  return apiFetch('/coordination/questionnaire');
}

// ==========================================
// Phase 7: Health Journey & Progress Insights
// ==========================================

export async function getPatientJourneySummary(
  patientId: string
): Promise<JourneyProgressSummary> {
  return apiFetch(`/journey/summary?patientId=${encodeURIComponent(patientId)}`);
}

export async function getPatientJourneyInsights(
  patientId: string
): Promise<{ patientId: string; totalInsights: number; insights: HealthInsight[] }> {
  return apiFetch(`/journey/insights?patientId=${encodeURIComponent(patientId)}`);
}

export async function getPatientJourneyMilestones(
  patientId: string
): Promise<{ patientId: string; totalMilestones: number; milestones: JourneyMilestoneItem[] }> {
  return apiFetch(`/journey/milestones?patientId=${encodeURIComponent(patientId)}`);
}

// ==========================================
// Commercial Practice & Doctor Platform API
// ==========================================

export async function getCurrentPractice(): Promise<{
  hasPractice: boolean;
  membershipId?: string;
  role?: string;
  practice?: any;
  facilities?: any[];
  activeStaffCount?: number;
  practiceAttributionToken?: string;
}> {
  return apiFetch('/practice/current');
}

export async function onboardPractice(payload: any): Promise<any> {
  return apiFetch('/practice/onboard', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function updatePracticeProfile(payload: any): Promise<any> {
  return apiFetch('/practice/profile', {
    method: 'PUT',
    body: JSON.stringify(payload),
  });
}

export async function getPracticeStaff(): Promise<{ success: boolean; staff: any[] }> {
  return apiFetch('/practice/staff');
}

export async function addPracticeStaff(email: string, role: string = 'RECEPTIONIST'): Promise<any> {
  return apiFetch('/practice/staff', {
    method: 'POST',
    body: JSON.stringify({ email, role }),
  });
}

export async function removePracticeStaff(userId: string): Promise<any> {
  return apiFetch(`/practice/staff/${encodeURIComponent(userId)}`, {
    method: 'DELETE',
  });
}

export async function invitePracticeStaffMember(payload: {
  email: string;
  role: 'DOCTOR' | 'RECEPTIONIST';
  fullName?: string;
}): Promise<{
  success: boolean;
  requiresActivation: boolean;
  activationToken: string | null;
  expiresAt: string | null;
  membership: any;
}> {
  return apiFetch('/practice/staff/invite', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function updatePracticeFacilities(facilities: Array<{
  id: string;
  name: string;
  address?: string;
  city?: string;
  state?: string;
  postalCode?: string;
  phone?: string;
  isPrimary?: boolean;
}>): Promise<{ success: boolean; facilities: any[] }> {
  return apiFetch('/practice/facilities', {
    method: 'PUT',
    body: JSON.stringify({ facilities }),
  });
}

export async function provisionClinicPatient(payload: {
  email: string;
  fullName: string;
  phone?: string;
  emergencyContactName?: string;
  dateOfBirth?: string;
  diabetesType?: string;
  diagnosisYear?: number | null;
  knownAllergies?: string;
  medicalHistory?: string;
  existingConditions?: string;
  currentMedications?: string;
  preferredLanguage?: string;
  consentAcknowledged?: boolean;
}): Promise<{
  success: boolean;
  patient: { id: string; email: string };
  activationToken: string;
  expiresAt: string;
  emailSent?: boolean;
  practiceAttributionToken?: string;
}> {
  return apiFetch('/practice/patients/provision', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function getClinicPatients(): Promise<{ success: boolean; patients: any[] }> {
  return apiFetch('/practice/patients');
}

export async function assignClinicPatient(payload: {
  patientId: string;
  doctorId: string;
  deactivatePrevious?: boolean;
}): Promise<{ success: boolean; assignment: any }> {
  return apiFetch('/practice/patients/assign', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function activateClinicAccount(payload: {
  token: string;
  password: string;
  email?: string;
}): Promise<{ success: boolean; email?: string; isClinician?: boolean; message: string }> {
  return apiFetch('/practice/activate-account', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function getConsultationTemplates(): Promise<{ success: boolean; templates: any[] }> {
  return apiFetch('/consultations/workspace/templates');
}

export async function getPatientConsultations(patientId: string): Promise<{ success: boolean; notes: any[] }> {
  return apiFetch(`/consultations/patient/${patientId}`);
}

export async function finalizeConsultationWorkspace(payload: any): Promise<any> {
  return apiFetch('/consultations/workspace/finalize', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function saveConsultationDraft(payload: any): Promise<any> {
  return apiFetch('/consultations/workspace/draft', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function approveConsultationDraft(noteId: string): Promise<any> {
  return apiFetch(`/consultations/workspace/${noteId}/approve`, {
    method: 'POST',
    body: JSON.stringify({ approved: true }),
  });
}

export async function createPrescriptionDraft(payload: any): Promise<any> {
  return apiFetch('/prescriptions', {
    method: 'POST',
    body: JSON.stringify({ ...payload, authorizeAndIssue: false }),
  });
}

export async function issuePrescriptionDraft(prescriptionId: string): Promise<any> {
  return apiFetch(`/prescriptions/${prescriptionId}/issue`, { method: 'POST' });
}

export async function getCopilotPatientSummary(patientId: string, timeframeDays: number = 90): Promise<any> {
  return apiFetch('/consultations/copilot/summarize-history', {
    method: 'POST',
    body: JSON.stringify({ patientId, timeframeDays }),
  });
}

export async function getCopilotSoapDraft(patientId: string, chiefComplaint: string, appointmentId?: string): Promise<any> {
  return apiFetch('/consultations/copilot/draft-note', {
    method: 'POST',
    body: JSON.stringify({ patientId, chiefComplaint, appointmentId }),
  });
}

export async function getCopilotTrendComparison(patientId: string, metric: string = 'BLOOD_GLUCOSE', periodDays: number = 30): Promise<any> {
  return apiFetch('/consultations/copilot/compare-trends', {
    method: 'POST',
    body: JSON.stringify({ patientId, metric, periodDays }),
  });
}

export async function getCopilotMissingDocumentation(overdueDays: number = 90): Promise<any> {
  return apiFetch(`/consultations/copilot/missing-documentation?overdueDays=${overdueDays}`);
}

export async function recordEncounterBilling(payload: any): Promise<any> {
  return apiFetch('/billing/encounters', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function getDailyCollectionsSummary(date?: string): Promise<{ success: boolean; summary: any }> {
  const query = date ? `?date=${encodeURIComponent(date)}` : '';
  return apiFetch(`/billing/daily-collections${query}`);
}

export async function listEncounterBillings(params?: { patientId?: string; paymentStatus?: string }): Promise<{ success: boolean; billings: any[] }> {
  const q = new URLSearchParams();
  if (params?.patientId) q.append('patientId', params.patientId);
  if (params?.paymentStatus) q.append('paymentStatus', params.paymentStatus);
  const qs = q.toString() ? `?${q.toString()}` : '';
  return apiFetch(`/billing/encounters${qs}`);
}

export async function updateEncounterBillingStatus(
  billingId: string,
  payload: {
    paymentStatus: 'PAID' | 'CANCELLED' | 'REFUNDED';
    paymentMethod?: string;
    transactionReference?: string;
    notes?: string;
  },
): Promise<{ success: boolean; billing: any }> {
  return apiFetch(`/billing/encounters/${billingId}/status`, {
    method: 'PATCH',
    body: JSON.stringify(payload),
  });
}

// ==========================================
// CGM & WEARABLES CLIENT APIS
// ==========================================

function buildCgmEndpoint(
  path: string,
  patientId?: string,
  params?: Record<string, string | number | undefined>,
): { endpoint: string; headers?: Record<string, string> } {
  const qs = new URLSearchParams();
  const normalizedPatientId = patientId?.trim();
  if (normalizedPatientId) {
    qs.set('patientId', normalizedPatientId);
  }
  if (params) {
    for (const [key, value] of Object.entries(params)) {
      if (value !== undefined && value !== '') {
        qs.set(key, String(value));
      }
    }
  }
  const query = qs.toString();
  return {
    endpoint: query ? `${path}?${query}` : path,
    headers: normalizedPatientId ? { 'X-Target-Patient-Id': normalizedPatientId } : undefined,
  };
}

export async function getCgmDevices(patientId?: string): Promise<CgmDevicesResponse> {
  const { endpoint, headers } = buildCgmEndpoint('/cgm/devices', patientId);
  return apiFetch<CgmDevicesResponse>(endpoint, headers ? { headers } : {});
}

export async function getCgmMetrics(
  patientId?: string,
  options: { timeframe?: CgmTimeframe; targetType?: CgmTargetRangeType } = {},
): Promise<CgmMetricsResponse> {
  const { endpoint, headers } = buildCgmEndpoint('/cgm/metrics', patientId, {
    timeframe: options.timeframe || '14d',
    targetType: options.targetType,
  });
  return apiFetch<CgmMetricsResponse>(endpoint, headers ? { headers } : {});
}

export async function getCgmReadings(
  patientId?: string,
  options: { timeframe?: CgmTimeframe; startDate?: string; endDate?: string } = {},
): Promise<CgmReadingsResponse> {
  const { endpoint, headers } = buildCgmEndpoint('/cgm/readings', patientId, {
    timeframe: options.timeframe || '14d',
    startDate: options.startDate,
    endDate: options.endDate,
  });
  return apiFetch<CgmReadingsResponse>(endpoint, headers ? { headers } : {});
}

export async function getCgmFhirObservations(patientId?: string, limit?: number): Promise<any> {
  const { endpoint, headers } = buildCgmEndpoint('/cgm/fhir/observations', patientId, {
    limit,
  });
  return apiFetch(endpoint, headers ? { headers } : {});
}

export async function disconnectCgmDevice(deviceId: string): Promise<CgmDeviceMutationResponse> {
  return apiFetch<CgmDeviceMutationResponse>(`/cgm/devices/${encodeURIComponent(deviceId)}/disconnect`, {
    method: 'POST',
  });
}

export async function connectCgmDevice(payload: ConnectCgmDevicePayload): Promise<CgmDeviceMutationResponse> {
  const { patientId, ...body } = payload;
  const { endpoint, headers } = buildCgmEndpoint('/cgm/devices/connect', patientId);
  return apiFetch<CgmDeviceMutationResponse>(endpoint, {
    method: 'POST',
    ...(headers ? { headers } : {}),
    body: JSON.stringify(body),
  });
}

export async function uploadCgmCsv(
  patientId: string,
  csvContent: string,
  options?: string | { deviceConnectionId?: string },
): Promise<CgmUploadCsvResponse> {
  const deviceConnectionId =
    typeof options === 'object' && options !== null ? options.deviceConnectionId : undefined;
  const { endpoint, headers } = buildCgmEndpoint('/cgm/upload-csv', patientId);
  return apiFetch<CgmUploadCsvResponse>(endpoint, {
    method: 'POST',
    ...(headers ? { headers } : {}),
    body: JSON.stringify({
      csvContent,
      ...(deviceConnectionId ? { deviceConnectionId } : {}),
    }),
  });
}

// ==========================================
// CLINICAL REVIEW CHECKLIST CLIENT APIS
// ==========================================

export async function getActiveClinicalReview(patientId: string): Promise<{ success: boolean; encounter: any }> {
  return apiFetch(`/clinical-review/active/${patientId}`);
}

export async function updateChecklistItem(
  encounterId: string,
  payload: {
    itemKey: string;
    status: 'PENDING' | 'REVIEWED' | 'NEEDS_ATTENTION';
    clinicalNotes?: string;
    needsAttentionReason?: string;
  },
): Promise<{ success: boolean; encounter: any }> {
  return apiFetch(`/clinical-review/${encounterId}/item`, {
    method: 'PATCH',
    body: JSON.stringify(payload),
  });
}

export async function submitReviewToDoctor(encounterId: string): Promise<{ success: boolean; message: string }> {
  return apiFetch(`/clinical-review/${encounterId}/submit-to-doctor`, {
    method: 'POST',
  });
}

export async function finalizeDoctorReview(
  encounterId: string,
  payload?: {
    overallImpression?: string;
    nextReviewDueDays?: number;
    managementChangesSummary?: string;
  },
): Promise<{ success: boolean; encounter: any }> {
  return apiFetch(`/clinical-review/${encounterId}/finalize-doctor-approval`, {
    method: 'POST',
    body: JSON.stringify(payload || {}),
  });
}

// ==========================================
// CARE TEAM & MULTIDISCIPLINARY COLLABORATION
// ==========================================

export async function getCareTeamMembers(patientId: string): Promise<{ success: boolean; members: any[] }> {
  return apiFetch(`/coordination/care-team/${patientId}`);
}

export async function addCareTeamMember(
  patientId: string,
  payload: {
    role: string;
    fullName: string;
    email?: string;
    phone?: string;
    organization?: string;
    notes?: string;
  },
): Promise<{ success: boolean; member: any }> {
  return apiFetch(`/coordination/care-team/${patientId}/members`, {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

// ==========================================
// SARVAM AI OCR ENGINE
// ==========================================

export async function processOcrDocument(documentId: string): Promise<any> {
  return apiFetch('/ocr/process-document', {
    method: 'POST',
    body: JSON.stringify({ documentId }),
  });
}

export async function getOcrJob(jobId: string): Promise<{ success: boolean; job: any }> {
  return apiFetch(`/ocr/jobs/${jobId}`);
}

export async function reviewOcrJob(
  jobId: string,
  payload: {
    status: 'CONFIRMED' | 'REJECTED';
    correctedValues?: Record<string, any>;
    clinicianNotes?: string;
  },
): Promise<{ success: boolean; job: any }> {
  return apiFetch(`/ocr/jobs/${jobId}/review`, {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

// ==========================================
// OWNER USAGE MONITORING & TELEMETRY
// ==========================================

export async function recordWebUsageEvent(payload: UsageEventIngestInput): Promise<void> {
  try {
    await apiFetch<{ accepted: boolean }>('/monitoring/events', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  } catch {
    // Non-blocking telemetry
  }
}

export async function getUsageMonitoringSummary(params?: {
  startDate?: string;
  endDate?: string;
}): Promise<UsageMonitoringSummaryResponse> {
  const qs = new URLSearchParams();
  if (params?.startDate) qs.set('startDate', params.startDate);
  if (params?.endDate) qs.set('endDate', params.endDate);
  const query = qs.toString();
  return apiFetch<UsageMonitoringSummaryResponse>(`/monitoring/summary${query ? `?${query}` : ''}`);
}

export async function exportUsageMonitoringReport(params: {
  startDate?: string;
  endDate?: string;
  format: 'csv' | 'json';
}): Promise<Blob> {
  const qs = new URLSearchParams({ format: params.format });
  if (params.startDate) qs.set('startDate', params.startDate);
  if (params.endDate) qs.set('endDate', params.endDate);
  return apiFetch<Blob>(`/monitoring/export?${qs.toString()}`, {
    responseType: 'blob',
  });
}

