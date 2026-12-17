/** PostgreSQL text cannot hold U+0000, so each one becomes U+FFFD, the replacement character. */
export function postgresText(value: string): string {
  return value.replaceAll('\u0000', '�');
}
