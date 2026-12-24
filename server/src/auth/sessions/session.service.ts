import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { randomBytes } from 'crypto';
import { LessThanOrEqual, Repository } from 'typeorm';
import { Clock } from '../../core/clock';
import { SessionEntity } from '../../history/accounts/session.entity';

export const SESSION_COOKIE = 'swarmloop_session';
export const SESSION_DAYS = 14;

/** The id in the session cookie of a `Cookie` header. */
export function sessionIdOf(cookieHeader: string | undefined): string | null {
  return cookieValue(cookieHeader, SESSION_COOKIE);
}

export function cookieValue(cookieHeader: string | undefined, name: string): string | null {
  for (const part of (cookieHeader ?? '').split(';')) {
    const [key, ...value] = part.trim().split('=');
    if (key === name) {
      return value.join('=') || null;
    }
  }
  return null;
}

/** A session's expiry moves at most once in this time. */
const RENEW_AFTER_MS = 24 * 3600 * 1000;

/**
 * Login sessions: a random id, the person, and 14 days from the last request that renewed it.
 * The one writer of the sessions table holds a live session by its id after its first read, and a sign-out,
 * an expiry and a renewal change the held copy at once. A restart holds nothing: the database stays the owner.
 */
@Injectable()
export class SessionService {
  /** The read of each session found, by id; a request that comes while it is read waits for the same read. */
  private readonly held = new Map<string, Promise<SessionEntity | null>>();

  constructor(
    private readonly clock: Clock,
    @InjectRepository(SessionEntity) private readonly sessions: Repository<SessionEntity>,
  ) {}

  async create(user: string, provider: string): Promise<SessionEntity> {
    const now = this.clock.iso();
    await this.sessions.delete({ expiresAt: LessThanOrEqual(now) });
    await this.dropExpired(now);
    return this.sessions.save({ id: randomBytes(32).toString('hex'), user, provider, expiresAt: this.expiryFromNow() });
  }

  /**
   * Moves the expiry of a session in use to 14 days from now when it is more than a day short of that.
   * Returns the new expiry, or null when this call wrote nothing.
   */
  async renew(session: SessionEntity): Promise<string | null> {
    const next = this.expiryFromNow();
    if (Date.parse(next) - Date.parse(session.expiresAt) <= RENEW_AFTER_MS) {
      return null;
    }
    // Conditional on the expiry that was read, so two requests at once write once.
    const { affected } = await this.sessions.update(
      { id: session.id, expiresAt: session.expiresAt },
      { expiresAt: next },
    );
    if (!affected) {
      return null;
    }
    if (this.held.has(session.id)) {
      this.held.set(session.id, Promise.resolve({ ...session, expiresAt: next }));
    }
    return next;
  }

  /** The live session, or null. An expired one is deleted here. */
  async find(id: string | null): Promise<SessionEntity | null> {
    const session = id ? await this.read(id) : null;
    if (session && session.expiresAt <= this.clock.iso()) {
      await this.delete(session.id);
      return null;
    }
    return session;
  }

  /**
   * Drops the held session before the row goes, so a read in flight is not held again, and once more after it,
   * so a read that started while the row was going and still saw it is not kept either.
   */
  async delete(id: string): Promise<void> {
    this.held.delete(id);
    try {
      await this.sessions.delete({ id });
    } finally {
      this.held.delete(id);
    }
  }

  /** The held read of a session, or a new one. An id the database lacks, or a read that failed, is not held. */
  private async read(id: string): Promise<SessionEntity | null> {
    let read = this.held.get(id);
    if (!read) {
      read = this.sessions.findOneBy({ id });
      this.held.set(id, read);
    }
    try {
      const session = await read;
      if (!session) {
        this.release(id, read);
      }
      return session;
    } catch (error) {
      this.release(id, read);
      throw error;
    }
  }

  /** Drops the held expired sessions, as the purge of the table does. */
  private async dropExpired(now: string): Promise<void> {
    for (const [id, read] of this.held) {
      const session = await read.catch(() => null);
      if (!session || session.expiresAt <= now) {
        this.release(id, read);
      }
    }
  }

  /** Drops a held read only while it is still the one held for the id. */
  private release(id: string, read: Promise<SessionEntity | null>): void {
    if (this.held.get(id) === read) {
      this.held.delete(id);
    }
  }

  private expiryFromNow(): string {
    return new Date(this.clock.now() + SESSION_DAYS * 24 * 3600 * 1000).toISOString();
  }
}
