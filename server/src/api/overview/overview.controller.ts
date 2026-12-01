import { BadRequestException, Controller, Get, Query } from '@nestjs/common';
import type { OverviewView } from '../../contract/api';
import { RunListRows } from '../run-queries/run-list-rows';
import { MAX_TZ_OFFSET } from '../stats/stats';
import { integer } from '../stats/stats.controller';
import { OVERVIEW_RANGES } from './range-query';
import { OverviewService } from './overview.service';

@Controller('overview')
export class OverviewController {
  constructor(
    private readonly rows: RunListRows,
    private readonly overview: OverviewService,
  ) {}

  /** `range`: day, week (default), 30d or all. `tz`: the viewer's `getTimezoneOffset()`. */
  @Get()
  async answer(@Query('range') range?: string, @Query('tz') tz?: string): Promise<OverviewView> {
    const asked = range === undefined || range === '' ? 'week' : OVERVIEW_RANGES.find((known) => known === range);
    if (asked === undefined) {
      throw new BadRequestException(`range must be one of ${OVERVIEW_RANGES.join(', ')}`);
    }
    const tzOffset = integer(tz, 0, -MAX_TZ_OFFSET, MAX_TZ_OFFSET, 'tz');
    return this.overview.answer((await this.rows.read()).view, asked, tzOffset);
  }
}
