import { useEffect, useRef } from 'react';

/**
 * On a phone, an open panel holds one history entry, so the back gesture closes it. A close by a button
 * pops that entry itself, and that pop does not close a second time.
 */
export function useBackGesture(open: boolean, phone: boolean, onClose: () => void): void {
  const pushed = useRef(false);
  const ownPop = useRef(false);
  const close = useRef(onClose);
  close.current = onClose;
  const held = open && phone;
  useEffect(() => {
    const onPop = (): void => {
      if (ownPop.current) {
        ownPop.current = false;
        return;
      }
      if (pushed.current) {
        pushed.current = false;
        close.current();
      }
    };
    window.addEventListener('popstate', onPop);
    return () => {
      window.removeEventListener('popstate', onPop);
      if (pushed.current) {
        pushed.current = false;
        window.history.back();
      }
    };
  }, []);
  useEffect(() => {
    if (held && !pushed.current) {
      window.history.pushState({ sidePanel: true }, '');
      pushed.current = true;
    } else if (!held && pushed.current) {
      pushed.current = false;
      ownPop.current = true;
      window.history.back();
    }
  }, [held]);
}
