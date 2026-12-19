'use client';

import type { ReactElement } from 'react';
import { useId, useState } from 'react';
import { AccountPanel } from './panel';
import type { AccountHost } from './trigger';
import { AccountTrigger } from './trigger';
import { useSession } from './use-session';

interface AccountProps {
  hostOf: (provider: string) => AccountHost;
  needsAttention: boolean;
}

/**
 * The signed-in person as a button; it opens the account panel. The last person known stays while a read fails; the
 * session is read again after a reconnect.
 */
export function Account({ hostOf, needsAttention }: AccountProps): ReactElement {
  const me = useSession().data;
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const panelId = useId();

  const login = me?.user ?? '';
  const host = me?.provider ? hostOf(me.provider) : null;
  return (
    <>
      <AccountTrigger
        login={login}
        avatarUrl={me?.avatarUrl}
        host={host}
        open={anchor !== null}
        panelId={panelId}
        onOpen={setAnchor}
      />
      <AccountPanel
        id={panelId}
        anchor={anchor}
        onClose={() => setAnchor(null)}
        login={login}
        avatarUrl={me?.avatarUrl}
        host={host}
        version={me?.version}
        revision={me?.revision}
        sourceUrl={me?.sourceUrl ?? null}
        needsAttention={needsAttention}
      />
    </>
  );
}
