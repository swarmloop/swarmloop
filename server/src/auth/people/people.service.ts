import {
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  type OnModuleInit,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Clock } from '../../core/clock';
import type { PersonView, Role } from '../../contract/people/people';
import { PersonEntity } from '../../history/accounts/people-entities';
import { PersonalTokens } from '../tokens/personal-tokens.service';

function viewOf(person: PersonEntity): PersonView {
  return { login: person.login, role: person.role as Role, createdAt: person.createdAt };
}

/** The people of the server and their roles. The first person is an admin; one admin always stays. */
@Injectable()
export class PeopleService implements OnModuleInit {
  /** The logins found or created since the start; nobody leaves the table, so the set cannot go stale. */
  private readonly held = new Set<string>();

  constructor(
    private readonly clock: Clock,
    private readonly tokens: PersonalTokens,
    @InjectRepository(PersonEntity) private readonly people: Repository<PersonEntity>,
  ) {}

  /** The first admin owns `SWARMLOOP_TOKEN` from the start of the server. */
  async onModuleInit(): Promise<void> {
    const [first] = await this.people.find({
      where: { role: 'admin' },
      order: { createdAt: 'ASC', login: 'ASC' },
      take: 1,
    });
    if (first) {
      await this.importEnvToken(first);
    }
  }

  /** Imports `SWARMLOOP_TOKEN` once: a person who revoked it does not get it back at the next start. */
  private async importEnvToken(person: PersonEntity): Promise<void> {
    if (person.envTokenImportedAt) {
      return;
    }
    await this.tokens.adoptEnvToken(person.login);
    await this.people.save({ ...person, envTokenImportedAt: this.clock.iso() });
  }

  /**
   * Records a login: the first time as an admin when no admin exists, else a member. A photo is stored at every
   * login; a call without one keeps the stored photo. A login found or saved once is not looked up again unless a
   * photo comes with the call.
   */
  async seen(login: string, avatarUrl?: string): Promise<void> {
    if (!avatarUrl && this.held.has(login)) {
      return;
    }
    const known = await this.people.findOneBy({ login });
    if (known) {
      if (avatarUrl && known.avatarUrl !== avatarUrl) {
        await this.people.save({ ...known, avatarUrl });
      }
      this.held.add(login);
      return;
    }
    const first = !(await this.people.existsBy({ role: 'admin' }));
    const person = await this.people.save({
      login,
      role: first ? 'admin' : 'member',
      createdAt: this.clock.iso(),
      envTokenImportedAt: null,
      avatarUrl: avatarUrl ?? null,
    });
    this.held.add(login);
    if (first) {
      await this.importEnvToken(person);
    }
  }

  async roleOf(login: string): Promise<Role> {
    return ((await this.people.findOneBy({ login }))?.role as Role | undefined) ?? 'member';
  }

  /** The photo stored at the person's latest login, or null. */
  async avatarOf(login: string): Promise<string | null> {
    return (await this.people.findOneBy({ login }))?.avatarUrl ?? null;
  }

  async isAdmin(login: string): Promise<boolean> {
    return (await this.roleOf(login)) === 'admin';
  }

  async list(): Promise<PersonView[]> {
    return (await this.people.find({ order: { createdAt: 'ASC', login: 'ASC' } })).map(viewOf);
  }

  /** An admin changes the role of a person; the last admin cannot be taken back. */
  async setRole(actor: string, login: string, role: Role): Promise<PersonView> {
    if (!(await this.isAdmin(actor))) {
      throw new ForbiddenException('only an admin can change roles');
    }
    const person = await this.people.findOneBy({ login });
    if (!person) {
      throw new NotFoundException('no such person');
    }
    if (person.role === 'admin' && role !== 'admin' && (await this.people.countBy({ role: 'admin' })) <= 1) {
      throw new ConflictException('one admin must stay');
    }
    return viewOf(await this.people.save({ ...person, role }));
  }
}
