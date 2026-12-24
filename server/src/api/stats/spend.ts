import type { StatsShare } from '../../contract/api';
import type { QuarterRow } from '../../history/kept-figures/figure-reads';
import { agentStep, limited, round, RUNTIME_DEFAULT, share, sortedShares } from './groups';

/** What the agent split needs of a run: the agent it was started on and the agents its visits ran on. */
interface AgentRun {
  runtime: string;
  runtimes: string[];
}

type SpendRow = Pick<
  QuarterRow,
  | 'step'
  | 'runtime'
  | 'model'
  | 'effort'
  | 'usd'
  | 'tokensIn'
  | 'tokensOut'
  | 'agentMsOfAgents'
  | 'agentVisits'
  | 'limits'
>;

interface Spend {
  totals: { tokensIn: number; tokensOut: number; agentMs: number };
  /** The launches that ended on a provider limit. */
  limits: number;
  steps: StatsShare[];
  models: StatsShare[];
  efforts: StatsShare[];
  agents: StatsShare[];
}

/**
 * The agent split: the spend and tokens of each agent from the quarter rows that name one, and the runs counted under
 * every agent their visits ran on besides the one they were started on. A run counts once under each; an agent with
 * spend and no run in `runs` shows with a count of 0.
 */
function agentsOf(quarters: SpendRow[], runs: AgentRun[]): StatsShare[] {
  const agents = new Map<string, StatsShare>();
  for (const row of quarters) {
    if (row.runtime !== '' && (row.usd > 0 || row.tokensIn + row.tokensOut > 0)) {
      share(agents, row.runtime, row.usd, row.tokensIn + row.tokensOut, 0);
    }
  }
  for (const run of runs) {
    for (const runtime of new Set([run.runtime, ...run.runtimes])) share(agents, runtime, 0, 0);
  }
  return [...agents.values()]
    .map((entry) => ({ ...entry, usd: round(entry.usd) }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
}

/**
 * Spend and tokens: in all, by step, by model, by effort and by agent, from the kept quarter rows of the range. A
 * step's agent is its own or its run's, as the visit writer keeps it. A backlog planner turn is a visit of the step
 * `Backlog planner`. A limited launch adds its spend to the shares; the writer leaves it out of the agent visits, so the
 * count is read as kept.
 */
export function spendOf(quarters: SpendRow[], runs: AgentRun[]): Spend {
  const totals = { tokensIn: 0, tokensOut: 0, agentMs: 0 };
  const bySteps = new Map<string, StatsShare>();
  const byModels = new Map<string, StatsShare>();
  const byEfforts = new Map<string, StatsShare>();
  let limits = 0;
  for (const row of quarters) {
    const tokens = row.tokensIn + row.tokensOut;
    const visits = row.agentVisits;
    totals.tokensIn += row.tokensIn;
    totals.tokensOut += row.tokensOut;
    limits += limited(row);
    totals.agentMs += row.agentMsOfAgents;
    if (agentStep(row)) {
      share(bySteps, row.step, row.usd, tokens, visits);
      share(byEfforts, row.effort === '' ? RUNTIME_DEFAULT : row.effort, row.usd, tokens, visits);
    }
    if (row.model !== '') {
      share(byModels, row.model, row.usd, tokens, visits);
    }
  }
  return {
    totals,
    limits,
    steps: sortedShares(bySteps),
    models: sortedShares(byModels),
    efforts: sortedShares(byEfforts),
    agents: agentsOf(quarters, runs),
  };
}
