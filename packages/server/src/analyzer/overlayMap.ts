const makeEntry = <K, V>(entry: [K, V]): [K, V] => entry;
const makeKey = <K, V>(entry: [K, V]): K => entry[0];
const makeValue = <K, V>(entry: [K, V]): V => entry[1];

/**
 * Creates a copy-on-write Map layered over an immutable base ReadonlyMap in O(1) time without cloning entries.
 */
export const createOverlayMap = <K, V>(base: ReadonlyMap<K, V>): Map<K, V> => {
  let own: Map<K, V> | undefined;
  let deleted: Set<K> | undefined;
  let cleared = false;

  const createPhaseIterator = <T>(project: (entry: [K, V]) => T): IterableIterator<T> => {
    const stepBase = cleared ? undefined : base.entries();
    const stepOwn = own?.entries();
    let inOwn = stepBase === undefined;

    const iterator: IterableIterator<T> = {
      'next': () => {
        if (inOwn === false && stepBase !== undefined)
          while (true) {
            const step = stepBase.next();
            if (step.done === true) {
              inOwn = true;
              break;
            }
            const key = step.value[0];
            if (deleted?.has(key) === true || own?.has(key) === true) continue;
            return { 'done': false, 'value': project(step.value) };
          }
        if (stepOwn !== undefined) {
          const step = stepOwn.next();
          if (step.done !== true) return { 'done': false, 'value': project(step.value) };
        }
        return { 'done': true, 'value': undefined };
      },
      [Symbol.iterator]: () => iterator,
    };

    return iterator;
  };

  const map: Map<K, V> = {
    get 'size'() {
      if (cleared) return own?.size ?? 0;
      if (own === undefined && deleted === undefined) return base.size;
      let count = base.size - (deleted?.size ?? 0);
      if (own !== undefined) for (const key of own.keys()) if (base.has(key) === false) count++;
      return count;
    },
    'clear': () => {
      cleared = true;
      own?.clear();
      deleted?.clear();
    },
    'delete': (key: K): boolean => {
      const inOwn = own?.delete(key) ?? false;
      const inBase = cleared === false && base.has(key) && (deleted?.has(key) ?? false) === false;
      if (inBase) (deleted ??= new Set()).add(key);
      return inOwn || inBase;
    },
    'forEach': (callbackfn: (value: V, key: K, owner: Map<K, V>) => void): void => {
      if (cleared === false)
        for (const [key, value] of base) {
          if (deleted?.has(key) === true || own?.has(key) === true) continue;
          callbackfn(value, key, map);
        }
      if (own !== undefined) for (const [key, value] of own) callbackfn(value, key, map);
    },
    'get': (key: K): V | undefined => {
      if (own !== undefined) {
        const value = own.get(key);
        if (value !== undefined || own.has(key)) return value;
      }
      if (cleared || deleted?.has(key) === true) return undefined;
      return base.get(key);
    },
    'has': (key: K): boolean => {
      if (own !== undefined && own.has(key)) return true;
      if (cleared || deleted?.has(key) === true) return false;
      return base.has(key);
    },
    'set': (key: K, value: V): Map<K, V> => {
      (own ??= new Map()).set(key, value);
      deleted?.delete(key);
      return map;
    },
    'entries': (): IterableIterator<[K, V]> => createPhaseIterator(makeEntry),
    'keys': (): IterableIterator<K> => createPhaseIterator(makeKey),
    'values': (): IterableIterator<V> => createPhaseIterator(makeValue),
    [Symbol.iterator]: (): IterableIterator<[K, V]> => createPhaseIterator(makeEntry),
    [Symbol.toStringTag]: 'Map',
  };

  return map;
};
