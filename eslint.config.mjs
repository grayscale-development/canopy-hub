import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

// The rule override below is its own config object. Flat config only sees
// plugins declared on that object, and pnpm does not hoist this plugin.
const reactHooksPlugin = nextVitals
  .map((config) => config.plugins?.["react-hooks"])
  .find(Boolean)

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  // Next.js 16.3 surfaces this React Compiler diagnostic for existing browser
  // storage and hydration synchronization effects. Keep it visible without
  // turning the dependency upgrade into a behavior-changing refactor.
  {
    plugins: {
      "react-hooks": reactHooksPlugin,
    },
    rules: {
      "react-hooks/set-state-in-effect": "warn",
    },
  },
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "coverage/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
    "supabase/functions/**",
    // Vendored DOMMatrix polyfill. It is not application style.
    "lib/pdf-dom-matrix.cjs",
    // CommonJS on purpose: the smoke test loads it with node --require.
    "scripts/block-canvas.cjs",
  ]),
]);

export default eslintConfig;
