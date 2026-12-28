import 'reflect-metadata';
import { BadRequestException } from '@nestjs/common';
import { mkdtemp } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { ERROR_CODES } from '../../contract/reasons/error-codes';
import { RunRepository } from '../../history/runs/run.repository';
import { save } from '../../testing/runs.spec-helpers';
import { seededBoot } from '../runs-boot.spec-helpers';
import { RunCommandsService } from './run-commands.service';
import { httpStatus } from '../runs.controller';

describe('run commands answer the typed outcome of a start', () => {
  it('answers done when a start finds the run done', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-outcome-done-'));
    const pipeline = { startDetached: jest.fn().mockResolvedValue({ kind: 'done' }) };
    const app = await seededBoot(root, pipeline);
    try {
      const result = await app
        .get(RunCommandsService)
        .start({ key: 'proj-20', prompt: 'Ship the field', projects: ['app'] });
      expect(result).toEqual({ key: 'proj-20', status: 'done' });
      expect(httpStatus(result)).toBe(200);
    } finally {
      await app.close();
    }
  });

  it('refuses a start of a busy run with the 409 of RUN_BUSY', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-outcome-busy-'));
    const pipeline = {
      startDetached: jest.fn().mockResolvedValue({
        kind: 'refused',
        message: 'proj-21 is already running',
        code: ERROR_CODES.RUN_BUSY,
      }),
    };
    const app = await seededBoot(root, pipeline);
    try {
      await expect(
        app.get(RunCommandsService).start({ key: 'proj-21', prompt: 'Ship the field', projects: ['app'] }),
      ).rejects.toThrow(expect.objectContaining({ response: expect.objectContaining({ code: ERROR_CODES.RUN_BUSY }) }));
    } finally {
      await app.close();
    }
  });

  it('refuses any other refused start with a 400', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-outcome-refused-'));
    const pipeline = {
      startDetached: jest.fn().mockResolvedValue({ kind: 'refused', message: 'prompt is missing' }),
    };
    const app = await seededBoot(root, pipeline);
    try {
      await expect(
        app.get(RunCommandsService).start({ key: 'proj-22', prompt: 'Ship the field', projects: ['app'] }),
      ).rejects.toThrow(BadRequestException);
    } finally {
      await app.close();
    }
  });

  it('answers stopped for a replay that stopped the run, and never started', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-outcome-stopped-'));
    const pipeline = { startDetached: jest.fn(), replay: jest.fn().mockResolvedValue({ kind: 'stopped' }) };
    const app = await seededBoot(root, pipeline);
    try {
      await save(app.get(RunRepository), 'proj-23', 'implement-improve', 'failed');
      const result = await app.get(RunCommandsService).replay('proj-23', 'implement', 'Use the other parser');
      expect(result).toEqual({ key: 'proj-23', status: 'stopped' });
      expect(result.status).not.toBe('started');
      expect(httpStatus(result)).toBe(200);
    } finally {
      await app.close();
    }
  });

  it('answers the reason a wait gives as the status of the run', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-outcome-waits-'));
    const pipeline = {
      startDetached: jest.fn(),
      replay: jest.fn().mockResolvedValue({ kind: 'waits', for: 'waits for the running step to end' }),
    };
    const app = await seededBoot(root, pipeline);
    try {
      await save(app.get(RunRepository), 'proj-24', 'implement-improve', 'failed');
      const result = await app.get(RunCommandsService).replay('proj-24', 'implement', 'Use the other parser');
      expect(result).toEqual({ key: 'proj-24', status: 'waits for the running step to end' });
    } finally {
      await app.close();
    }
  });
});
