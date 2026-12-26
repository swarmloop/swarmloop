import type { RunEntity } from '../../../history/entities';
import type { Subtask } from '../../../contract/steps/subtask';

/** What a take gave: the places kept for the caller now, and how many places are held on the server with them. */
export interface PlaceGrant {
  places: number;
  held: number;
}

/**
 * How an epic's pass gets places for its ready parts from the one place keeper. Steps ask this class and never reach
 * the keeper, so `steps` does not import `pipeline`.
 */
export abstract class EpicPlaces {
  /** Offers the ready parts in plan order and returns the places kept for this epic: the pass starts that many of them. */
  abstract take(parent: RunEntity, ready: Subtask[]): Promise<PlaceGrant>;

  /** Gives kept places back, after the pass started its parts or when it does not use them. */
  abstract release(parent: RunEntity, places: number): Promise<void>;

  /** The places kept for this epic plus the free places, as of the last hand-out. */
  abstract available(parent: RunEntity): number;

  /** True when this epic's ready parts stand in the line, so a later hand-out keeps a place for it and wakes its pass. */
  abstract standing(parent: RunEntity): boolean;
}
