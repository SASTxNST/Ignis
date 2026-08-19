// ESLint 9 flat config.
//
// Replaces the old .eslintrc.json, which ESLint 9 does not read — `npm run
// lint` failed outright with "couldn't find an eslint.config.(js|mjs|cjs)
// file", so none of these rules had ever actually run.

const js = require("@eslint/js");
const tsParser = require("@typescript-eslint/parser");
const tsPlugin = require("@typescript-eslint/eslint-plugin");
const reactHooks = require("eslint-plugin-react-hooks");

module.exports = [
  {
    ignores: ["**/dist/**", "**/node_modules/**", "**/*.js", "**/*.cjs", "**/*.mjs"],
  },
  js.configs.recommended,
  {
    files: ["**/*.ts", "**/*.tsx"],
    languageOptions: {
      parser: tsParser,
      ecmaVersion: 2022,
      sourceType: "module",
      parserOptions: {
        ecmaFeatures: { jsx: true },
      },
      globals: {
        // Node
        process: "readonly",
        console: "readonly",
        require: "readonly",
        module: "writable",
        __dirname: "readonly",
        setTimeout: "readonly",
        clearTimeout: "readonly",
        setInterval: "readonly",
        clearInterval: "readonly",
        // Browser
        window: "readonly",
        document: "readonly",
        fetch: "readonly",
        Response: "readonly",
        RequestInit: "readonly",
        requestAnimationFrame: "readonly",
        cancelAnimationFrame: "readonly",
        structuredClone: "readonly",
        HTMLDivElement: "readonly",
        HTMLInputElement: "readonly",
        HTMLSelectElement: "readonly",
      },
    },
    plugins: {
      "@typescript-eslint": tsPlugin,
      "react-hooks": reactHooks,
    },
    rules: {
      ...tsPlugin.configs.recommended.rules,
      ...reactHooks.configs.recommended.rules,

      // Disallow `any` — use `unknown` instead at trust boundaries
      "@typescript-eslint/no-explicit-any": "error",

      // Unused variables should be prefixed with _ to signal intent
      "@typescript-eslint/no-unused-vars": [
        "error",
        { argsIgnorePattern: "^_", varsIgnorePattern: "^_" },
      ],

      // TS handles undefined-variable detection; the base rule produces false
      // positives on type-only names.
      "no-undef": "off",

      "@typescript-eslint/explicit-module-boundary-types": "off",
      "react-hooks/rules-of-hooks": "error",
      "react-hooks/exhaustive-deps": "warn",
      "prefer-const": "error",
      "no-console": ["warn", { allow: ["warn", "error", "log"] }],
    },
  },
];
