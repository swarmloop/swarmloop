/** The files a plan item names: the list after `files:` up to ` - proof:` or the end of the item. */
export function itemFiles(item: string): string[] {
  const start = item.indexOf(' - files: ');
  if (start < 0) return [];
  const rest = item.slice(start + ' - files: '.length);
  const end = rest.indexOf(' - proof:');
  return (end < 0 ? rest : rest.slice(0, end))
    .split(',')
    .map((file) => file.trim())
    .filter(Boolean);
}
