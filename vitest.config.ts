import { defineConfig } from "vitest/config";

// The @jahia/jcontent remote exists only in a running jContent, and Vitest cannot mock a module it
// cannot resolve: the alias gives it an empty stub, which each spec mocks.
const jcontent = new URL("./src/javascript/__mocks__/jcontent.ts", import.meta.url).pathname;

export default defineConfig({
  resolve: { alias: { "@jahia/jcontent": jcontent } },
  test: {
    environment: "jsdom",
    include: ["src/javascript/**/*.spec.{js,jsx,ts,tsx}"],
    setupFiles: ["./vitest.setup.ts"],
    // Moonstone imports its stylesheet, which Node cannot load.
    server: { deps: { inline: ["@jahia/moonstone"] } },
  },
});
