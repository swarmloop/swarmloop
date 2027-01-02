import type { Provider } from '@nestjs/common';
import { PartNeedsHold } from '../../subtasks/needs-hold';
import { MainHeld } from './held';
import { BacklogMerge } from './queue/merge';
import { BacklogRebase } from './queue/rebase';
import { BlockedParts } from './blocked-parts';
import { EpicMainMoves } from './epic-main-moves';
import { MainEnvironmentTry } from './environment-try';
import { PersonBlockHold } from './person-block-hold';
import { MainRebaseSend } from './rebase-send';
import { RedMainWait } from './red-main-wait';
import { MainWaitWake } from './wait-wake';

/** The services of the backlog's waits on main, which the pipeline module provides. */
export const backlogMainProviders: Provider[] = [
  BacklogMerge,
  BacklogRebase,
  EpicMainMoves,
  BlockedParts,
  PersonBlockHold,
  MainRebaseSend,
  MainWaitWake,
  MainEnvironmentTry,
  RedMainWait,
  PartNeedsHold,
  MainHeld,
];
