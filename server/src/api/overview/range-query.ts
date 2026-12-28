import Joi from 'joi';
import { MAX_TZ_OFFSET } from '../stats/counting';

/** The viewer's `getTimezoneOffset()`: a whole number of minutes in the allowed span. */
export const tzOffset = Joi.number().integer().min(-MAX_TZ_OFFSET).max(MAX_TZ_OFFSET).default(0);

/** `{tz}` of the Overview route: the viewer's time zone offset, and nothing else. */
export const overviewQuery = Joi.object({
  tz: tzOffset,
});

/** The message form of the same query: null says the socket shows no Overview any more. */
export const overviewMessage = overviewQuery.allow(null).required();
