/** The items of a list that are new or differ, the keys that are gone and the keys in their order. */
export interface ListChanges<T> {
  changed: T[];
  removed: string[];
  order: string[];
}
