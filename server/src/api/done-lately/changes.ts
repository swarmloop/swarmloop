import type { ListPart } from '../../contract/views/live';
import { listPartOf } from '../../contract/views/live-parts';
import type { DoneLatelyItem } from '../../contract/views/overview/done';
import type { BacklogChange } from '../../live/change';

/** Which of the given milestones of a backlog are accepted now. */
type AcceptedAmong = (backlog: string, numbers: number[]) => Promise<number[]>;

const keyOf = (item: DoneLatelyItem): string => item.key;

function milestoneKey(backlog: string, number: number): string {
  return `${backlog}/${number}`;
}

/**
 * The Done lately items last sent to the sockets, so a change sends only the parts that differ, and the accepted
 * milestones, so a backlog change works the items out again only when one became or stopped being accepted.
 */
export class DoneLatelyChanges {
  private sent: DoneLatelyItem[] | null = null;
  private accepted = new Set<string>();

  hasBaseline(): boolean {
    return this.sent !== null;
  }

  reset(items: DoneLatelyItem[], accepted: string[]): void {
    this.sent = items;
    this.accepted = new Set(accepted);
  }

  /**
   * Whether a milestone that a backlog change names became or stopped being accepted, from one narrow read of the
   * statuses of those milestones. The accepted set follows what was read. A change without milestones reads nothing.
   */
  async acceptanceMoved(backlogChanges: BacklogChange[], acceptedAmong: AcceptedAmong): Promise<boolean> {
    let moved = false;
    for (const { backlog, milestones } of backlogChanges) {
      if (milestones.length === 0) continue;
      const accepted = new Set(await acceptedAmong(backlog, milestones));
      for (const number of milestones) {
        const key = milestoneKey(backlog, number);
        if (accepted.has(number) === this.accepted.has(key)) continue;
        moved = true;
        if (accepted.has(number)) this.accepted.add(key);
        else this.accepted.delete(key);
      }
    }
    return moved;
  }

  /** The part that takes the last items sent to these ones, recorded as sent; null when nothing differs. */
  since(items: DoneLatelyItem[]): ListPart<DoneLatelyItem> | null {
    const part = listPartOf(this.sent, items, keyOf);
    if (part) {
      this.sent = items;
    }
    return part;
  }
}
