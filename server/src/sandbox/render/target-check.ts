/** The host of a URL a page may be loaded from, or the reason the render refuses it before any browser is asked. */
export function checkTarget(url: string, leaseHosts: string[]): { ok: true } | { ok: false; reason: string } {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return { ok: false, reason: `${url} is not a URL` };
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, reason: `${url} is not an http or https address` };
  }
  if (!leaseHosts.some((host) => host === parsed.host || host === parsed.hostname)) {
    return { ok: false, reason: `${parsed.host} is not one of the hosts this render may reach` };
  }
  return { ok: true };
}
