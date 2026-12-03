import { useViewUrl } from '../../lib/view-url';
import { backlogPath } from '../../lib/endpoints/backlog-path';
import { backlogTaskPath, openTaskOf } from '../../lib/view-paths';

/** The task a backlog's path has open, and a toggle that opens or closes one as a history entry. */
export function useOpenTask(name: string): { open: string | null; toggle: (slug: string) => void } {
  const { pathname, go } = useViewUrl();
  const open = openTaskOf(pathname);
  return {
    open,
    toggle: (slug) => go({ path: open === slug ? backlogPath(name) : backlogTaskPath(name, slug) }),
  };
}
