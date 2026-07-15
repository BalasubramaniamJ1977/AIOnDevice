/** Tests cover the pure-TS core (bank engine, stores, stream contract).
 *  UI-level E2E lives in maestro/chat-flow.yaml and runs on a device. */
module.exports = {
  preset: "ts-jest",
  testEnvironment: "node",
  testMatch: ["**/tests/**/*.test.ts"],
  transform: {
    "^.+\\.ts$": ["ts-jest", { tsconfig: "tsconfig.jest.json" }],
  },
};
