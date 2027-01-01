import { ERROR_CODES } from '../contract/reasons/error-codes';
import type { LiveChange } from '../live/change';
import { LiveHub } from '../live/live.hub';
import { RunEntity, StepStatEntity } from './entities';
import { database, rowsOf, run, visitRow } from './step-status.spec-helpers';
import { RunRepository } from './runs/run.repository';
import { repositoryVisit } from './repository.spec-helpers';
import { VisitRepository } from './visits/visit.repository';
import { followRun, latestStatuses, setOpenStatus, StepStatuses, storeFinishedVisit } from './step-status';

describe('step status door of the code review', () => {
  /** The rows of a run's steps that the live side was told of, in the order they changed. */
  function told(): { live: LiveHub; changed: LiveChange[] } {
    const live = new LiveHub();
    const changed: LiveChange[] = [];
    live.onChanged((change) => changed.push(change));
    return { live, changed };
  }

  it('writes a reviewer row preparing then running, the report on the code-review row, and nothing for another step', async () => {
    const { db, data } = await database();
    try {
      const saved = await data
        .getRepository(RunEntity)
        .save(run('run-admit', { currentStep: 'code-review' }) as RunEntity);
      const statuses = new StepStatuses(data);
      await statuses.admit(saved, 'code-review-code');
      await statuses.launched(saved, 'code-review-code');
      await statuses.admit(saved, 'code-review-report');
      await statuses.launched(saved, 'code-review-report');
      await statuses.admit(saved, 'implement');
      await statuses.launched(saved, 'implement');
      expect(await rowsOf(data, saved.id)).toEqual([
        { step: 'code-review-code', status: 'running', finished: false },
        { step: 'code-review', status: 'running', finished: false },
      ]);
    } finally {
      await db.close();
    }
  });

  it('reads the code-review row preparing when the run enters it, and running only once the report launches', async () => {
    const { db, data } = await database();
    try {
      const saved = await data
        .getRepository(RunEntity)
        .save(run('run-enter', { currentStep: 'code-review' }) as RunEntity);
      await data.transaction((manager) =>
        followRun(manager, { status: 'running', currentStep: 'implement', activeAttempt: null }, saved),
      );
      expect((await latestStatuses(data.manager, [saved.id])).get(saved.id)?.get('code-review')).toBe('preparing');
      await new StepStatuses(data).launched(saved, 'code-review-report');
      expect((await latestStatuses(data.manager, [saved.id])).get(saved.id)?.get('code-review')).toBe('running');
    } finally {
      await db.close();
    }
  });

  it('tells a changed row once, and a repeated admission tells nobody', async () => {
    const { db, data } = await database();
    try {
      const saved = await data
        .getRepository(RunEntity)
        .save(run('run-tell', { currentStep: 'code-review' }) as RunEntity);
      const { live, changed } = told();
      const statuses = new StepStatuses(data, live);
      await statuses.admit(saved, 'code-review-code');
      await statuses.admit(saved, 'code-review-code');
      expect(changed).toEqual([{ kind: 'status', key: 'run-tell', step: 'code-review-code' }]);
    } finally {
      await db.close();
    }
  });

  it('writes nothing for a reviewer once the run is stopped, and settles the reviewers with no result', async () => {
    const { db, data } = await database();
    try {
      const saved = await data
        .getRepository(RunEntity)
        .save(run('run-cut', { currentStep: 'code-review' }) as RunEntity);
      const statuses = new StepStatuses(data);
      await statuses.admit(saved, 'code-review-code');
      await data.getRepository(RunEntity).update(saved.id, { status: 'stopped' });
      await statuses.settleReviewers(saved);
      await statuses.launched(saved, 'code-review-code');
      // The cut reviewer had no visit: its row is removed, and no visit is stored for it.
      expect(await rowsOf(data, saved.id)).toEqual([]);
    } finally {
      await db.close();
    }
  });

  it('keeps a stopped reviewer with an earlier visit at its word, and a running one with no visit failed', async () => {
    const { db, data } = await database();
    try {
      const saved = await data
        .getRepository(RunEntity)
        .save(run('run-earlier', { currentStep: 'code-review' }) as RunEntity);
      await data.transaction(async (manager) => {
        await storeFinishedVisit(manager.getRepository(StepStatEntity), visitRow(saved.id, 'code-review-code', 'done'));
        await setOpenStatus(manager, saved.id, 'code-review-code', 'running');
        await setOpenStatus(manager, saved.id, 'code-review-behavior', 'running');
      });
      await data.getRepository(RunEntity).update(saved.id, { status: 'stopped' });
      await new StepStatuses(data).settleReviewers(saved);
      const latest = (await latestStatuses(data.manager, [saved.id])).get(saved.id);
      expect(latest).toEqual(
        new Map([
          ['code-review-code', 'done'],
          ['code-review-behavior', 'failed'],
        ]),
      );
      expect((await rowsOf(data, saved.id)).some((row) => ['preparing', 'running'].includes(row.status))).toBe(false);
    } finally {
      await db.close();
    }
  });

  it('writes a kept return as returned at the round open, whatever its cut row read', async () => {
    const { db, data } = await database();
    try {
      const saved = await data
        .getRepository(RunEntity)
        .save(run('run-kept-return', { currentStep: 'code-review' }) as RunEntity);
      const statuses = new StepStatuses(data);
      await statuses.admit(saved, 'code-review-code');
      await statuses.launched(saved, 'code-review-code');
      await statuses.settleReviewers(saved);
      expect((await latestStatuses(data.manager, [saved.id])).get(saved.id)?.get('code-review-code')).toBe('failed');
      await statuses.openRound(saved, {
        working: [],
        reportDue: false,
        reviewers: [{ step: 'code-review-code', status: 'returned' }],
      });
      expect((await latestStatuses(data.manager, [saved.id])).get(saved.id)?.get('code-review-code')).toBe('returned');
    } finally {
      await db.close();
    }
  });

  it('writes the round open: the code-review row waiting and each ok reviewer done, and nothing after a Stop', async () => {
    const { db, data } = await database();
    try {
      const saved = await data
        .getRepository(RunEntity)
        .save(run('run-round', { currentStep: 'code-review' }) as RunEntity);
      const statuses = new StepStatuses(data);
      await storeFinishedVisit(
        data.getRepository(StepStatEntity),
        visitRow(saved.id, 'code-review-requirements', 'done'),
      );
      await statuses.openRound(saved, {
        working: ['code-review-behavior'],
        reportDue: false,
        reviewers: [{ step: 'code-review-requirements', status: 'done' }],
      });
      expect((await latestStatuses(data.manager, [saved.id])).get(saved.id)).toEqual(
        new Map([
          ['code-review-requirements', 'done'],
          ['code-review-behavior', 'preparing'],
          ['code-review', 'waiting'],
        ]),
      );
      await data.getRepository(RunEntity).update(saved.id, { status: 'stopped' });
      await statuses.openRound(saved, {
        working: ['code-review-code'],
        reportDue: true,
        reviewers: [{ step: 'code-review-requirements', status: 'done' }],
      });
      expect((await latestStatuses(data.manager, [saved.id])).get(saved.id)?.has('code-review-code')).toBe(false);
    } finally {
      await db.close();
    }
  });

  it('stores a working reviewer preparing with and without an earlier visit, and keeps the visit finished', async () => {
    const { db, data } = await database();
    try {
      const saved = await data
        .getRepository(RunEntity)
        .save(run('run-working', { currentStep: 'code-review' }) as RunEntity);
      await storeFinishedVisit(data.getRepository(StepStatEntity), visitRow(saved.id, 'code-review-code', 'done'));
      await new StepStatuses(data).openRound(saved, {
        working: ['code-review-code', 'code-review-behavior'],
        reportDue: false,
        reviewers: [],
      });
      expect((await latestStatuses(data.manager, [saved.id])).get(saved.id)).toEqual(
        new Map([
          ['code-review-code', 'preparing'],
          ['code-review-behavior', 'preparing'],
          ['code-review', 'waiting'],
        ]),
      );
      expect((await rowsOf(data, saved.id)).filter((row) => row.finished)).toEqual([
        { step: 'code-review-code', status: 'done', finished: true },
      ]);
    } finally {
      await db.close();
    }
  });

  it('turns the waiting row of a reviewer whose host did not answer into preparing when the retried round opens', async () => {
    const { db, data } = await database();
    try {
      const saved = await data
        .getRepository(RunEntity)
        .save(run('run-retry', { currentStep: 'code-review' }) as RunEntity);
      const outage = {
        ...visitRow(saved.id, 'code-review-code', 'interrupted'),
        killReason: ERROR_CODES.HOST_UNAVAILABLE,
      };
      await storeFinishedVisit(data.getRepository(StepStatEntity), outage);
      expect((await latestStatuses(data.manager, [saved.id])).get(saved.id)?.get('code-review-code')).toBe('waiting');
      await new StepStatuses(data).openRound(saved, {
        working: ['code-review-code', 'code-review-behavior'],
        reportDue: false,
        reviewers: [],
      });
      expect((await latestStatuses(data.manager, [saved.id])).get(saved.id)).toEqual(
        new Map([
          ['code-review-code', 'preparing'],
          ['code-review-behavior', 'preparing'],
          ['code-review', 'waiting'],
        ]),
      );
    } finally {
      await db.close();
    }
  });

  it('stores a report-only round as the code-review row waiting, with no reviewer row', async () => {
    const { db, data } = await database();
    try {
      const saved = await data
        .getRepository(RunEntity)
        .save(run('run-report-only', { currentStep: 'code-review' }) as RunEntity);
      await new StepStatuses(data).openRound(saved, { working: [], reportDue: true, reviewers: [] });
      expect((await latestStatuses(data.manager, [saved.id])).get(saved.id)).toEqual(
        new Map([['code-review', 'waiting']]),
      );
    } finally {
      await db.close();
    }
  });

  it('settles the reviewers of a dead process recovered by finalize, and a late launch changes nothing', async () => {
    const { db, data } = await database();
    try {
      const runs = db.app.get(RunRepository);
      const visits = db.app.get(VisitRepository);
      const started = await runs.begin('R-dead', 'code-review');
      const attempt = started.activeAttempt as string;
      const statuses = new StepStatuses(data);
      await statuses.admit(started, 'code-review-requirements');
      await statuses.admit(started, 'code-review-code');
      await statuses.launched(started, 'code-review-code');
      await statuses.admit(started, 'code-review-behavior');
      await statuses.launched(started, 'code-review-behavior');
      started.status = 'failed';
      await visits.finalize(attempt, started, { ...repositoryVisit(), step: 'code-review', status: 'failed' });
      await statuses.launched(started, 'code-review-requirements');
      const rows = await rowsOf(data, started.id);
      // The reviewers have no finished row: none of them has a visit. The admitted one with no launch is removed; the
      // launched ones have no visit and read failed.
      expect(rows.filter((row) => row.finished).map((row) => row.step)).toEqual(['code-review']);
      expect(rows.filter((row) => !row.finished && row.step.startsWith('code-review-'))).toEqual([
        { step: 'code-review-code', status: 'failed', finished: false },
        { step: 'code-review-behavior', status: 'failed', finished: false },
      ]);
      expect(rows.some((row) => ['preparing', 'running'].includes(row.status))).toBe(false);
      expect((await runs.findRun('R-dead'))?.status).toBe('failed');
    } finally {
      await db.close();
    }
  });
});
