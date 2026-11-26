import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // one temp root per run; every workspace the tests make lives in it, and the run fails if any is left behind (test/global-setup.ts)
    globalSetup: ["./test/global-setup.ts"],
  },
});
