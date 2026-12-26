import { Injectable } from '@nestjs/common';
import type { RunEntity } from '../../history/entities';
import type { Subtask } from '../../contract/steps/subtask';
import { EpicPlaces, type PlaceGrant } from '../../steps/shared/epics/epic-places';
import { PlaceKeeper } from './place-keeper';
import { backlogTurn, epicSource, type PlaceOffer } from './place-line';

/** An epic's pass asks the place keeper for its ready parts. The epic stands in the turn of its backlog, or in a turn of its own. */
@Injectable()
export class EpicPlacePort extends EpicPlaces {
  constructor(private readonly keeper: PlaceKeeper) {
    super();
  }

  async take(parent: RunEntity, ready: Subtask[]): Promise<PlaceGrant> {
    const source = epicSource(parent.key);
    const offer: PlaceOffer = {
      source,
      turn: parent.backlogId === null ? source : backlogTurn(parent.backlogId),
      entries: ready.map((task, order) => ({
        id: task.id,
        position: parent.position ?? 0,
        order,
        runNow: parent.runNow,
      })),
    };
    const grants = await this.keeper.take([offer]);
    return grants.get(source) ?? { places: 0, held: this.keeper.held() };
  }

  release(parent: RunEntity, places: number): Promise<void> {
    return this.keeper.release(epicSource(parent.key), places);
  }

  available(parent: RunEntity): number {
    return this.keeper.available(epicSource(parent.key));
  }

  standing(parent: RunEntity): boolean {
    return this.keeper.standing(epicSource(parent.key));
  }
}
