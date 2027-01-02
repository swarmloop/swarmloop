import { Injectable, Logger, type OnApplicationBootstrap } from '@nestjs/common';
import { Clock } from '../../core/clock';
import { ServerSettingRepository } from '../../history/accounts/server-setting.repository';
import { DocumentRepository } from '../../history/documents/document.repository';
import { RunRepository } from '../../history/runs/run.repository';
import { mergeRequirements } from '../../steps/shared/publishing/merge-outcome';

/** The server setting that says the pass has ended. */
const DONE_KEY = 'requirementsCatchUp';

/**
 * The one-time pass for the runs merged before their requirements were kept: each gets the requirements its review
 * marked, stored on its row and added to its quarter and scopes by the same write as a merge. A run with no marks
 * stays as it is. Each run is safe to run again, and the setting is set only when no run failed.
 */
@Injectable()
export class RequirementsCatchUp implements OnApplicationBootstrap {
  private readonly logger = new Logger(RequirementsCatchUp.name);

  constructor(
    private readonly runs: RunRepository,
    private readonly documents: DocumentRepository,
    private readonly settings: ServerSettingRepository,
    private readonly clock: Clock,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    await this.run();
  }

  /** Does the pass, unless it has ended on an earlier start. */
  async run(): Promise<void> {
    if ((await this.settings.get(DONE_KEY)) !== null) return;
    let failed = 0;
    let kept = 0;
    for (const id of await this.runs.mergedWithoutRequirements()) {
      try {
        const fact = await mergeRequirements(this.documents, id);
        if (fact && (await this.runs.keepRequirements(id, fact))) kept++;
      } catch (error) {
        failed++;
        this.logger.warn(
          `requirements of run ${id} were not kept: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
    if (failed > 0) {
      this.logger.warn(`requirements catch-up: ${failed} runs failed; the pass runs again at the next start`);
      return;
    }
    await this.settings.set(DONE_KEY, this.clock.iso());
    this.logger.log(`requirements catch-up: ${kept} runs kept their requirements`);
  }
}
