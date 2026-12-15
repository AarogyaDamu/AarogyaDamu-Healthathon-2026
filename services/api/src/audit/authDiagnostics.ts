import crypto from 'node:crypto';
import type { Request } from 'express';
import { safeClinicalLog } from './clinicalAuditLogger';

export const AUTH_DIAGNOSTIC_EVENTS = [
  'ACCOUNT_LOOKUP_MISS',
  'ACCOUNT_INACTIVE',
  'TENANT_CONTEXT_MISMATCH',
  'ROLE_VALIDATION_FAILURE',
  'PASSWORD_VERIFICATION_FAILURE',
  'SESSION_CREATION_FAILURE',
  'TOKEN_ISSUANCE_FAILURE',
] as const;

export type AuthDiagnosticEventCode = typeof AUTH_DIAGNOSTIC_EVENTS[number];

export function hashDiagnosticSubject(subject?: string | null): string | undefined {
  if (!subject || !subject.trim()) return undefined;
  return crypto
    .createHash('sha256')
    .update(subject.trim().toLowerCase())
    .digest('hex')
    .slice(0, 16);
}

export function resolveRequestSurface(req: Request): 'DOCTOR_PORTAL' | 'PATIENT_PORTAL' | 'ANDROID_APP' | 'API' {
  const raw = (req.header('x-client-surface') || '').trim().toLowerCase();
  if (raw === 'doctor_web' || raw === 'doctor_portal') return 'DOCTOR_PORTAL';
  if (raw === 'patient_web' || raw === 'patient_portal') return 'PATIENT_PORTAL';
  if (raw === 'android_app' || raw === 'mobile_android') return 'ANDROID_APP';
  return 'API';
}

export function emitAuthDiagnostic(params: {
  event: AuthDiagnosticEventCode;
  req: Request;
  subject?: string | null;
  detailCode?: string;
  level?: 'info' | 'warn' | 'error';
}): void {
  const { event, req, subject, detailCode, level = 'warn' } = params;
  const requestId = String((req as any).requestId || req.header('x-request-id') || 'unknown');
  const surface = resolveRequestSurface(req);
  const subjectDigest = hashDiagnosticSubject(subject);

  safeClinicalLog(level, '[AUTH_DIAGNOSTIC]', {
    event,
    requestId,
    surface,
    ...(subjectDigest ? { subjectDigest } : {}),
    ...(detailCode ? { detailCode } : {}),
  });
}

