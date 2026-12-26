import type { StepStatEntity } from '../../../history/entities';
import type { VisitRepository } from '../../../history/visits/visit.repository';

/**
 * The visit stats of a run, read once for everyone who looks at them between two steps and dropped when a step has run,
 * since a step's visit is the only writer of them while the drive goes on.
 */
export class HopStats {
  private held: StepStatEntity[] | undefined;

  constructor(private readonly visits: Pick<VisitRepository, 'listStats'>) {}

  /** The stats this hold already read, or the ones read now when none were. */
  async of(runId: number): Promise<StepStatEntity[]> {
    this.held ??= await this.visits.listStats(runId);
    return this.held;
  }

  /** Forgets the stats: a step ran, so the next look reads them again. */
  drop(): void {
    this.held = undefined;
  }
}
