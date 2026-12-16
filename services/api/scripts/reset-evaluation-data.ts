import 'dotenv/config';
import crypto from 'node:crypto';
import { prisma } from '../src/db/prisma';
import {
  DEMO_PATIENT3_EMAIL,
  DEMO_PATIENT3_NAME,
  SYNTHETIC_DEMO_BANNER,
  ensureStagingDemoDoctor,
} from '../src/services/stagingDemoSeed';
import { withTenantTransaction } from '../src/db/tenantContext';
const { assertSafeEvaluationTarget } = require('./eval-reset-guard.cjs');

/**
 * Safely restores the deterministic synthetic evaluation cohort on a
 * verified disposable staging or test PostgreSQL database.
 *
 * Never uses `prisma migrate reset`, never mutates FeatureFlag, and never
 * touches non-synthetic patient accounts.
 */
async function main() {
  const resetTransient = process.argv.includes('--reset-transient');
  const confirmDisposableFlag = process.argv.includes('--confirm-disposable-eval-reset');
  const rotatePasswords =
    process.argv.includes('--rotate-passwords') || process.env.ROTATE_DEMO_PASSWORDS === 'true';

  try {
    const identityRows = await prisma.$queryRawUnsafe<
      Array<{ db: string; role: string; rolsuper: boolean; rolbypassrls: boolean }>
    >(
      `SELECT
        current_database() AS db,
        current_user AS role,
        COALESCE(r.rolsuper, false) AS rolsuper,
        COALESCE(r.rolbypassrls, false) AS rolbypassrls
      FROM pg_roles r
      WHERE r.rolname = current_user`,
    );

    const identity = identityRows?.[0];
    const verified = assertSafeEvaluationTarget({
      env: process.env,
      databaseUrl: process.env.DATABASE_URL,
      actualDatabaseName: identity?.db,
      actualRoleName: identity?.role,
      isSuperuser: Boolean(identity?.rolsuper),
      hasBypassRls: Boolean(identity?.rolbypassrls),
      resetTransient,
      confirmDisposableFlag,
    });

    console.log('[Evaluation Restore] Target verified:', {
      appEnv: verified.appEnv,
      databaseName: verified.databaseName,
      roleName: verified.roleName,
      resetTransient: verified.resetTransient,
    });

    const result = await ensureStagingDemoDoctor(prisma, { rotatePasswords });

    if (resetTransient && result.success) {
      const patient3Summary = result.syntheticPatients?.find((p) => p.email === DEMO_PATIENT3_EMAIL);
      if (patient3Summary?.id) {
        await withTenantTransaction(
          prisma,
          { userId: patient3Summary.id, patientId: patient3Summary.id, role: 'PATIENT' },
          async (tx: any) => {
            const pendingCount = await tx.agentAction.count({
              where: {
                toolName: 'tool_draft_care_proposal',
                status: 'PENDING_CLINICIAN_APPROVAL',
                plan: { targetPatientId: patient3Summary.id },
              },
            });
            if (pendingCount === 0) {
              const now = Date.now();
              const expiresAt = new Date(now + 7 * 24 * 60 * 60 * 1000);
              await tx.agentPlan.create({
                data: {
                  userId: patient3Summary.id,
                  targetPatientId: patient3Summary.id,
                  userIntent: 'REVISE_CARE_PLAN',
                  explanation: `${SYNTHETIC_DEMO_BANNER}. Restored pending advisory proposal for clinician evaluation.`,
                  highestRiskTier: 'HIGH_RISK',
                  status: 'PENDING_CLINICIAN_APPROVAL',
                  version: 1,
                  actionCount: 1,
                  expiresAt,
                  actions: {
                    create: [
                      {
                        toolName: 'tool_draft_care_proposal',
                        parameters: JSON.stringify({
                          proposalType: 'TARGET_GLUCOSE_RANGE_REVISION',
                          title: `Review Target Fasting Glucose Range for ${DEMO_PATIENT3_NAME}`,
                          rationale: `${SYNTHETIC_DEMO_BANNER}. Restored advisory proposal awaiting clinician rationale and decision.`,
                          proposedDetails: {
                            currentFastingTarget: '80-130 mg/dL',
                            suggestedFastingTarget: '90-140 mg/dL',
                          },
                        }),
                        riskTier: 'HIGH_RISK',
                        status: 'PENDING_CLINICIAN_APPROVAL',
                        idempotencyKey: `staging_restore_proposal_${crypto.randomUUID()}`,
                        expiresAt,
                      },
                    ],
                  },
                },
              });
            }
          },
        );
      }
    }

    console.log('[Evaluation Restore] Seed state:', {
      success: result.success,
      actionTaken: result.actionTaken,
      doctorEmail: result.doctorEmail,
      hasPatientLink: result.hasPatientLink,
      syntheticPatients: result.syntheticPatients?.map((p) => p.email),
      stats: result.stats,
    });

    if (!result.success) {
      process.exitCode = 1;
    }
  } catch (err: any) {
    console.error('[Evaluation Restore] Refused or failed:', err?.message || err);
    process.exitCode = 1;
  } finally {
    await prisma.$disconnect();
  }
}

main();
