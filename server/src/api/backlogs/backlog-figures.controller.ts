import { Controller, Get, Query } from '@nestjs/common';
import type { BacklogFiguresView } from '../../contract/backlog/figures';
import Joi from 'joi';
import { input } from '../../core/input/pipe';
import { tzOffset } from '../overview/range-query';
import { BacklogFiguresService } from './backlog-figures.service';

const figuresQuery = Joi.object({ tz: tzOffset });

@Controller('backlog-figures')
export class BacklogFiguresController {
  constructor(private readonly figures: BacklogFiguresService) {}

  /** `tz`: the viewer's `getTimezoneOffset()`, asked for and checked though no figure of a backlog is cut by the day. */
  @Get()
  async answer(@Query(input(figuresQuery)) _query: { tz: number }): Promise<BacklogFiguresView> {
    return this.figures.read();
  }
}
