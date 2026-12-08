import { ConflictException } from '@nestjs/common';
import { ERROR_CODES } from '../../contract/reasons/error-codes';
import type { RunEntity } from '../entities';

/** The one refusal of a start of a run that is already running: a 409 with code RUN_BUSY, wherever a start meets it. */
export function runBusy(key: string, run?: Pick<RunEntity, 'revision'>): ConflictException {
  return new ConflictException({
    statusCode: 409,
    message: `${key} is already running`,
    error: 'Conflict',
    code: ERROR_CODES.RUN_BUSY,
    state: 'working',
    ...(run ? { revision: run.revision } : {}),
  });
}

/** True for the refusal of `runBusy`: the run is held, in flight, or another start took it first. */
export function refusedAsBusy(error: unknown): boolean {
  if (!(error instanceof ConflictException)) return false;
  const response = error.getResponse();
  return typeof response === 'object' && (response as { code?: unknown }).code === ERROR_CODES.RUN_BUSY;
}
