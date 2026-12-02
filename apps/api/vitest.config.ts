import swc from "unplugin-swc";
import { defineConfig } from "vitest/config";

// SWC compiles decorators with metadata, which NestJS dependency injection needs.
export default defineConfig({
  plugins: [swc.vite({ module: { type: "es6" } })],
  test: {
    globalSetup: ["test/global-setup.ts"],
    include: ["test/**/*.e2e.ts"],
    fileParallelism: false,
    testTimeout: 30_000,
    hookTimeout: 120_000,
  },
});
