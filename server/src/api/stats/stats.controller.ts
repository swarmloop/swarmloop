import { Controller, Get, Query } from '@nestjs/common';
import Joi from 'joi';
import {
  isStatsDay,
  isStatsHour,
  type StatsPage,
  type StatsRangeWord,
  type StatsRows,
  type StatsRowsQuery,
} from '../../contract/views/stats';
import { input } from '../../core/input/pipe';
import { tzOffset } from '../overview/range-query';
import { StatsPageReport } from './page/report';

const RANGES: StatsRangeWord[] = ['1d', '7d', '30d', 'all'];
const SORTS: StatsRowsQuery['sort'][] = ['cost', 'sent-back', 'edits-through-the-shell', 'time', 'started'];
const HOUR_SHAPE = /^\d{2}$/;
const DAY_SHAPE = /^\d{4}-\d{2}-\d{2}$/;

/** A bucket of the given shape that `valid` accepts. */
const bucketOf = (shape: RegExp, valid: (key: string) => boolean) =>
  Joi.string()
    .pattern(shape)
    .custom((value: string, helpers) => (valid(value) ? value : helpers.error('any.invalid')));

/** `range`: the page's period (default `30d`). `tz`: the viewer's `getTimezoneOffset()`. */
export const statsQuery = Joi.object({
  range: Joi.string()
    .valid(...RANGES)
    .default('30d'),
  tz: tzOffset,
});

/** `sort` and `order` of All runs; `all` shows every row of the range; `bucket` and `unit` pick a day or hour's tasks or epics. */
export const statsRowsQuery = statsQuery.keys({
  sort: Joi.string()
    .valid(...SORTS)
    .default('cost'),
  order: Joi.string().valid('asc', 'desc').default('desc'),
  all: Joi.boolean().default(false),
  bucket: Joi.string().when('range', {
    is: '1d',
    then: bucketOf(HOUR_SHAPE, isStatsHour),
    otherwise: bucketOf(DAY_SHAPE, isStatsDay),
  }),
  unit: Joi.string().valid('tasks', 'epics'),
});

@Controller('stats')
export class StatsController {
  constructor(private readonly report: StatsPageReport) {}

  @Get()
  stats(@Query(input(statsQuery)) query: { range: StatsRangeWord; tz: number }): Promise<StatsPage> {
    return this.report.report(query);
  }

  @Get('runs')
  runs(@Query(input(statsRowsQuery)) query: StatsRowsQuery): Promise<StatsRows> {
    return this.report.rows(query);
  }
}
