import { defineConfig } from "vitest/config";

// The worker's tests. The dashboard app has its own tests in dashboard/.
export default defineConfig({
  test: {
    include: ["src/**/*.spec.ts"],
  },
});
