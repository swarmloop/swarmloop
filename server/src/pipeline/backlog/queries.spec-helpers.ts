import type { Type } from '@nestjs/common';
import { AppConfig } from '../../config/env/env';
import type { Clock } from '../../core/clock';
import { BacklogRepository } from '../../history/backlog/backlog.repository';
import { FigureReads } from '../../history/kept-figures/figure-reads';
import { BacklogSummaryReads } from '../../history/backlog/summary-reads';
import { DocumentRepository } from '../../history/documents/document.repository';
import { RunRepository } from '../../history/runs/run.repository';
import { FinalFiguresStore } from '../../history/figures/final-figures.store';
import { EtaHistoryRepository } from '../../history/stats/eta-history.repository';
import { EtaSummary } from '../eta-summary';
import { PlaceKeeper } from '../places/place-keeper';
import { BacklogQueries } from './queries';
import { BacklogSummaries } from './summaries';
import { TaskFigures } from './task-figures';

/** The task figures over the repositories of an app, wired as the server wires them; `places` is the keeper whose held count they read. */
export function taskFiguresOn(
  app: { get<T>(token: Type<T>): T },
  clock: Clock,
  places = new PlaceKeeper(app.get(RunRepository), app.get(AppConfig)),
): TaskFigures {
  return new TaskFigures(
    app.get(RunRepository),
    app.get(DocumentRepository),
    new EtaSummary(app.get(EtaHistoryRepository), app.get(FinalFiguresStore)),
    app.get(FinalFiguresStore),
    places,
    clock,
  );
}

/** The backlog summaries over the repositories of an app, wired as the server wires them. */
export function backlogSummariesOn(app: { get<T>(token: Type<T>): T }): BacklogSummaries {
  return new BacklogSummaries(app.get(BacklogRepository), app.get(BacklogSummaryReads));
}

/** The backlog queries over the repositories of an app, wired as the server wires them. */
export function backlogQueriesOn(app: { get<T>(token: Type<T>): T }, clock: Clock): BacklogQueries {
  return new BacklogQueries(
    app.get(BacklogRepository),
    app.get(FigureReads),
    taskFiguresOn(app, clock),
    backlogSummariesOn(app),
  );
}
