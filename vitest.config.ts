import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["tests/**/*.test.ts", "src/**/*.test.ts", "packages/**/*.test.ts"],
    exclude: ["node_modules/**", "dist/**", "pi-ai/**", "pi-agent/**"],
    passWithNoTests: true,
  },
});
