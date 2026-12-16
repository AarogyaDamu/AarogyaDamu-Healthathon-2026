import Constants from 'expo-constants';
import * as SecureStore from 'expo-secure-store';
import { Platform } from 'react-native';
import { resolveApiBaseUrl } from './client';

const DEVICE_ID_KEY = 'aarogyadamu_monitoring_device_id';
const FIRST_OPEN_RECORDED_KEY = 'aarogyadamu_monitoring_first_open_v1';
const appBootTimestampMs = Date.now();
let firstOpenTrackedInMemory = false;

function generatePseudoUuid(): string {
  const bytes = new Array<string>(16);
  for (let i = 0; i < 16; i++) {
    bytes[i] = Math.floor(Math.random() * 256)
      .toString(16)
      .padStart(2, '0');
  }
  return `dev-${bytes.slice(0, 8).join('')}`;
}

async function getStoredItem(key: string): Promise<string | null> {
  try {
    if (Platform.OS === 'web') {
      return typeof localStorage !== 'undefined' ? localStorage.getItem(key) : null;
    }
    return await SecureStore.getItemAsync(key);
  } catch {
    return null;
  }
}

async function setStoredItem(key: string, value: string): Promise<void> {
  try {
    if (Platform.OS === 'web') {
      if (typeof localStorage !== 'undefined') localStorage.setItem(key, value);
      return;
    }
    await SecureStore.setItemAsync(key, value);
  } catch {
    // Non-blocking
  }
}

export async function getMonitoringDevicePseudoId(): Promise<string> {
  const existing = await getStoredItem(DEVICE_ID_KEY);
  if (existing && /^[A-Za-z0-9._-]{6,64}$/.test(existing)) {
    return existing;
  }
  const fresh = generatePseudoUuid();
  await setStoredItem(DEVICE_ID_KEY, fresh);
  return fresh;
}

export function getAppSurface(): 'ANDROID_APP' | 'PATIENT_PORTAL' {
  return Platform.OS === 'android' || Platform.OS === 'ios' ? 'ANDROID_APP' : 'PATIENT_PORTAL';
}

export function getClientTelemetryMeta(): { appVersion: string; osVersion: string } {
  const appVersion =
    (Constants.expoConfig?.version as string | undefined) || '1.0.4';
  const osVersion =
    Platform.OS === 'android'
      ? `Android ${String(Platform.Version)}`
      : Platform.OS === 'ios'
        ? `iOS ${String(Platform.Version)}`
        : 'Web';
  return { appVersion, osVersion };
}

export async function sendUsageTelemetry(payload: {
  eventType:
    | 'FIRST_OPEN'
    | 'APP_OPEN'
    | 'PORTAL_VISIT'
    | 'STARTUP_TIMING'
    | 'LOGIN_LATENCY'
    | 'SYNC_SUCCESS'
    | 'ANDROID_CRASH';
  durationMs?: number;
  success?: boolean;
  errorCategory?: string;
  token?: string | null;
}): Promise<void> {
  try {
    const surface = getAppSurface();
    const devicePseudoId = await getMonitoringDevicePseudoId();
    const { appVersion, osVersion } = getClientTelemetryMeta();
    const baseUrl = resolveApiBaseUrl();

    const headers: Record<string, string> = {
      Accept: 'application/json',
      'Content-Type': 'application/json',
      'X-Aarogyadamu-Environment': process.env.EXPO_PUBLIC_APP_ENV || 'development',
      'X-Client-Surface': surface === 'ANDROID_APP' ? 'android_app' : 'patient_web',
    };
    if (payload.token) {
      headers.Authorization = `Bearer ${payload.token}`;
    }

    await fetch(`${baseUrl}/monitoring/events`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        surface,
        eventType: payload.eventType,
        devicePseudoId,
        appVersion,
        osVersion,
        ...(typeof payload.durationMs === 'number' ? { durationMs: Math.round(payload.durationMs) } : {}),
        ...(typeof payload.success === 'boolean' ? { success: payload.success } : {}),
        ...(payload.errorCategory ? { errorCategory: payload.errorCategory.slice(0, 80) } : {}),
      }),
    });
  } catch {
    // Telemetry is best-effort and never blocks user navigation or clinical flows
  }
}

export async function trackAppStartupTelemetry(): Promise<void> {
  if (firstOpenTrackedInMemory) return;
  firstOpenTrackedInMemory = true;
  const elapsedMs = Math.max(0, Date.now() - appBootTimestampMs);
  const firstOpenDone = await getStoredItem(FIRST_OPEN_RECORDED_KEY);
  if (!firstOpenDone) {
    await setStoredItem(FIRST_OPEN_RECORDED_KEY, 'true');
    void sendUsageTelemetry({ eventType: 'FIRST_OPEN', durationMs: elapsedMs });
  }
  void sendUsageTelemetry({ eventType: 'APP_OPEN' });
  void sendUsageTelemetry({ eventType: 'STARTUP_TIMING', durationMs: elapsedMs });
}

export async function trackLoginLatency(durationMs: number, success: boolean, token?: string | null): Promise<void> {
  await sendUsageTelemetry({
    eventType: 'LOGIN_LATENCY',
    durationMs,
    success,
    token,
  });
}

export async function trackDashboardSyncSuccess(durationMs: number, token?: string | null): Promise<void> {
  await sendUsageTelemetry({
    eventType: 'SYNC_SUCCESS',
    durationMs,
    success: true,
    token,
  });
}

