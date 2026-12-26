import type { DocumentEntity, RunEntity } from '../entities';

/** What the open items of a run say about its state: the rule `RunOpenItems` stores the state by. */
export abstract class OpenItemRules {
  /** The kinds of document whose latest write can change the open items of a run. */
  abstract readonly kinds: readonly string[];

  abstract facts(input: {
    run: RunEntity;
    documents: DocumentEntity[];
    pasteUrls: string[];
    ofBacklog: boolean;
    /** For a part: its epic and the latest documents of the epic, where the questions the part asked wait. */
    epic?: { run: RunEntity; documents: DocumentEntity[] };
  }): {
    needsAnswers: boolean;
    asksPlanner: boolean;
    /** Set for a part, whose held items are its epic planner's. */
    epicPlanner?: boolean;
  };
}
