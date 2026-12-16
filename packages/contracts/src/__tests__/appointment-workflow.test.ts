import { describe, expect, it } from 'vitest';
import {
  assessIntakeCompletion,
  clinicLocalDateTimeToInstant,
  formatClinicDateTime,
  parseStoredIntakeAnswers,
  PRE_VISIT_QUESTIONNAIRE_QUESTIONS,
  serializeIntakeAnswers,
} from '../appointments';

describe('pre-visit intake completion', () => {
  it('reports blank intake as incomplete', () => {
    expect(assessIntakeCompletion({})).toMatchObject({ status: 'incomplete', requiredAnswered: 0 });
  });

  it('distinguishes partial required answers from complete required answers', () => {
    const requiredIds = PRE_VISIT_QUESTIONNAIRE_QUESTIONS.filter((question) => question.required).map((question) => question.id);
    expect(assessIntakeCompletion({ [requiredIds[0]]: 'YES' }).status).toBe('partially_completed');
    const answers = Object.fromEntries(requiredIds.map((id) => [id, 'SYNTHETIC_TEST_ANSWER']));
    expect(assessIntakeCompletion(answers)).toMatchObject({ status: 'completed', requiredAnswered: requiredIds.length });
  });

  it('does not require fabricated glucose measurements', () => {
    const question = PRE_VISIT_QUESTIONNAIRE_QUESTIONS.find((item) => item.id === 'recent_glucose_results');
    expect(question?.required).toBe(false);
    const requiredAnswers = Object.fromEntries(PRE_VISIT_QUESTIONNAIRE_QUESTIONS.filter((item) => item.required).map((item) => [item.id, 'SYNTHETIC_TEST_ANSWER']));
    expect(assessIntakeCompletion(requiredAnswers).status).toBe('completed');
  });

  it('saves answers and reopens them with a recomputed completion status', () => {
    const answers = { known_diabetes: 'NO', recent_glucose_results: '' };
    const stored = serializeIntakeAnswers(answers, '2026-12-08T10:00:00.000Z');
    const reopened = parseStoredIntakeAnswers(stored);
    expect(reopened.known_diabetes).toBe('NO');
    expect((reopened._intake as { status: string }).status).toBe('partially_completed');
    expect((reopened._intake as { savedAt: string }).savedAt).toBe('2026-12-08T10:00:00.000Z');
  });
});

describe('clinic appointment time conversion', () => {
  it('renders one UTC instant identically for patient and doctor clinic views', () => {
    const appointmentInstant = '2026-01-05T03:30:00.000Z';
    const patientView = formatClinicDateTime(appointmentInstant, 'Asia/Kolkata');
    const doctorView = formatClinicDateTime(appointmentInstant, 'Asia/Kolkata');
    expect(patientView).toBe(doctorView);
    expect(patientView).toContain('09:00 am');
  });

  it('resolves clinic wall time to the same UTC instant', () => {
    expect(clinicLocalDateTimeToInstant('2026-01-05', '09:00', 'Asia/Kolkata').toISOString())
      .toBe('2026-01-05T03:30:00.000Z');
  });

  it('rejects DST gaps and deterministically resolves repeated local times', () => {
    expect(() => clinicLocalDateTimeToInstant('2026-03-29', '01:30', 'Europe/London')).toThrow(/does not exist/);
    expect(clinicLocalDateTimeToInstant('2026-10-25', '01:30', 'Europe/London').toISOString())
      .toBe('2026-10-25T00:30:00.000Z');
  });
});
