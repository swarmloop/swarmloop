/** The size of a render, in CSS pixels. */
export interface PageSize {
  width: number;
  height: number;
}

/** A size as a failure line writes it: `WxH`. */
export function sizeName(size: PageSize): string {
  return `${size.width}x${size.height}`;
}

/** The words a failure line adds for its size: ` at WxH`, or nothing when the check has no size. */
export function atSize(size?: PageSize): string {
  return size ? ` at ${sizeName(size)}` : '';
}
