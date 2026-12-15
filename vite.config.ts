import jahia from "@jahia/vite-federation-plugin";
import { defineConfig } from "vite";

export default defineConfig(({ mode }) => ({
  build: {
    outDir: "./src/main/resources/javascript/apps/",
    emptyOutDir: true,
    minify: mode !== "development",
  },
  plugins: [
    jahia({
      // The key of the former webpack build. A name equal to the name of the Jahia module
      // blocks the rendering of the UI, as quick-find and site-history found.
      name: "browseContentTypes",
      exposes: { "./init": "./src/javascript/init.js" },
    }),
  ],
}));
