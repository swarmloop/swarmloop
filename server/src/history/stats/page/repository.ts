import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { rows } from '../../database/raw-query';
import { RunEntity } from '../../entities';
import { TITLE_MARK_CHARACTERS } from '../../documents/title-marks';
import {
  BUCKET_FORMAT,
  parsePeriodFigures,
  periodFiguresSql,
  type PeriodFigures,
  type PeriodFiguresRow,
  type PeriodWindow,
} from './period-figures';
import {
  parseRunRows,
  runRowsSql,
  windowOfRunRows,
  type RunRowRecord,
  type RunRowsInput,
  type StatsRunRows,
} from './run-rows';

/** The reads of the Stats page: a period's figures and its runs, each in one statement over the rows of the window. */
@Injectable()
export class StatsPageRepository {
  constructor(@InjectRepository(RunEntity) private readonly runs: Repository<RunEntity>) {}

  /**
   * Every figure of the window `[fromUtc, toUtc)`, with its buckets by the viewer's local day or hour, in one statement;
   * `totals` adds its spend and stalls, which only the period before needs.
   */
  async periodFigures(window: PeriodWindow, totals = false): Promise<PeriodFigures> {
    const found = await rows<PeriodFiguresRow>(this.runs.manager, periodFiguresSql(totals), {
      fromUtc: window.fromUtc,
      toUtc: window.toUtc,
      tzOffset: window.tzOffset,
      format: BUCKET_FORMAT[window.unit],
      marks: TITLE_MARK_CHARACTERS,
    });
    return parsePeriodFigures(found);
  }

  /** The rows of a list of runs, sorted and limited as the input says, with the count of every unit it filters by, in one statement. */
  async runRows(input: RunRowsInput): Promise<StatsRunRows> {
    const { fromUtc, toUtc } = windowOfRunRows(input);
    const found = await rows<RunRowRecord>(this.runs.manager, runRowsSql(input), {
      fromUtc,
      toUtc,
      marks: TITLE_MARK_CHARACTERS,
    });
    return parseRunRows(found);
  }
}
