import js from "@eslint/js";
import globals from "globals";
import tseslint from "typescript-eslint";
import { defineConfig, globalIgnores } from "eslint/config";

export default defineConfig([
  globalIgnores(["dist/**", "apps/web/.svelte-kit/**", "apps/web/.cloudflare/**", "apps/web/.wrangler/**", ".sites-runtime/**"]),
  { languageOptions: { globals: { ...globals.browser, ...globals.node } } },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    // What the browser loads. Svelte files and the shared Core files are checked by
    // apps/web/tests/old-browsers.test.ts, which also knows the other missing methods.
    files: ["apps/web/src/**/*.ts", "lib/*.ts"],
    ignores: [
      "**/*server.ts", "apps/web/src/lib/server/**", "lib/abort-signals.ts",
      "lib/admin-session.ts", "lib/discord-auth.ts", "lib/party.ts",
    ],
    rules: {
      "no-restricted-syntax": ["error",
        {
          selector: "MemberExpression[object.name='AbortSignal'][property.name=/^(any|timeout)$/]",
          message: "Older televisions and iPhones lack this. Use anySignal or timeoutSignal from lib/abort-signals.ts.",
        },
        {
          selector: "MemberExpression[property.name='throwIfAborted']",
          message: "Older televisions lack this. Use throwIfAborted from lib/abort-signals.ts.",
        },
        {
          selector: "Literal[regex.pattern=/\\(\\?<[=!]/]",
          message: "Safari before 16.4 cannot read a lookbehind, and then the whole file fails to load.",
        },
      ],
    },
  },
]);
