import { NotFoundException } from '@nestjs/common';
import type { AgentCallTextsView } from '../../../contract/steps/agent-call';
import type { AgentCallRepository } from '../../../history/agent-calls/agent-call.repository';
import type { AgentCallTextRepository } from '../../../history/agent-calls/agent-call-text.repository';
import type { RunRepository } from '../../../history/runs/run.repository';
import type { VisitRepository } from '../../../history/visits/visit.repository';
import { launchesOf } from '../../run-view/visits/visit-parts';
import { requireRun } from '../run';

/** What a person reads for a call whose texts the retention pass removed with the run's files. */
const REMOVED_TEXT = 'The text of this call was removed after the retention days.';

interface CallTextSources {
  runs: RunRepository;
  visits: VisitRepository;
  calls: AgentCallRepository;
  texts: AgentCallTextRepository;
}

/**
 * What one launch of a run asked and answered: the prompt of its first call and the answer of its last follow-up.
 * `id` is the id the step view and the history list for the launch. A call of another run, a follow-up and an
 * unknown id are not found.
 */
export async function readCallTexts(sources: CallTextSources, key: string, id: number): Promise<AgentCallTextsView> {
  const { runs, visits, calls, texts } = sources;
  const run = await requireRun(runs, key);
  const row = await calls.row(id);
  const stats = await visits.listStats(run.id);
  if (!row || !stats.some((stat) => stat.id === row.stepStatId)) {
    throw new NotFoundException(`Call ${id} is missing`);
  }
  const launch = launchesOf(await visits.exchangeLog([row.stepStatId]), row.stepStatId).find(
    (candidate) => candidate.firstId === id,
  );
  if (!launch) {
    throw new NotFoundException(`Call ${id} is missing`);
  }
  const stored = await texts.textsOf([launch.firstId, launch.lastId]);
  if (stored.size === 0) {
    return { request: REMOVED_TEXT, response: REMOVED_TEXT };
  }
  return {
    request: stored.get(launch.firstId)?.request ?? '',
    response: stored.get(launch.lastId)?.response ?? '',
  };
}
