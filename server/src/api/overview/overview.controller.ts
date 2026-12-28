import { Controller, Get, Query } from '@nestjs/common';
import type { OverviewView } from '../../contract/api';
import { input } from '../../core/input/pipe';
import { RunListRows } from '../run-queries/run-list/rows';
import { overviewQuery } from './range-query';
import { OverviewService } from './overview.service';

@Controller('overview')
export class OverviewController {
  constructor(
    private readonly rows: RunListRows,
    private readonly overview: OverviewService,
  ) {}

  /** `tz`: the viewer's `getTimezoneOffset()`. */
  @Get()
  async answer(@Query(input(overviewQuery)) { tz }: { tz: number }): Promise<OverviewView> {
    return this.overview.answer((await this.rows.read()).view, tz);
  }
}
