import { Controller, Get, Query } from '@nestjs/common';
import type { BacklogFiguresView } from '../../contract/backlog/figures';
import { MAX_TZ_OFFSET } from '../stats/stats';
import { integer } from '../stats/stats.controller';
import { BacklogFiguresService } from './backlog-figures.service';

@Controller('backlog-figures')
export class BacklogFiguresController {
  constructor(private readonly figures: BacklogFiguresService) {}

  /** `tz`: the viewer's `getTimezoneOffset()`. */
  @Get()
  async answer(@Query('tz') tz?: string): Promise<BacklogFiguresView> {
    return this.figures.read(integer(tz, 0, -MAX_TZ_OFFSET, MAX_TZ_OFFSET, 'tz'));
  }
}
