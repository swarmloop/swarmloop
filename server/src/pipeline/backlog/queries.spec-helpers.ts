import type { Type } from '@nestjs/common';
import { AppConfig } from '../../config/env/env';
import type { Clock } from '../../core/clock';
import { AgentCallRepository } from '../../history/agent-calls/agent-call.repository';
import { BacklogRepository } from '../../history/backlog/backlog.repository';
import { BacklogChatRepository } from '../../history/backlog/chat.repository';
import { BacklogSummaryReads } from '../../history/backlog/summary-reads';
import { DocumentRepository } from '../../history/documents/document.repository';
import { RunRepository } from '../../history/runs/run.repository';
import { FinalFiguresStore } from '../../history/figures/final-figures.store';
import { EtaHistoryRepository } from '../../history/stats/eta-history.repository';
import { RunWaitLog } from '../../history/waits/run-wait.log';
import { EtaSummary } from '../eta-summary';
import { BacklogQueries } from './queries';
import { BacklogSummaries } from './summaries';
import { TaskFigures } from './task-figures';

/** The task figures over the repositories of an app, wired as the server wires them. */
export function taskFiguresOn(app: { get<T>(token: Type<T>): T }, clock: Clock): TaskFigures {
  return new TaskFigures(
    app.get(RunRepository),
    app.get(AgentCallRepository),
    app.get(RunWaitLog),
    app.get(DocumentRepository),
    new EtaSummary(app.get(EtaHistoryRepository), app.get(FinalFiguresStore)),
    app.get(FinalFiguresStore),
    app.get(AppConfig),
    clock,
  );
}

/** The backlog summaries over the repositories of an app, wired as the server wires them. */
export function backlogSummariesOn(app: { get<T>(token: Type<T>): T }, clock: Clock): BacklogSummaries {
  return new BacklogSummaries(
    app.get(BacklogRepository),
    app.get(BacklogSummaryReads),
    app.get(BacklogChatRepository),
    app.get(RunWaitLog),
    new EtaSummary(app.get(EtaHistoryRepository), app.get(FinalFiguresStore)),
    app.get(AppConfig),
    clock,
  );
}

/** The backlog queries over the repositories of an app, wired as the server wires them. */
export function backlogQueriesOn(app: { get<T>(token: Type<T>): T }, clock: Clock): BacklogQueries {
  return new BacklogQueries(
    app.get(BacklogRepository),
    app.get(BacklogChatRepository),
    taskFiguresOn(app, clock),
    backlogSummariesOn(app, clock),
  );
}
