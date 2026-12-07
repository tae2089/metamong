import { msg } from "@lit/localize";

/**
 * Checks a Vega-Lite payload before vega-embed sees it (docs/frontend.md §4,
 * docs/security.md §4). Agent payloads are untrusted.
 */
export type Prepared = { spec: Record<string, unknown> } | { error: string };

export function prepareSpec(payload: unknown): Prepared {
  if (!isObject(payload)) {
    return { error: msg("The Vega-Lite spec must be a JSON object") };
  }
  if (hasUrl(payload)) {
    return {
      error: msg(
        "The `url` key is not allowed anywhere, to block external URLs. Put the data in the spec as values, and rename any `url` field in rows",
      ),
    };
  }
  // vega-embed merges usermeta.embedOptions into its options, so drop it.
  const spec = { ...payload };
  delete spec.usermeta;
  return { spec };
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** Reports a "url" key anywhere: data sources and image marks alike. */
function hasUrl(v: unknown): boolean {
  if (Array.isArray(v)) return v.some(hasUrl);
  if (!isObject(v)) return false;
  return Object.entries(v).some(([k, child]) => k === "url" || hasUrl(child));
}
