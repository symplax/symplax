// A deliberately tiny config for the one check that runs in CI.
//
// The main eslint.config.js still reports hundreds of pre-existing errors
// from other rules, so making the full lint blocking would mean fixing all of
// those first and would have kept this gate out of CI indefinitely. This
// enforces the single rule that catches a feature being deleted: an import
// nothing uses.
//
// Widen it as the rest of the codebase is cleaned up.
import tseslint from "typescript-eslint";
import unusedImports from "eslint-plugin-unused-imports";

export default tseslint.config({
  files: ["**/*.{ts,tsx}"],
  ignores: ["dist/**", ".next/**", "node_modules/**", "server/**"],
  languageOptions: {
    parser: tseslint.parser,
    parserOptions: { ecmaFeatures: { jsx: true } },
  },
  // Run with --no-inline-config, so eslint-disable comments in the files are
  // ignored outright. Two reasons: they name rules from plugins this config
  // does not load, and an unknown rule in a disable directive is itself an
  // error; and a check meant to stop a feature silently disappearing should
  // not be silenceable by a comment.
  plugins: { "unused-imports": unusedImports },
  rules: { "unused-imports/no-unused-imports": "error" },
});
