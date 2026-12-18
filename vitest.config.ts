import { defineConfig } from "vitest/config";
import path from "node:path";

export default defineConfig({
  resolve: { alias: { "@": path.resolve(import.meta.dirname) } },
  test: { environment: "node", testTimeout: 30000, hookTimeout: 60000, fileParallelism: false },
});
