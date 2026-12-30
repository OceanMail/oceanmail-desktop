// A value from one of Desktop's own lookup tables, by a key that may have
// come from the Station: only the table's own keys count (#387, #393). A
// plain `table[key]` returns inherited members for keys such as
// "constructor" or "__proto__".
export function own(table, key, fallback) {
  return typeof key === "string" && Object.hasOwn(table, key) ? table[key] : fallback;
}
