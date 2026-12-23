import { Injectable } from '@nestjs/common';
import type { CommitAuthor } from '../../../git/git';
import { LEGACY_MACHINE } from '../../../contract/people/people';
import { RunRepository } from '../../../history/runs/run.repository';
import { starterOf } from '../../../history/runs/run-starter';
import { NoReplyAddressUnread } from '../../../core/errors/swarmloop-error';
import { CodeHostRegistry } from '../../../integrations/code-host/code-host.registry';
import { codeHostLabel } from '../../../integrations/code-host/rules';

type AuthoredRun = Parameters<typeof starterOf>[1] & { codeHost: string };

/** The person every commit of a run is made as: the starter's name and the host's no-reply address for their account. */
@Injectable()
export class RunAuthor {
  constructor(
    private readonly runs: RunRepository,
    private readonly registry: CodeHostRegistry,
  ) {}

  /**
   * Null for a run with no person: its commits keep the server's identity. A person whose no-reply address the host
   * does not give stops the run with `NoReplyAddressUnread`, never the server's identity. A host outage is not caught.
   */
  async of(run: AuthoredRun): Promise<CommitAuthor | null> {
    const login = await starterOf(this.runs, run);
    if (!login || login === LEGACY_MACHINE || !this.registry.has(run.codeHost)) {
      return null;
    }
    const host = await this.registry.hostFor({ codeHost: run.codeHost, startedBy: login });
    const { name, email } = await host.readAuthor(login);
    if (!email) {
      throw new NoReplyAddressUnread(login, codeHostLabel(run.codeHost) ?? run.codeHost);
    }
    return { name: name ?? login, email };
  }
}
