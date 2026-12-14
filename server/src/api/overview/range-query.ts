import Joi from 'joi';
import type { OverviewRange } from '../../contract/api';
import { MAX_TZ_OFFSET } from '../stats/stats';

const OVERVIEW_RANGES: OverviewRange[] = ['day', 'week', '30d', 'all'];

/** The viewer's `getTimezoneOffset()`: a whole number of minutes in the allowed span. */
export const tzOffset = Joi.number().integer().min(-MAX_TZ_OFFSET).max(MAX_TZ_OFFSET).default(0);

/** `{range, tz}` of the Overview route and message: range is day, week (default), 30d or all. */
export const overviewQuery = Joi.object({
  range: Joi.string()
    .valid(...OVERVIEW_RANGES)
    .default('week'),
  tz: tzOffset,
});

/** The message form of the same query: null says the socket shows no Overview any more. */
export const overviewMessage = overviewQuery.allow(null).required();
