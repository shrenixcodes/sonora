import { defineConfig } from "vitest/config";
import path from "node:path";

/** `pnpm test:live`: only the checks against YouTube Music itself, which need the network. */
export default defineConfig({
  resolve: {
    alias: {
      "@": path.resolve(import.meta.dirname, "src"),
    },
  },
  test: {
    include: ["tests/live/**/*.test.ts"],
  },
});
