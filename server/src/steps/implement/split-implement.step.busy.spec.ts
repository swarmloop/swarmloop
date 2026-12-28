import 'reflect-metadata';
import { ERROR_CODES } from '../../contract/reasons/error-codes';
import { runBusy } from '../../history/commands/run-busy';
import { ARTIFACTS } from '../contract/artifacts';
import { DocumentRepository } from '../../history/documents/document.repository';
import { storedState } from '../../history/run-state';
import { CommandService } from '../../pipeline/commands/command.service';
import { PERSON_RESUME } from '../../pipeline/commands/resume-sender';
import type { TestApp } from '../../testing/test-app';
import {
  KEY,
  child,
  lostClaim,
  parentState,
  pass,
  refuseStarts,
  seedParent,
  settle,
  statuses,
  task,
  work,
  world,
} from './split-implement.spec-helpers';

const PART = `${KEY}-a`;

const partStart = async (app: TestApp) => app.app.get(DocumentRepository).latestBody(PART, ARTIFACTS.partStart.kind);

/** Refuses what reaches the part until the returned function is called. */
type Refusal = (app: TestApp) => Promise<() => void>;

/** The refusal as the handler of the part's start meets it: the start answers it, or the claim of the run was lost. */
const AT_START: [string, Refusal][] = [
  [
    'the start answers already running',
    async (app) =>
      refuseStarts(app, PART, () =>
        Promise.resolve({ kind: 'refused', message: `${PART} is already running`, code: ERROR_CODES.RUN_BUSY }),
      ),
  ],
  [
    'the claim of the run was lost to another start',
    async (app) => {
      const lost = await lostClaim(app);
      return refuseStarts(app, PART, () => Promise.reject(lost));
    },
  ],
];

/** The refusal as the door meets it: the part is held when the resume is accepted. */
const AT_DOOR: [string, Refusal] = [
  'the door refuses the resume',
  async (app) => {
    const commands = app.app.get(CommandService);
    const accept = commands.accept.bind(commands);
    let refusing = true;
    jest.spyOn(commands, 'accept').mockImplementation((type, key, ...rest) => {
      if (refusing && type === 'resume' && key === PART) return Promise.reject(runBusy(key));
      return accept(type, key, ...rest);
    });
    return () => void (refusing = false);
  },
];

describe('a part that is already running when its epic sends it a start', () => {
  let app: TestApp;

  afterEach(async () => {
    jest.restoreAllMocks();
    await app.close();
  });

  it.each(AT_START)(
    'holds the launch of a part when %s: the epic waits, and its next pass launches the part',
    async (_name, refuse) => {
      const built = await world();
      app = built.app;
      await seedParent(app, [task('a')]);
      const release = await refuse(app);

      await pass(app);

      expect(built.launched).toEqual([]);
      expect(await partStart(app)).toContain('"type":"start"');
      expect(await statuses(app)).toEqual({ a: 'running' });
      expect((await parentState(app)).state).toBe('waiting');
      expect((await parentState(app)).reason).toMatchObject({ code: ERROR_CODES.SUBTASKS_RUNNING });

      release();
      await pass(app);

      expect(built.launched).toContain(PART);
      expect(await partStart(app)).toBe('');
      expect((await parentState(app)).state).toBe('waiting');
    },
  );

  it.each([...AT_START, AT_DOOR])(
    "holds a person's resume of a stopped part when %s: the epic waits, and its next pass sends the resume",
    async (_name, refuse) => {
      const built = await world();
      app = built.app;
      await seedParent(app, [task('a')]);
      await pass(app);
      await work(app, 'a');
      await app.app.get(CommandService).submit('stop', KEY, {});
      const release = await refuse(app);

      await app.app.get(CommandService).submit('resume', KEY, { ...PERSON_RESUME });
      await settle(app);

      expect(await partStart(app)).toContain('"type":"resume"');
      expect(storedState(await child(app, 'a')).state).toBe('stopped');
      expect((await parentState(app)).state).toBe('waiting');
      const launches = built.launched.length;

      release();
      await pass(app);

      expect(await partStart(app)).toBe('');
      expect(built.launched.length).toBeGreaterThan(launches);
    },
  );

  it('fails the epic as before when the start of a part is refused for any other reason', async () => {
    const built = await world();
    app = built.app;
    await seedParent(app, [task('a')]);
    refuseStarts(app, PART, () => Promise.resolve({ kind: 'refused', message: `${PART} is already running here` }));

    await pass(app);

    expect((await parentState(app)).state).toBe('failed');
    expect(await partStart(app)).toBeNull();
  });
});
