const CHOSEONG = [
  "ㄱ",
  "ㄲ",
  "ㄴ",
  "ㄷ",
  "ㄸ",
  "ㄹ",
  "ㅁ",
  "ㅂ",
  "ㅃ",
  "ㅅ",
  "ㅆ",
  "ㅇ",
  "ㅈ",
  "ㅉ",
  "ㅊ",
  "ㅋ",
  "ㅌ",
  "ㅍ",
  "ㅎ",
] as const;

const HANGUL_BASE = 0xac00;
const HANGUL_END = 0xd7a3;
const CHOSEONG_SET = new Set<string>(CHOSEONG);

function charMatches(targetChar: string, queryChar: string): boolean {
  if (targetChar.toLowerCase() === queryChar) return true;
  if (CHOSEONG_SET.has(queryChar)) {
    const code = targetChar.codePointAt(0) ?? 0;
    if (code >= HANGUL_BASE && code <= HANGUL_END) {
      const idx = Math.floor((code - HANGUL_BASE) / 588);
      return CHOSEONG[idx] === queryChar;
    }
  }
  return false;
}

/**
 * Matches `text` against `query` using case-insensitive substring matching
 * as well as Korean initial consonant (choseong) matching (including mixed queries).
 */
export function matchesSearch(text: string, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  const lower = text.toLowerCase();
  if (lower.includes(q)) return true;

  const qChars = [...q];
  const tChars = [...text];
  if (qChars.length > tChars.length) return false;

  for (let start = 0; start <= tChars.length - qChars.length; start++) {
    let ok = true;
    for (let i = 0; i < qChars.length; i++) {
      if (!charMatches(tChars[start + i], qChars[i])) {
        ok = false;
        break;
      }
    }
    if (ok) return true;
  }
  return false;
}
