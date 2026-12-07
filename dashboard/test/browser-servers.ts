export const OWN_APP_URL = 'http://host.docker.internal:3921';

// In a swarmloop browser check the app is served by `screens` at another address, while CI and local runs serve it here.
export function servesOwnApp(appUrl: string | undefined): boolean {
  return !appUrl || new URL(appUrl).origin === new URL(OWN_APP_URL).origin;
}
