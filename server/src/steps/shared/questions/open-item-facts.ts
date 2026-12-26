import { Injectable } from '@nestjs/common';
import { isSubtask } from '../../../contract/steps/subtask';
import { OpenItemRules } from '../../../history/runs/open-item-rules';
import { OPEN_ITEM_KINDS, openItems } from './open-items';
import { askerOf } from './question-parts';
import { askedInEpic, holdFacts, markHolders } from './question-holds';

/** The open-item rule of a run: the kinds its items are read from, and the facts they give. */
@Injectable()
export class OpenItemFacts extends OpenItemRules {
  readonly kinds = OPEN_ITEM_KINDS;

  facts({
    run,
    documents,
    pasteUrls,
    ofBacklog,
    epic,
  }: Parameters<OpenItemRules['facts']>[0]): ReturnType<OpenItemRules['facts']> {
    const subtask = isSubtask(run);
    const own = askerOf(run, run.currentStep);
    const items = markHolders(openItems(run, documents, pasteUrls), documents, ofBacklog, subtask);
    const asked = epic ? askedInEpic(epic.run, epic.documents, ofBacklog, own) : [];
    return holdFacts([...items, ...asked], subtask, own);
  }
}
