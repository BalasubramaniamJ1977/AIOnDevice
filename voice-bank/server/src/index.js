const { createDb } = require("./db");
const { createApp } = require("./app");

const PORT = process.env.PORT || 4000;
const db = createDb();
const app = createApp(db);

// 0.0.0.0 so an Android emulator (10.0.2.2) or a phone on the same
// network can reach the mock API during development.
app.listen(PORT, "0.0.0.0", () => {
  console.log(`Voice Bank mock API listening on http://localhost:${PORT}`);
  console.log(`  SSE chat:  GET /api/chat/stream?q=what+is+my+balance`);
});
