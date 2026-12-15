import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";

const url = "https://raw.githubusercontent.com/Jahia/jahia-dev/v1.1.0/oxlintrc.json";
const sha256 = "4837fb22a15585c34ede4c957e72defc706b3d90fcfac422f8aadd6793a1ff19";
const cache = new URL(`node_modules/.cache/jahia-dev/${sha256}.json`, import.meta.url);
const digest = (text: string) => createHash("sha256").update(text).digest("hex");

async function load() {
  const cached = await readFile(cache, "utf8").catch(() => "");
  if (digest(cached) === sha256) return JSON.parse(cached);
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
  const text = await response.text();
  if (digest(text) !== sha256) throw new Error(`${url}: sha256 is ${digest(text)}`);
  await mkdir(new URL(".", cache), { recursive: true });
  await writeFile(cache, text);
  return JSON.parse(text);
}

const shared = await load();

export default {
  extends: [shared],
  env: shared.env,
  globals: shared.globals,
  // tests/ is a package of its own, with its own linter.
  ignorePatterns: ["src/main/resources/javascript/**", "tests/**"],
  rules: {
    // Rules of the former ESLint configuration of the module.
    "import/named": "error",
    "no-unused-vars": ["error", { ignoreRestSiblings: true }],
  },
  overrides: [
    // Off in the files whose code predates oxlint and fails the rule. A new file follows it.
    {
      // A copy of Moonstone, which stays as Moonstone wrote it.
      files: ["src/javascript/vendor/moonstone/**"],
      rules: { "jsx-a11y/prefer-tag-over-role": "off", "react/refs": "off" },
    },
    {
      files: ["src/javascript/ContentTypes/filters/FilterBar/FilterBar.*"],
      rules: { "react/refs": "off" },
    },
    {
      files: ["src/javascript/ContentTypes/filters/FilterBar/FilterSelector.*"],
      rules: {
        // DateTimeInput is read from the namespace, because only Moonstone 2.21 exports it.
        "import/namespace": "off",
        "jsx-a11y/no-static-element-interactions": "off",
        "jsx-a11y/prefer-tag-over-role": "off",
      },
    },
    {
      files: [
        "src/javascript/ContentTypes/ContentTypesRoute.*",
        "src/javascript/ContentTypes/ContentTypesSettingsPanel.*",
        "src/javascript/ContentTypes/ContentTypesTable.*",
        "src/javascript/ContentTypes/useContentTypeColumns.*",
      ],
      rules: { "react/preserve-manual-memoization": "off", "react/set-state-in-effect": "off" },
    },
    {
      // The former ESLint configuration ran plugin:jest/recommended on the specs.
      files: ["**/*.spec.{js,jsx,ts,tsx}"],
      plugins: ["jest"],
      rules: {
        "jest/expect-expect": "warn",
        "jest/no-disabled-tests": "warn",
        "jest/no-focused-tests": "error",
        "jest/no-identical-title": "error",
        "jest/valid-expect": "error",
        "jest/valid-title": "error",
      },
    },
  ],
};
