import { Injectable } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { Clock } from '../../core/clock';
import { REPORT_PASS_HOURS } from '../../auth/sessions/cookies';

const PASS_MS = REPORT_PASS_HOURS * 3600 * 1000;

interface Pass {
  folders: Set<string>;
  until: number;
}

/**
 * What lets a report's own files in without a login. The frame of a report has an origin of its own, so the browser sends no
 * session for the files the report loads; a person who opens a report's `index.html` signed in gets a pass for that folder, and
 * the pass lets in the files of that folder and no other, for 12 hours after the last time it was granted.
 */
@Injectable()
export class ReportPasses {
  private readonly passes = new Map<string, Pass>();

  constructor(private readonly clock: Clock) {}

  /** Adds a folder to the browser's pass, or starts a pass for a browser that has none, and returns the pass's id. */
  grant(id: string | null | undefined, owner: string, folder: string): string {
    this.dropExpired();
    const known = id ? this.passes.get(id) : undefined;
    const own = known ? (id as string) : randomUUID();
    const pass = known ?? { folders: new Set<string>(), until: 0 };
    pass.folders.add(`${owner}/${folder}`);
    pass.until = this.clock.now() + PASS_MS;
    this.passes.set(own, pass);
    return own;
  }

  /** True when the pass covers the folder. */
  covers(id: string | null | undefined, owner: string, folder: string): boolean {
    this.dropExpired();
    return Boolean(id && this.passes.get(id)?.folders.has(`${owner}/${folder}`));
  }

  private dropExpired(): void {
    const now = this.clock.now();
    for (const [id, pass] of this.passes) {
      if (pass.until <= now) this.passes.delete(id);
    }
  }
}
