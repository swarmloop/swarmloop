import type { StatsShare } from '../../contract/api';
import type { StatsStepRow } from '../../history/stats/stats.repository';
import type { StatsTurnRow } from '../../history/stats/turns';
import { agentStep, limited, RUNTIME_DEFAULT, share, sortedShares } from './groups';

/** The name of the backlog planner's share in the split by step. */
const BACKLOG_PLANNER_STEP = 'Backlog planner';

interface Spend {
  totals: { usd: number; tokensIn: number; tokensOut: number; agentMs: number };
  byRun: Map<number, { usd: number; tokens: number }>;
  shellEdits: Map<number, number>;
  byAgent: Map<number, Map<string, { usd: number; tokens: number }>>;
  /** What the backlog planner's turns spent, by the runtime of each. Of no run. */
  turnAgents: Map<string, { usd: number; tokens: number }>;
  steps: StatsShare[];
  models: StatsShare[];
  efforts: StatsShare[];
}

/** What a turn is added to: the totals and each split of the spend. */
interface TurnSums {
  totals: Spend['totals'];
  bySteps: Map<string, StatsShare>;
  byModels: Map<string, StatsShare>;
  byEfforts: Map<string, StatsShare>;
  turnAgents: Spend['turnAgents'];
}

/** A turn counts once in the totals and once in each split it has a name for. */
function addTurn(turn: StatsTurnRow, sums: TurnSums): void {
  const tokens = turn.tokensIn + turn.tokensOut;
  sums.totals.usd += turn.usd;
  sums.totals.tokensIn += turn.tokensIn;
  sums.totals.tokensOut += turn.tokensOut;
  if (turn.model !== '' || tokens > 0 || turn.usd > 0) {
    share(sums.bySteps, BACKLOG_PLANNER_STEP, turn.usd, tokens);
    share(sums.byEfforts, turn.effort ?? RUNTIME_DEFAULT, turn.usd, tokens);
  }
  if (turn.model !== '') {
    share(sums.byModels, turn.model, turn.usd, tokens);
  }
  if (turn.runtime !== '') {
    const agent = sums.turnAgents.get(turn.runtime) ?? { usd: 0, tokens: 0 };
    sums.turnAgents.set(turn.runtime, { usd: agent.usd + turn.usd, tokens: agent.tokens + tokens });
  }
}

/**
 * Spend and tokens: in all, by run, by step, by model and by agent. A step that recorded no runtime ran on the runtime
 * of its run. A backlog planner turn counts once in the totals and each split, under `Backlog planner` by step; it is of no run.
 */
export function spendOf(steps: StatsStepRow[], turns: StatsTurnRow[], runtimes: Map<number, string>): Spend {
  const totals = { usd: 0, tokensIn: 0, tokensOut: 0, agentMs: 0 };
  const byRun = new Map<number, { usd: number; tokens: number }>();
  const shellEdits = new Map<number, number>();
  const byAgent = new Map<number, Map<string, { usd: number; tokens: number }>>();
  const bySteps = new Map<string, StatsShare>();
  const byModels = new Map<string, StatsShare>();
  const byEfforts = new Map<string, StatsShare>();
  const turnAgents = new Map<string, { usd: number; tokens: number }>();
  for (const step of steps) {
    const tokens = step.tokensIn + step.tokensOut;
    totals.usd += step.usd;
    totals.tokensIn += step.tokensIn;
    totals.tokensOut += step.tokensOut;
    shellEdits.set(step.runId, (shellEdits.get(step.runId) ?? 0) + step.shellEdits);
    const run = byRun.get(step.runId) ?? { usd: 0, tokens: 0 };
    byRun.set(step.runId, { usd: run.usd + step.usd, tokens: run.tokens + tokens });
    const runtime = step.runtime ?? runtimes.get(step.runId);
    if (runtime !== undefined) {
      const agents = byAgent.get(step.runId) ?? new Map<string, { usd: number; tokens: number }>();
      const agent = agents.get(runtime) ?? { usd: 0, tokens: 0 };
      agents.set(runtime, { usd: agent.usd + step.usd, tokens: agent.tokens + tokens });
      byAgent.set(step.runId, agents);
    }
    // A limited launch and a ping add their spend to the shares but are no visit of the step.
    const visits = limited(step) || step.ping ? 0 : 1;
    if (agentStep(step)) {
      totals.agentMs += step.ping ? 0 : step.durationMs;
      share(bySteps, step.step, step.usd, tokens, visits);
      share(byEfforts, step.effort ?? RUNTIME_DEFAULT, step.usd, tokens, visits);
    }
    if (step.model) {
      share(byModels, step.model, step.usd, tokens, visits);
    }
  }
  for (const turn of turns) {
    addTurn(turn, { totals, bySteps, byModels, byEfforts, turnAgents });
  }
  return {
    totals,
    byRun,
    shellEdits,
    byAgent,
    turnAgents,
    steps: sortedShares(bySteps),
    models: sortedShares(byModels),
    efforts: sortedShares(byEfforts),
  };
}
