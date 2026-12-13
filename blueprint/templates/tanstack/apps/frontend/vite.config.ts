import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite-plus";

// Alchemy Website.Vite adds its Cloudflare plugin at deploy time.
export default defineConfig({
  envPrefix: ["VITE_", "PUBLIC_"],
  // TanStack Router writes src/routeTree.gen.ts on every dev and build; it is
  // committed as the router writes it, and the formatter leaves it alone.
  plugins: [tanstackStart({ router: { quoteStyle: "double", semicolons: true } }), react()],
  build: { rolldownOptions: { external: ["cloudflare:workers"] } },
  fmt: {
    ignorePatterns: [
      "dist/**",
      ".tanstack/**",
      ".output/**",
      "node_modules/**",
      "src/routeTree.gen.ts",
    ],
  },
  lint: {
    ignorePatterns: [
      "dist/**",
      ".tanstack/**",
      ".output/**",
      "node_modules/**",
      "src/routeTree.gen.ts",
    ],
  },
});
