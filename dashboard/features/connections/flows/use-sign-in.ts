import { useCallback, useEffect, useState } from 'react';
import type { SignInView } from '@contract/people/connections';
import { applyViewPart } from '@contract/views/live-parts';
import { getSignIn, startSignIn } from '../../../lib/endpoints/endpoints';
import { useLiveMessage, useLiveWatch, useOnReconnect } from '../../shell';
import { messageOf } from './flow-types';

/** Starts the sign-in once and keeps it current with the parts the socket sends until it is done or failed. */
export function useSignIn(id: string): {
  view: SignInView | null;
  error: string | null;
  setView: (view: SignInView) => void;
} {
  const [view, setView] = useState<SignInView | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    startSignIn(id).then(
      (started) => live && setView(started),
      (cause: unknown) => live && setError(messageOf(cause, 'the sign-in could not start')),
    );
    return () => {
      live = false;
    };
  }, [id]);

  const session = view?.id;
  const running = view !== null && (view.state === 'waiting' || view.state === 'code');
  useLiveWatch('signIn', session && running ? { id, session } : null);
  useLiveMessage('signIn', (message) => {
    if (message.id === id && message.session === session) {
      setView((held) => (held ? applyViewPart(held, message.part) : null));
    }
  });
  // A reconnect may follow a missed end: read the session once.
  const reread = useCallback(() => {
    if (!session) {
      return;
    }
    getSignIn(id, session).then(setView, (cause: unknown) =>
      setError(messageOf(cause, 'the sign-in could not be read')),
    );
  }, [id, session]);
  useOnReconnect(reread);

  return { view, error, setView };
}
