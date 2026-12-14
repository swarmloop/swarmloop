import { Controller, Get, Query } from '@nestjs/common';
import Joi from 'joi';
import type {
  CallTimelineScope,
  CallTimelineView,
  CallTotalsBy,
  CallTotalsView,
  KeepWarmView,
} from '../contract/views/agent/calls';
import { input } from '../core/input/pipe';
import { AgentCallQueries } from '../history/agent-calls/agent-call-queries';

const TOTALS_BY: readonly CallTotalsBy[] = ['task', 'epic', 'step', 'level', 'backlog'];
const MAX_TTL_MINUTES = 7 * 24 * 60;

/** A value given once; a repeated key arrives as an array, which a string refuses. */
const given = Joi.string().allow('');

export const totalsQuery = Joi.object({
  by: Joi.string()
    .valid(...TOTALS_BY)
    .required(),
  step: given,
});
export const timelineQuery = Joi.object({
  task: Joi.string(),
  step: Joi.string(),
  epic: Joi.string(),
}).xor('task', 'step', 'epic');
export const keepWarmQuery = Joi.object({
  ttl: Joi.number().integer().min(1).max(MAX_TTL_MINUTES).default(60),
  task: given,
  epic: given,
  step: given,
});

@Controller('agent-calls')
export class AgentCallsController {
  constructor(private readonly queries: AgentCallQueries) {}

  /** `by`: task, epic, step, level or backlog. `step` keeps only that step's rows. */
  @Get('totals')
  async totals(@Query(input(totalsQuery)) { by, step }: { by: CallTotalsBy; step?: string }): Promise<CallTotalsView> {
    return { by, lines: await this.queries.totals(by, step || undefined) };
  }

  /** Exactly one of `task`, `step` or `epic`. */
  @Get('timeline')
  async timeline(
    @Query(input(timelineQuery)) query: Partial<Record<CallTimelineScope, string>>,
  ): Promise<CallTimelineView> {
    const [scope, key] = Object.entries(query)[0] as [CallTimelineScope, string];
    return { scope, key, entries: await this.queries.timeline(scope, key) };
  }

  /** `ttl`: the cache lifetime in minutes (default 60). `task`, `epic` and `step` narrow the figures. */
  @Get('keep-warm')
  keepWarm(
    @Query(input(keepWarmQuery))
    { ttl, task, epic, step }: { ttl: number; task?: string; epic?: string; step?: string },
  ): Promise<KeepWarmView> {
    return this.queries.keepWarm(ttl, { task: task || undefined, epic: epic || undefined, step: step || undefined });
  }
}
