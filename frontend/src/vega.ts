/**
 * Checks a Vega-Lite payload before vega-embed sees it (docs/frontend.md §4,
 * docs/security.md §4). Agent payloads are untrusted.
 */
export type Prepared = { spec: Record<string, unknown> } | { error: string };

export function prepareSpec(payload: unknown): Prepared {
  if (!isObject(payload)) {
    return { error: "Vega-Lite spec은 JSON 객체여야 합니다" };
  }
  if (hasUrl(payload)) {
    return {
      error:
        "외부 URL을 막으려고 `url` 키는 어디에도 쓸 수 없습니다. 데이터는 spec 안의 values로 넣고, 행에 `url` 필드가 있으면 이름을 바꿔 주세요",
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
