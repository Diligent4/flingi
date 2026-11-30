/**
 * Disallows emoji in string literals, template literals and JSX text.
 *
 * Pulse has no decorative emoji in UI labels, headings, buttons, navigation or
 * generated content. The emoji reaction feature is the deliberate exception and
 * is exempted in eslint.config.mjs for src/components/reactions/** only.
 *
 * The pattern matches the runtime check in src/lib/emoji.ts; a test asserts
 * they stay identical.
 */
export const EMOJI_SOURCE = String.raw`\p{Emoji_Presentation}|\p{Extended_Pictographic}️|[#*0-9]️?⃣|\p{Regional_Indicator}`;
const EMOJI = new RegExp(EMOJI_SOURCE, "u");

function check(context, node, text) {
  if (typeof text !== "string") return;
  const match = text.match(EMOJI);
  if (match) {
    context.report({
      node,
      messageId: "emoji",
      data: { emoji: match[0] },
    });
  }
}

const rule = {
  meta: {
    type: "problem",
    docs: { description: "Disallow decorative emoji outside the reaction components" },
    messages: {
      emoji:
        "Decorative emoji \"{{emoji}}\" is not allowed. Use a Lucide icon for interface iconography. Emoji reactions belong in src/components/reactions/.",
    },
    schema: [],
  },
  create(context) {
    return {
      Literal(node) {
        check(context, node, node.value);
      },
      TemplateElement(node) {
        check(context, node, node.value.cooked ?? node.value.raw);
      },
      JSXText(node) {
        check(context, node, node.value);
      },
    };
  },
};

const plugin = { rules: { "no-decorative-emoji": rule } };

export default plugin;
