import dotenv from 'dotenv';
import path from 'path';
import { z } from 'zod';

if (process.env.NODE_ENV !== 'test') {
  if (process.env.DOTENV_CONFIG_PATH) {
    dotenv.config({ path: path.resolve(process.env.DOTENV_CONFIG_PATH) });
  }
  dotenv.config({ path: path.resolve(__dirname, '../../.env') });
  dotenv.config({ path: path.resolve(process.cwd(), 'services/api/.env') });
  dotenv.config({ path: path.resolve(process.cwd(), '.env') });
}

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  APP_ENV: z.enum(['development', 'staging', 'production']).default('development'),
  PORT: z.coerce.number().default(4000),
  DATABASE_URL: z
    .string()
    .regex(/^postgres(?:ql)?:\/\//i, 'DATABASE_URL must use PostgreSQL; SQLite development databases are not supported.')
    .default('postgresql://aarogyadamu:change-me@localhost:5432/aarogyadamu_dev?schema=public'),
  EXPECTED_NEON_ENDPOINT: z.string().trim().optional().transform((val) => (val && val.length > 0 ? val : undefined)),
  EXPECTED_NEON_OWNER_ROLE: z.string().trim().optional().transform((val) => (val && val.length > 0 ? val : undefined)),
  MIGRATION_DATABASE_URL: z.string().trim().optional().transform((val) => (val && val.length > 0 ? val : undefined)),
  APP_RUNTIME_DB_PASSWORD: z.string().trim().optional().transform((val) => (val && val.length > 0 ? val : undefined)),
  JWT_SECRET: z.string().trim().min(32, 'JWT_SECRET must be at least 32 characters long').default('aarogyadamu_super_secure_clinical_jwt_secret_2026_dev_only'),
  JWT_EXPIRES_IN: z.string().default('15m'),
  JWT_ISSUER: z.string().default('aarogyadamu-api'),
  JWT_AUDIENCE: z.string().default('aarogyadamu-clients'),
  REFRESH_TOKEN_EXPIRES_DAYS: z.coerce.number().default(30),
  DOCTOR_INVITATION_SECRET: z.string().trim().min(32, 'DOCTOR_INVITATION_SECRET must be at least 32 characters long').default('aarogyadamu_doctor_invitation_secret_2026_dev_only'),
  DOCTOR_INVITATION_ADMIN_KEY: z.string().trim().min(32, 'DOCTOR_INVITATION_ADMIN_KEY must be at least 32 characters long').default('aarogyadamu_doctor_invitation_admin_key_2026_dev_only'),
  EMAIL_PROVIDER: z.enum(['disabled', 'resend', 'local_sink']).default('disabled'),
  LOCAL_PILOT_MODE: z.string().default('false').transform((val) => val === 'true'),
  RESEND_API_KEY: z.string().optional().transform((value) => value?.trim() || undefined),
  EMAIL_FROM: z.string().optional().transform((value) => value?.trim() || undefined).pipe(z.string().email().optional()),
  WEB_APP_URL: z.string().url().default('http://localhost:5173'),
  API_PUBLIC_URL: z.string().url().default('http://localhost:4000'),
  FHIR_SERVER_URL: z.string().url().default('http://localhost:4000/api/fhir/r4'),
  RLS_CONTEXT_SECRET: z.string().trim().min(32, 'RLS_CONTEXT_SECRET must be at least 32 characters long').optional().transform((val) => val || 'local-dev-and-test-only-signing-secret-change-for-production'),
  ALLOWED_ORIGINS: z.string().default('http://localhost:5173,http://localhost:5174,http://localhost:5175,http://localhost:3000,http://localhost:4173,http://localhost:8081,http://localhost:8082,http://127.0.0.1:5173,http://127.0.0.1:5174,http://127.0.0.1:5175,http://127.0.0.1:8081,http://127.0.0.1:8082'),
  TRUST_PROXY: z.string().default('1'),
  RATE_LIMIT_STORE: z.enum(['memory', 'redis']).default('memory'),
  REDIS_URL: z.string().optional().transform((value) => value?.trim() || undefined),
  ENABLE_AGENT_EXPIRY_WORKER: z.string().default('false').transform((val) => val === 'true'),
  AGENT_EXPIRY_INTERVAL_MS: z.coerce.number().default(15 * 60 * 1000),
  STORAGE_DIR: z.string().default(path.resolve(process.cwd(), 'uploads', 'private')),
  // Demo authentication is opt-in even for development; it is always rejected
  // by the production validation below.
  ALLOW_DEMO_AUTH: z.string().default('false').transform((val) => val === 'true'),
  ENABLE_DEV_DEMO_MODE: z.string().default('false').transform((val) => val === 'true'),
  ALLOW_PUBLIC_DOCTOR_REGISTRATION: z.string().default('false').transform((val) => val === 'true'),
  ALLOW_PUBLIC_PASSWORD_RESET: z.string().default('false').transform((val) => val === 'true'),
  GEMINI_API_KEY: z.string().trim().optional().transform((val) => (val && val.length > 0 ? val : undefined)),
  SARVAM_API_KEY: z.string().trim().optional().transform((val) => (val && val.length > 0 ? val : undefined)),
  SARVAM_TTS_MODEL: z.string().trim().default('bulbul:v4-flash'),
  SARVAM_TTS_SPEAKER: z.string().trim().optional().transform((val) => (val && val.length > 0 ? val : undefined)),
  SARVAM_STT_MODEL: z.string().trim().default('saarika:v2'),
  ALLOW_ROBOTIC_VOICE_FALLBACK: z.string().default('false').transform((val) => val === 'true'),
  GROQ_API_KEY: z.string().trim().optional().transform((val) => (val && val.length > 0 ? val : undefined)),
  FASTER_WHISPER_URL: z.string().trim().optional().transform((val) => (val && val.length > 0 ? val : undefined)),
  GOOGLE_APPLICATION_CREDENTIALS: z.string().trim().optional().transform((val) => (val && val.length > 0 ? val : undefined)),
  GOOGLE_APPLICATION_CREDENTIALS_JSON: z.string().trim().optional().transform((val) => (val && val.length > 0 ? val : undefined)),
  GOOGLE_CLOUD_PROJECT_ID: z.string().trim().optional().transform((val) => (val && val.length > 0 ? val : undefined)),
  GOOGLE_CLOUD_STORAGE_BUCKET: z.string().trim().optional().transform((val) => (val && val.length > 0 ? val : undefined)),
  // Local showcase defaults to synthetic. Hosted demo (staging) uses Sarvam OCR without requiring Google Cloud Vision.
  MEDICAL_REPORT_OCR_PROVIDER: z.enum(['synthetic', 'sarvam', 'google_vision']).default('synthetic'),
}).superRefine((config, context) => {
  // 1. Distinct server-side secrets validation
  const secrets = [
    { name: 'JWT_SECRET', val: config.JWT_SECRET },
    { name: 'DOCTOR_INVITATION_SECRET', val: config.DOCTOR_INVITATION_SECRET },
    { name: 'DOCTOR_INVITATION_ADMIN_KEY', val: config.DOCTOR_INVITATION_ADMIN_KEY },
    { name: 'RLS_CONTEXT_SECRET', val: config.RLS_CONTEXT_SECRET },
  ];
  for (let i = 0; i < secrets.length; i++) {
    for (let j = i + 1; j < secrets.length; j++) {
      if (secrets[i].val && secrets[j].val && secrets[i].val === secrets[j].val) {
        context.addIssue({
          code: 'custom',
          path: [secrets[j].name],
          message: `${secrets[i].name} and ${secrets[j].name} must be distinct cryptographically strong secrets.`,
        });
      }
    }
  }

  // 2. Email provider validation
  if (config.EMAIL_PROVIDER === 'local_sink' && (config.NODE_ENV !== 'development' || config.APP_ENV !== 'development')) {
    context.addIssue({
      code: 'custom',
      path: ['EMAIL_PROVIDER'],
      message: 'EMAIL_PROVIDER=local_sink is strictly restricted to NODE_ENV=development and APP_ENV=development.',
    });
  }
  if (config.EMAIL_PROVIDER === 'resend' && (!config.RESEND_API_KEY || !config.EMAIL_FROM)) {
    context.addIssue({
      code: 'custom',
      path: ['EMAIL_PROVIDER'],
      message: 'Resend requires RESEND_API_KEY and EMAIL_FROM.',
    });
  }

  // 3. Trusted proxy validation (never allow blind wildcard trust)
  if (config.TRUST_PROXY === 'true') {
    context.addIssue({
      code: 'custom',
      path: ['TRUST_PROXY'],
      message: 'TRUST_PROXY cannot be "true" (unlimited hops). Specify hop count (e.g., "1") or trusted CIDR blocks.',
    });
  }

  // 4. Redis URL requirement if Redis rate limiting selected
  if (config.RATE_LIMIT_STORE === 'redis' && !config.REDIS_URL) {
    context.addIssue({
      code: 'custom',
      path: ['REDIS_URL'],
      message: 'REDIS_URL is required when RATE_LIMIT_STORE is set to "redis".',
    });
  }

  if (config.APP_ENV !== 'development' && config.NODE_ENV !== 'production') {
    context.addIssue({
      code: 'custom',
      path: ['NODE_ENV'],
      message: 'Staging and production require NODE_ENV=production.',
    });
  }

  // 5. Deployed runtime hardening (applies to both staging and production with NODE_ENV=production)
  if (config.NODE_ENV === 'production') {
    if (!config.APP_ENV || config.APP_ENV === 'development') {
      context.addIssue({
        code: 'custom',
        path: ['APP_ENV'],
        message: 'Production runtime requires APP_ENV=staging or APP_ENV=production.',
      });
    }

    if (!config.DATABASE_URL || config.DATABASE_URL.includes('change-me')) {
      context.addIssue({
        code: 'custom',
        path: ['DATABASE_URL'],
        message: 'Staging and production require an explicitly provisioned, environment-specific DATABASE_URL.',
      });
    } else if (!/^postgres(?:ql)?:\/\//i.test(config.DATABASE_URL)) {
      context.addIssue({
        code: 'custom',
        path: ['DATABASE_URL'],
        message: 'Staging and production require a PostgreSQL DATABASE_URL; SQLite development databases are not supported.',
      });
    } else {
      try {
        const parsedRuntimeDb = new URL(config.DATABASE_URL);
        const runtimeUser = decodeURIComponent(parsedRuntimeDb.username || '');
        const ownerRole = config.EXPECTED_NEON_OWNER_ROLE || 'neondb_owner';
        if (runtimeUser === ownerRole || runtimeUser === 'neondb_owner') {
          context.addIssue({
            code: 'custom',
            path: ['DATABASE_URL'],
            message: 'Hosted runtime DATABASE_URL cannot use the Neon owner role; use restricted role aarogyadamu_app.',
          });
        }
        if (config.MIGRATION_DATABASE_URL && config.DATABASE_URL === config.MIGRATION_DATABASE_URL) {
          context.addIssue({
            code: 'custom',
            path: ['DATABASE_URL'],
            message: 'Hosted runtime DATABASE_URL must be distinct from MIGRATION_DATABASE_URL.',
          });
        }
        if (config.EXPECTED_NEON_ENDPOINT) {
          if (/[:/?@#\s]/.test(config.EXPECTED_NEON_ENDPOINT) || config.EXPECTED_NEON_ENDPOINT.split('.')[0].endsWith('-pooler')) {
            context.addIssue({
              code: 'custom',
              path: ['EXPECTED_NEON_ENDPOINT'],
              message: 'EXPECTED_NEON_ENDPOINT must be a bare direct Neon endpoint hostname without protocol, path, query, or -pooler suffix.',
            });
          } else {
            const labels = config.EXPECTED_NEON_ENDPOINT.toLowerCase().split('.');
            const expectedPooled = [`${labels[0]}-pooler`, ...labels.slice(1)].join('.');
            if (parsedRuntimeDb.hostname.toLowerCase() !== expectedPooled || runtimeUser !== 'aarogyadamu_app') {
              context.addIssue({
                code: 'custom',
                path: ['DATABASE_URL'],
                message: 'DATABASE_URL must match the pooled EXPECTED_NEON_ENDPOINT hostname and authenticate as aarogyadamu_app.',
              });
            }
          }
        }
        const rawSslMode = parsedRuntimeDb.searchParams.get('sslmode')?.trim().toLowerCase();
        if (rawSslMode && !['require', 'verify-ca', 'verify-full'].includes(rawSslMode)) {
          context.addIssue({
            code: 'custom',
            path: ['DATABASE_URL'],
            message: 'Hosted runtime DATABASE_URL cannot weaken TLS with sslmode=disable/allow/prefer.',
          });
        }
        if (config.EXPECTED_NEON_ENDPOINT && !rawSslMode) {
          context.addIssue({
            code: 'custom',
            path: ['DATABASE_URL'],
            message: 'Hosted Neon DATABASE_URL must enforce TLS with sslmode=require, verify-ca, or verify-full.',
          });
        }
        const rawSslAccept = parsedRuntimeDb.searchParams.get('sslaccept')?.trim().toLowerCase();
        if (rawSslAccept && rawSslAccept !== 'strict') {
          context.addIssue({
            code: 'custom',
            path: ['DATABASE_URL'],
            message: 'Hosted runtime DATABASE_URL cannot disable certificate verification with sslaccept!=strict.',
          });
        }
      } catch {
        context.addIssue({
          code: 'custom',
          path: ['DATABASE_URL'],
          message: 'DATABASE_URL must be a valid PostgreSQL connection string.',
        });
      }
    }

    if (
      !config.JWT_SECRET ||
      config.JWT_SECRET.includes('dev_only') ||
      config.JWT_SECRET.startsWith('replace-with-')
    ) {
      context.addIssue({
        code: 'custom',
        path: ['JWT_SECRET'],
        message: 'Production requires a separately provisioned, distinct JWT_SECRET from your secret manager.',
      });
    }

    if (
      [config.DOCTOR_INVITATION_SECRET, config.DOCTOR_INVITATION_ADMIN_KEY]
        .some((val) => val.includes('dev_only') || val.startsWith('replace-with-'))
    ) {
      context.addIssue({
        code: 'custom',
        path: ['DOCTOR_INVITATION_SECRET'],
        message: 'Production requires provisioned, distinct invitation secrets, not default or placeholder values.',
      });
    }

    if (
      config.RLS_CONTEXT_SECRET &&
      config.RLS_CONTEXT_SECRET !== 'local-dev-and-test-only-signing-secret-change-for-production' &&
      (config.RLS_CONTEXT_SECRET.includes('dev_only') || config.RLS_CONTEXT_SECRET.startsWith('replace-with-'))
    ) {
      context.addIssue({
        code: 'custom',
        path: ['RLS_CONTEXT_SECRET'],
        message: 'Production requires provisioned RLS context secret, not placeholder values.',
      });
    }

    if (config.EMAIL_PROVIDER === 'resend') {
      if (
        config.RESEND_API_KEY?.startsWith('replace-with-') ||
        config.EMAIL_FROM?.endsWith('@example.com') ||
        config.EMAIL_FROM?.endsWith('.local')
      ) {
        context.addIssue({
          code: 'custom',
          path: ['EMAIL_PROVIDER'],
          message: 'Staging and production using Resend require a provisioned email credential and verified sender address.',
        });
      }
    }

    if (
      config.WEB_APP_URL.includes('example.com') ||
      config.WEB_APP_URL.includes('localhost') ||
      new URL(config.WEB_APP_URL).protocol !== 'https:' ||
      new URL(config.API_PUBLIC_URL).protocol !== 'https:'
    ) {
      context.addIssue({
        code: 'custom',
        path: ['WEB_APP_URL'],
        message: 'Staging and production require public HTTPS web and API URLs.',
      });
    }

    if (config.ALLOWED_ORIGINS.includes('*') || config.ALLOWED_ORIGINS.includes('localhost')) {
      context.addIssue({
        code: 'custom',
        path: ['ALLOWED_ORIGINS'],
        message: 'Production CORS cannot contain wildcard "*" or "localhost" origins.',
      });
    }

    if (
      config.ALLOWED_ORIGINS.split(',').some((origin) => {
        try {
          const parsedOrigin = new URL(origin.trim());
          return parsedOrigin.protocol !== 'https:' || parsedOrigin.origin !== origin.trim();
        } catch {
          return true;
        }
      })
    ) {
      context.addIssue({
        code: 'custom',
        path: ['ALLOWED_ORIGINS'],
        message: 'Staging and production CORS origins must be valid HTTPS origins.',
      });
    }

    if (config.API_PUBLIC_URL.includes('localhost')) {
      context.addIssue({
        code: 'custom',
        path: ['API_PUBLIC_URL'],
        message: 'Production API_PUBLIC_URL must be a public HTTPS URL, not localhost.',
      });
    }

    if (config.ALLOW_DEMO_AUTH || config.ENABLE_DEV_DEMO_MODE) {
      context.addIssue({
        code: 'custom',
        path: ['ALLOW_DEMO_AUTH'],
        message: 'Demo authentication and demo mode must be disabled in staging and production.',
      });
    }

    if (config.ALLOW_PUBLIC_DOCTOR_REGISTRATION) {
      context.addIssue({
        code: 'custom',
        path: ['ALLOW_PUBLIC_DOCTOR_REGISTRATION'],
        message: 'Public doctor self-registration must remain disabled in staging and production.',
      });
    }

    if (config.EMAIL_PROVIDER === 'disabled' && config.ALLOW_PUBLIC_PASSWORD_RESET) {
      context.addIssue({
        code: 'custom',
        path: ['ALLOW_PUBLIC_PASSWORD_RESET'],
        message: 'Public password reset cannot be enabled when EMAIL_PROVIDER is disabled.',
      });
    }

    if (config.APP_ENV === 'staging' && config.ALLOW_PUBLIC_PASSWORD_RESET) {
      context.addIssue({
        code: 'custom',
        path: ['ALLOW_PUBLIC_PASSWORD_RESET'],
        message: 'Public password reset must remain disabled in the hosted staging/demo environment.',
      });
    }

    // 6. Strict Production-Only Hardening (requires APP_ENV === 'production')
    if (config.APP_ENV === 'production') {
      if (config.MEDICAL_REPORT_OCR_PROVIDER === 'synthetic') {
        context.addIssue({
          code: 'custom',
          path: ['MEDICAL_REPORT_OCR_PROVIDER'],
          message: 'Production medical report OCR must use MEDICAL_REPORT_OCR_PROVIDER=sarvam or google_vision.',
        });
      }

      if (config.MEDICAL_REPORT_OCR_PROVIDER === 'sarvam' && !config.SARVAM_API_KEY) {
        context.addIssue({
          code: 'custom',
          path: ['SARVAM_API_KEY'],
          message: 'Production Sarvam OCR requires SARVAM_API_KEY to be configured.',
        });
      }

      if (config.EMAIL_PROVIDER !== 'resend') {
        context.addIssue({
          code: 'custom',
          path: ['EMAIL_PROVIDER'],
          message: 'Production email delivery requires EMAIL_PROVIDER=resend.',
        });
      }
    }
  }

  if (config.GOOGLE_APPLICATION_CREDENTIALS_JSON) {
    try {
      const parsedCredentials = JSON.parse(config.GOOGLE_APPLICATION_CREDENTIALS_JSON);
      if (
        !parsedCredentials ||
        typeof parsedCredentials !== 'object' ||
        typeof parsedCredentials.client_email !== 'string' ||
        typeof parsedCredentials.private_key !== 'string'
      ) {
        context.addIssue({
          code: 'custom',
          path: ['GOOGLE_APPLICATION_CREDENTIALS_JSON'],
          message: 'GOOGLE_APPLICATION_CREDENTIALS_JSON must be a valid service account JSON object containing client_email and private_key.',
        });
      }
    } catch {
      context.addIssue({
        code: 'custom',
        path: ['GOOGLE_APPLICATION_CREDENTIALS_JSON'],
        message: 'GOOGLE_APPLICATION_CREDENTIALS_JSON must be valid JSON.',
      });
    }
  }
});

const parsed = envSchema.safeParse(process.env);

if (!parsed.success) {
  console.error('Invalid environment configuration:');
  const sanitizedErrors = parsed.error.issues.map((issue) => ({
    field: issue.path.join('.'),
    message: issue.message,
  }));
  console.error(JSON.stringify(sanitizedErrors, null, 2));
  process.exit(1);
}

export const env = parsed.data;
export { envSchema };
