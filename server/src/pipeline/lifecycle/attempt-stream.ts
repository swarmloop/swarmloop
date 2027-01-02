import { Injectable } from '@nestjs/common';
import { figuresOf, ranOn } from '../../history/agent-calls/agent-call';
import { AgentCallRepository } from '../../history/agent-calls/agent-call.repository';
import type { RunEntity } from '../../history/entities';

/** What the log's rows hold for an attempt that no stored visit holds yet. */
interface AttemptCalls {
  tokensIn: number;
  tokensOut: number;
  usd: number;
  callIds: number[];
  /** The runtime and model the attempt's latest launch of its step ran on; null when it launched nothing. */
  ran: ReturnType<typeof ranOn>;
}

/**
 * Reads what an attempt whose process died has in the log. Every request was written to its row as it streamed, so the
 * attempt's rows, whatever step they name (a reviewer, the report, a helper), hold its tokens and cost; no output is
 * read. The settler charges the visit from them and records the runtime and model the launch ran on.
 */
@Injectable()
export class AttemptStream {
  constructor(private readonly calls: AgentCallRepository) {}

  async read(run: RunEntity): Promise<AttemptCalls> {
    const rows = run.activeAttempt === null ? [] : await this.calls.rowsOfAttempt(run.activeAttempt);
    return { ...figuresOf(rows), callIds: rows.map((row) => row.id), ran: ranOn(rows, run.currentStep) };
  }
}
