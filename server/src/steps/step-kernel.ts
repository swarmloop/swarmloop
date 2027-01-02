import { Injectable, Optional } from '@nestjs/common';
import { AppConfig } from '../config/env/env';
import { Clock } from '../core/clock';
import { HaltedRuns } from '../core/errors/halted-runs';
import { DocumentRepository } from '../history/documents/document.repository';
import { FlowRepository } from '../history/documents/flow.repository';
import { StepEventLog } from '../history/documents/step-event.log';
import { RunSettings } from '../history/accounts/run-settings';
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
    /** What a launch to come uses for a run: the agents and language its person has saved now. */
    readonly runSettings: RunSettings,
    /** Which runs are halted, and by a Stop: a step that ends stopped stores stopped only for a Stop. */
    @Optional() readonly haltedRuns?: HaltedRuns,
  ) {}
}
