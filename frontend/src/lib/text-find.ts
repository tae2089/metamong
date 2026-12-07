/**
 * Returns a range for each occurrence of query in the text of roots, in
 * document order and without overlaps. The match ignores case and may span
 * elements, such as a word split by syntax highlighting. A blank query finds
 * nothing.
 */
export function findTextRanges(roots: Iterable<Element>, query: string): Range[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return [];
  const ranges: Range[] = [];
  for (const root of roots) {
    const nodes: Text[] = [];
    const starts: number[] = [];
    let text = "";
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const value = (node as Text).data;
      // Lowercasing may change the length of a few characters; such a node
      // is matched by its exact case so the offsets stay right.
      const lower = value.toLowerCase();
      nodes.push(node as Text);
      starts.push(text.length);
      text += lower.length === value.length ? lower : value;
    }
    // Finds the text node that holds offset; end means the offset closes a match.
    const locate = (offset: number, end: boolean) => {
      let i = nodes.length - 1;
      while (i > 0 && (end ? starts[i] >= offset : starts[i] > offset)) i--;
      return { node: nodes[i], offset: offset - starts[i] };
    };
    for (let at = text.indexOf(needle); at >= 0; at = text.indexOf(needle, at + needle.length)) {
      const start = locate(at, false);
      const end = locate(at + needle.length, true);
      const range = document.createRange();
      range.setStart(start.node, start.offset);
      range.setEnd(end.node, end.offset);
      ranges.push(range);
    }
  }
  return ranges;
}
