import { configDefaults, defineConfig } from "vitest/config";
import path from "node:path";

export default defineConfig({
  resolve: {
    alias: {
      "@": path.resolve(import.meta.dirname, "src"),
    },
  },
  test: {
    environment: "jsdom",
    globals: true,
    pool: "vmThreads",
    // The live YouTube Music checks need the network; they run with `pnpm test:live`.
    exclude: [...configDefaults.exclude, "tests/live/**"],
  },
});
