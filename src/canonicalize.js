/**
 * Recursively sorts object keys for deterministic JSON serialization and hashing.
 * Leaves arrays in order and primitives untouched.
 * @param {unknown} value
 * @returns {unknown}
 */
export function canonicalize(value) {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value instanceof Date) return { $date: Number.isNaN(value.getTime()) ? 'Invalid Date' : value.toISOString() };
  if (value instanceof RegExp) return { $regexp: String(value) };
  if (value instanceof Set) return { $set: [...value].map(canonicalize) };
  if (value instanceof Map) {
    return {
      $map: [...value.entries()]
        .map(([k, v]) => [canonicalize(k), canonicalize(v)])
        .sort((a, b) => JSON.stringify(a[0]).localeCompare(JSON.stringify(b[0]))),
    };
  }
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((k) => [k, canonicalize(value[k])])
    );
  }
  return value;
}
