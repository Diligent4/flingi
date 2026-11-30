import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";
import pulse from "./eslint-rules/no-decorative-emoji.mjs";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  {
    plugins: { pulse },
    rules: { "pulse/no-decorative-emoji": "error" },
  },
  {
    // The one deliberate exception: the emoji reaction picker and reaction display.
    files: ["src/components/reactions/**"],
    rules: { "pulse/no-decorative-emoji": "off" },
  },
  {
    // Test fixtures intentionally contain emoji to exercise the detectors.
    files: ["tests/**"],
    rules: { "pulse/no-decorative-emoji": "off" },
  },
  globalIgnores([".next/**", "out/**", "build/**", "next-env.d.ts", "src/generated/**"]),
]);

export default eslintConfig;
