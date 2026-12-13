import { defineConfig } from "vite-plus";

export default defineConfig({
  // Imported agent skills must remain exact upstream copies, including scripts.
  // A TanStack Frontend's route tree is rewritten by TanStack Router on every
  // dev and build, so it stays exactly as the router writes it.
  fmt: {
    ignorePatterns: [
      ".agents/skills/**",
      ".claude/skills/**",
      "apps/frontend/src/routeTree.gen.ts",
    ],
  },
  lint: {
    ignorePatterns: [
      ".agents/skills/**",
      ".claude/skills/**",
      "apps/frontend/src/routeTree.gen.ts",
    ],
  },
  // Pre-commit (.vite-hooks/pre-commit): format and lint only what's staged.
  // The full check list runs before every push (.vite-hooks/pre-push), which
  // keeps Cloudflare CI runs — billed per container-second — mostly green.
  staged: {
    "**/*.{js,cjs,mjs,jsx,ts,tsx}": [
      "vp fmt --write --no-error-on-unmatched-pattern",
      "vp lint --no-error-on-unmatched-pattern",
    ],
    "**/*.{json,jsonc,md,mdx,css,scss,html}": "vp fmt --write --no-error-on-unmatched-pattern",
  },
});
