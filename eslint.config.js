import js from "@eslint/js";
import globals from "globals";
import reactHooks from "eslint-plugin-react-hooks";
import reactRefresh from "eslint-plugin-react-refresh";
import tseslint from "typescript-eslint";
import unusedImports from "eslint-plugin-unused-imports";

export default tseslint.config(
  { ignores: ["dist"] },
  {
    extends: [js.configs.recommended, ...tseslint.configs.recommended],
    files: ["**/*.{ts,tsx}"],
    languageOptions: {
      ecmaVersion: 2020,
      globals: globals.browser,
    },
    plugins: {
      "react-hooks": reactHooks,
      "react-refresh": reactRefresh,
      "unused-imports": unusedImports,
    },
    rules: {
      ...reactHooks.configs.recommended.rules,
      "react-refresh/only-export-components": ["warn", { allowConstantExport: true }],
      // An import nothing uses is an error, not a style note. A dangling
      // VolumesManager import sat in the app page from 26 June to 4 October:
      // the Settings/CI-CD tab split dropped the component and kept the
      // import, so persistent volumes vanished from the dashboard for three
      // months while the schema, API and agent all kept working. Nothing
      // failed, nothing warned. This would have caught it on the day.
      "unused-imports/no-unused-imports": "error",

      // Unused locals and arguments stay a warning. They are usually a
      // work-in-progress rather than a deleted feature, and making them
      // errors too would bury the rule above in noise. _-prefixed names are
      // the conventional way to say "deliberately unused".
      "unused-imports/no-unused-vars": [
        "warn",
        { vars: "all", varsIgnorePattern: "^_", args: "after-used", argsIgnorePattern: "^_" },
      ],
      "@typescript-eslint/no-unused-vars": "off",
    },
  },
);
