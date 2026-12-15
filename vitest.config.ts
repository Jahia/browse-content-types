import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: { "@jahia/jcontent": new URL("./src/javascript/__mocks__/jcontent.ts", import.meta.url).pathname },
  },
  test: {
    environment: "jsdom",
    include: ["src/javascript/**/*.spec.{js,jsx,ts,tsx}"],
    setupFiles: ["./vitest.setup.ts"],
    // Moonstone imports its stylesheet, which Node cannot load.
    server: { deps: { inline: ["@jahia/moonstone"] } },
  },
});
