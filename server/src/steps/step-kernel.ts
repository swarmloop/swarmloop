import { Injectable } from '@nestjs/common';
import { AppConfig } from '../config/env/env';
import { Clock } from '../core/clock';
import { DocumentRepository } from '../history/documents/document.repository';
import { FlowRepository } from '../history/documents/flow.repository';
import { StepEventLog } from '../history/documents/step-event.log';
import { RunRepository } from '../history/runs/run.repository';
import { VisitRepository } from '../history/visits/visit.repository';

/** The services every step is built on. A step takes this one dependency instead of seven. */
@Injectable()
export class StepKernel {
  constructor(
    readonly runs: RunRepository,
    readonly documents: DocumentRepository,
    readonly visits: VisitRepository,
    readonly flows: FlowRepository,
    readonly clock: Clock,
    readonly config: AppConfig,
    readonly stepEvents: StepEventLog,
  ) {}
}
