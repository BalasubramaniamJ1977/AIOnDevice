const Database = require("better-sqlite3");
const path = require("path");
const { seed } = require("./seed");

function createDb(file) {
  // ":memory:" is used by tests; the default persists next to the source.
  const db = new Database(file || path.join(__dirname, "..", "bank.db"));
  db.pragma("journal_mode = WAL");
  seed(db);
  return db;
}

module.exports = { createDb };
