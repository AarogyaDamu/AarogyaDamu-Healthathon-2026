import { Request, Response, NextFunction } from 'express';
import { AuthenticatedRequest } from './auth';
import { emitAuthDiagnostic } from '../audit/authDiagnostics';

export function requireClinician(req: Request, res: Response, next: NextFunction): void {
  const user = (req as AuthenticatedRequest).user;
  if (!user?.isClinician) {
    emitAuthDiagnostic({
      event: 'ROLE_VALIDATION_FAILURE',
      req,
      subject: user?.id,
      detailCode: 'NON_CLINICIAN_ACCESS_DENIED',
    });
    res.status(403).json({ error: 'An authorized clinician account is required.' });
    return;
  }
  next();
}
