import { html, type TemplateResult } from "lit";
import { common, createLowlight } from "lowlight";

const highlighter = createLowlight(common);
type HighlightNode = ReturnType<typeof highlighter.highlight>["children"][number];

function renderToken(token: HighlightNode): string | TemplateResult {
  if (token.type === "text") return token.value;
  if (token.type !== "element") return "";
  const classes = token.properties.className;
  return html`<span class=${Array.isArray(classes) ? classes.join(" ") : ""}
    >${token.children.map(renderToken)}</span
  >`;
}

export function highlightCode(language: string, code: string) {
  if (code.length > 32768 || !language || !highlighter.registered(language)) return code;
  return highlighter.highlight(language, code).children.map(renderToken);
}
