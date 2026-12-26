import { getRepositoryToken } from '@nestjs/typeorm';
import { DataSource, type Repository } from 'typeorm';
import { meterDatabase } from '../../api/database-meter.spec-helpers';
import { AppConfig } from '../../config/env/env';
import { testEnv } from '../../config/env/env.spec-helpers';
import { PersonalTokenEntity, PersonEntity } from '../../history/accounts/people-entities';
import { repositoryDatabase } from '../../history/repository.spec-helpers';
import { PeopleService } from './people.service';
import { PersonalTokens } from '../tokens/personal-tokens.service';

async function withPeople(
  env: Partial<ReturnType<typeof testEnv>>,
  body: (
    people: PeopleService,
    tokens: PersonalTokens,
    db: Awaited<ReturnType<typeof repositoryDatabase>>,
  ) => Promise<void>,
): Promise<void> {
  const db = await repositoryDatabase();
  try {
    const tokens = new PersonalTokens(
      db.clock,
      new AppConfig(testEnv({ SWARMLOOP_ROOT: db.root, ...env })),
      db.app.get<Repository<PersonalTokenEntity>>(getRepositoryToken(PersonalTokenEntity)),
    );
    const people = new PeopleService(
      db.clock,
      tokens,
      db.app.get<Repository<PersonEntity>>(getRepositoryToken(PersonEntity)),
    );
    await body(people, tokens, db);
  } finally {
    await db.close();
  }
}

describe('PeopleService', () => {
  it('makes the first person seen an admin and later ones members', () =>
    withPeople({}, async (people) => {
      await people.seen('ann');
      await people.seen('bob');
      await people.seen('bob');
      expect(await people.list()).toMatchObject([
        { login: 'ann', role: 'admin' },
        { login: 'bob', role: 'member' },
      ]);
      expect(await people.roleOf('nobody')).toBe('member');
      expect(await people.isAdmin('ann')).toBe(true);
    }));

  it('stores the photo of a new and an existing person, and a sign-in without one keeps it', () =>
    withPeople({}, async (people) => {
      await people.seen('ann', 'https://avatars.test/ann.png');
      expect(await people.avatarOf('ann')).toBe('https://avatars.test/ann.png');
      await people.seen('ann');
      expect(await people.avatarOf('ann')).toBe('https://avatars.test/ann.png');
      await people.seen('ann', 'https://avatars.test/ann-2.png');
      expect(await people.avatarOf('ann')).toBe('https://avatars.test/ann-2.png');
      await people.seen('bob');
      expect(await people.avatarOf('bob')).toBeNull();
      expect(await people.avatarOf('nobody')).toBeNull();
    }));

  it('reads a person it found once no more, still saves a new photo, and still makes the first person the admin', () =>
    withPeople({}, async (people, _tokens, db) => {
      const meter = meterDatabase(db.app.get(DataSource));
      await people.seen('ann');
      expect((await meter.measure(() => people.seen('ann'))).statements).toBe(0);
      const photo = await meter.measure(() => people.seen('ann', 'https://avatars.test/ann-2.png'));
      expect(photo.statements).toBeGreaterThan(0);
      expect(await people.avatarOf('ann')).toBe('https://avatars.test/ann-2.png');
      await people.seen('bob');
      expect(await people.roleOf('ann')).toBe('admin');
      expect(await people.roleOf('bob')).toBe('member');
      await db.app.get<Repository<PersonEntity>>(getRepositoryToken(PersonEntity)).save({
        login: 'cy',
        role: 'member',
        createdAt: db.clock.iso(),
        envTokenImportedAt: null,
      });
      expect((await meter.measure(() => people.seen('cy'))).statements).toBeGreaterThan(0);
      expect((await meter.measure(() => people.seen('cy'))).statements).toBe(0);
    }));

  it('lets an admin change roles and refuses a member, an unknown login and the last admin', () =>
    withPeople({}, async (people) => {
      await people.seen('ann');
      await people.seen('bob');
      await expect(people.setRole('bob', 'ann', 'member')).rejects.toThrow('only an admin can change roles');
      await expect(people.setRole('ann', 'zed', 'admin')).rejects.toThrow('no such person');
      await expect(people.setRole('ann', 'ann', 'member')).rejects.toThrow('one admin must stay');
      await people.setRole('ann', 'bob', 'admin');
      await people.setRole('bob', 'ann', 'member');
      expect(await people.list()).toMatchObject([
        { login: 'ann', role: 'member' },
        { login: 'bob', role: 'admin' },
      ]);
    }));

  it('imports SWARMLOOP_TOKEN, even a short one, when it makes the first admin', () =>
    withPeople({ SWARMLOOP_TOKEN: 'short' }, async (people, tokens) => {
      await people.seen('ann');
      await people.seen('bob');
      expect((await tokens.tokenOf('short'))?.login).toBe('ann');
      expect(await tokens.list('ann')).toMatchObject([{ name: 'from SWARMLOOP_TOKEN', expiresAt: null }]);
      expect(await tokens.list('bob')).toEqual([]);
    }));

  it('does not import a revoked SWARMLOOP_TOKEN again at the next start', () =>
    withPeople({ SWARMLOOP_TOKEN: 'short' }, async (people, tokens) => {
      await people.seen('ann');
      const [imported] = await tokens.list('ann');
      await tokens.revoke('ann', imported.id);
      await people.onModuleInit();
      expect(await tokens.tokenOf('short')).toBeNull();
    }));

  it('imports SWARMLOOP_TOKEN on start when an admin exists and does nothing when none does', () =>
    withPeople({ SWARMLOOP_TOKEN: 'short' }, async (people, tokens, db) => {
      await people.onModuleInit();
      expect(await tokens.tokenOf('short')).toBeNull();
      await db.app.get<Repository<PersonEntity>>(getRepositoryToken(PersonEntity)).save({
        login: 'ann',
        role: 'admin',
        createdAt: db.clock.iso(),
        envTokenImportedAt: null,
      });
      await people.onModuleInit();
      expect((await tokens.tokenOf('short'))?.login).toBe('ann');
    }));
});
