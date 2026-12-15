import { Controller, Get, Query } from '@nestjs/common';
import Joi from 'joi';
import type { StatsView } from '../../contract/api';
import { input } from '../../core/input/pipe';
import { tzOffset } from '../overview/range-query';
import { StatsReport } from './report';

const MAX_DAYS = 3650;

/** `days`: the last N local days, 0 for every run (default 30). `tz`: the viewer's `getTimezoneOffset()`. */
export const statsQuery = Joi.object({
  days: Joi.number().integer().min(0).max(MAX_DAYS).default(30),
  tz: tzOffset,
});

@Controller('stats')
export class StatsController {
  constructor(private readonly report: StatsReport) {}

  @Get()
  stats(@Query(input(statsQuery)) query: { days: number; tz: number }): Promise<StatsView> {
    return this.report.report(query);
  }
}
