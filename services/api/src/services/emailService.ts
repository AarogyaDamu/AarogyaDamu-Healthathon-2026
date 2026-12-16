import fs from 'fs';
import path from 'path';
import { env } from '../config/env';

export interface LocalMailSinkEntry {
  id: string;
  createdAt: string;
  to: string;
  subject: string;
  kind: 'PASSWORD_RESET' | 'CLINIC_ACTIVATION';
  actionUrl: string;
  text: string;
}

const LOCAL_MAIL_SINK_PATH = path.resolve(__dirname, '../../logs/local-mail-sink.jsonl');

function assertLocalMailSinkAllowed(): void {
  if (env.NODE_ENV !== 'development' || env.APP_ENV !== 'development' || env.EMAIL_PROVIDER !== 'local_sink') {
    throw new Error('Local mail sink is strictly restricted to local development.');
  }
}

async function writeLocalMailSinkEntry(entry: Omit<LocalMailSinkEntry, 'id' | 'createdAt'>): Promise<void> {
  assertLocalMailSinkAllowed();
  const dir = path.dirname(LOCAL_MAIL_SINK_PATH);
  await fs.promises.mkdir(dir, { recursive: true });
  const record: LocalMailSinkEntry = {
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`,
    createdAt: new Date().toISOString(),
    ...entry,
  };
  await fs.promises.appendFile(LOCAL_MAIL_SINK_PATH, `${JSON.stringify(record)}\n`, 'utf8');
}

export async function readLocalMailSinkMessages(): Promise<LocalMailSinkEntry[]> {
  assertLocalMailSinkAllowed();
  if (!fs.existsSync(LOCAL_MAIL_SINK_PATH)) return [];
  const raw = await fs.promises.readFile(LOCAL_MAIL_SINK_PATH, 'utf8');
  return raw
    .split(/\r?\n/)
    .filter((line) => line.trim().length > 0)
    .map((line) => JSON.parse(line) as LocalMailSinkEntry);
}

export async function clearLocalMailSink(): Promise<void> {
  assertLocalMailSinkAllowed();
  if (fs.existsSync(LOCAL_MAIL_SINK_PATH)) {
    await fs.promises.unlink(LOCAL_MAIL_SINK_PATH);
  }
}

export class EmailDeliveryError extends Error {
  constructor() {
    super('Password reset email could not be delivered.');
    this.name = 'EmailDeliveryError';
  }
}

export async function sendPasswordResetEmail(
  email: string,
  token: string,
  fetcher?: typeof fetch
): Promise<void> {
  const resetUrl = new URL('/login', env.WEB_APP_URL);
  resetUrl.hash = new URLSearchParams({ resetToken: token }).toString();
  const text = `Use this one-time link to reset your password. It expires in one hour:\n\n${resetUrl.toString()}\n\nIf you did not request this, you can ignore this email.`;

  if (!fetcher && env.EMAIL_PROVIDER === 'local_sink') {
    await writeLocalMailSinkEntry({
      to: email,
      subject: 'Reset your Diabetes Care Doctor password',
      kind: 'PASSWORD_RESET',
      actionUrl: resetUrl.toString(),
      text,
    });
    return;
  }

  const apiKey = env.RESEND_API_KEY || (fetcher ? 'test-mock-key' : undefined);
  const fromEmail = env.EMAIL_FROM || (fetcher ? 'test@aarogyadamu.local' : undefined);
  if ((!fetcher && env.EMAIL_PROVIDER !== 'resend') || !apiKey || !fromEmail) {
    throw new EmailDeliveryError();
  }

  let response: Response;
  try {
    response = await (fetcher ?? fetch)('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from: fromEmail,
        to: [email],
        subject: 'Reset your Diabetes Care Doctor password',
        text,
      }),
    });
  } catch {
    throw new EmailDeliveryError();
  }

  if (!response.ok) throw new EmailDeliveryError();
}

export async function sendClinicActivationEmail(
  params: {
    email: string;
    recipientName: string;
    token: string;
    role: 'DOCTOR' | 'OWNER' | 'STAFF' | 'RECEPTIONIST' | 'PATIENT';
  },
  fetcher?: typeof fetch
): Promise<boolean> {
  const baseUrl =
    params.role === 'PATIENT'
      ? process.env.PATIENT_APP_URL || env.WEB_APP_URL
      : env.WEB_APP_URL;
  const activationUrl = new URL('/login', baseUrl);
  activationUrl.searchParams.set('activate', params.token);
  activationUrl.searchParams.set('email', params.email);

  const roleLabel = params.role === 'PATIENT' ? 'Patient' : 'Clinic Team';
  const subject = `Activate your AarogyaDamu ${roleLabel} account`;
  const text = `Hello ${params.recipientName},\n\nYou have been invited to AarogyaDamu. Use this one-time activation link (valid for 24 hours) to set your password and activate your account:\n\n${activationUrl.toString()}\n\nIf you did not expect this invitation, you can ignore this email.`;

  if (!fetcher && env.EMAIL_PROVIDER === 'local_sink') {
    await writeLocalMailSinkEntry({
      to: params.email,
      subject,
      kind: 'CLINIC_ACTIVATION',
      actionUrl: activationUrl.toString(),
      text,
    });
    return true;
  }

  const apiKey = env.RESEND_API_KEY || (fetcher ? 'test-mock-key' : undefined);
  const fromEmail = env.EMAIL_FROM || (fetcher ? 'test@aarogyadamu.local' : undefined);
  if ((!fetcher && env.EMAIL_PROVIDER !== 'resend') || !apiKey || !fromEmail) {
    return false;
  }

  try {
    const response = await (fetcher ?? fetch)('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from: fromEmail,
        to: [params.email],
        subject,
        text,
      }),
    });
    return response.ok;
  } catch {
    return false;
  }
}
