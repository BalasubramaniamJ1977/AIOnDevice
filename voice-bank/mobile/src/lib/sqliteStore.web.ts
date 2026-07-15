// Web build only: Metro resolves this file instead of sqliteStore.ts when
// bundling for the browser. Native SQLite (and its wasm setup) isn't needed
// for the web preview, so the in-memory store stands in with identical
// behaviour and seed data.
export { createMemoryStore as createSqliteStore } from "./memoryStore";
