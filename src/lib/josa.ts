export type JosaPair = "와/과" | "을/를" | "이/가" | "은/는" | "로/으로";

// [after a final consonant, after a vowel]
const FORMS: Record<JosaPair, [string, string]> = {
  "와/과": ["과", "와"],
  "을/를": ["을", "를"],
  "이/가": ["이", "가"],
  "은/는": ["은", "는"],
  "로/으로": ["으로", "로"],
};

const HANGUL_START = 0xac00;
const HANGUL_END = 0xd7a3;
const RIEUL = 8;

// Final consonant of each digit read aloud (영 일 이 삼 사 오 육 칠 팔 구), as a jongseong index.
const DIGIT_JONG = [21, RIEUL, 0, 16, 0, 0, 1, RIEUL, RIEUL, 0];

// Jongseong index of how the word's last letter is read (0 = none). Latin endings follow common loanword readings:
// main 메인, tool 툴, team 팀, lib 립, app 앱, git 깃 — but test 테스트, feat 피트 (a cluster or long vowel ends in 으).
function finalOf(word: string): number {
  const last = [...word.replace(/[^0-9A-Za-z가-힣]+$/u, "")].pop();
  if (!last) return 0;
  const code = last.codePointAt(0)!;
  if (code >= HANGUL_START && code <= HANGUL_END) return (code - HANGUL_START) % 28;
  if (/[0-9]/.test(last)) return DIGIT_JONG[Number(last)];
  const c = last.toLowerCase();
  if (c === "l") return RIEUL;
  if (c === "m") return 16;
  if (c === "n") return 4;
  const latin = word.replace(/[^0-9A-Za-z]+$/, "").toLowerCase();
  if (/ng$/.test(latin)) return 21;
  if (/(^|[^aeiou])[aeiou](b|p|pp)$/.test(latin)) return 17;
  if (/([^aeiou][aeiou]k|ck)$/.test(latin)) return 1;
  if (/(^|[^aeiou])[aeiou]t$/.test(latin)) return 19;
  return 0;
}

// Only the particle, for markup that puts the word and the particle in separate elements.
export function particle(word: string, pair: JosaPair): string {
  const [withFinal, withVowel] = FORMS[pair];
  const jong = finalOf(word);
  if (pair === "로/으로" && jong === RIEUL) return withVowel;
  return jong === 0 ? withVowel : withFinal;
}

export const josa = (word: string, pair: JosaPair) => word + particle(word, pair);
