/** An item of the menu: 36 px tall on a pointer, 40 px on a phone, where it is a touch target. */
export function itemSx(phone: boolean): {
  height: number;
  minHeight: number;
  gap: number;
  px: number;
  typography: string;
} {
  const height = phone ? 40 : 36;
  return { height, minHeight: height, gap: 1.5, px: 2, typography: 'body2' };
}
