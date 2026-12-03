export interface DiffLine {
  kind: "hunk" | "add" | "del" | "ctx" | "meta";
  oldNo?: number;
  newNo?: number;
  text: string;
}

export function parsePatch(patch: string): DiffLine[] {
  const lines: DiffLine[] = [];
  let oldNo = 0;
  let newNo = 0;
  let inHunk = false;

  const rawLines = patch.split("\n");
  if (rawLines[rawLines.length - 1] === "") rawLines.pop();

  for (const raw of rawLines) {
    if (raw.startsWith("@@")) {
      const m = /^@@ -(\d+)(?:,\d+)? \+(\d+)/.exec(raw);
      oldNo = m ? Number(m[1]) : 0;
      newNo = m ? Number(m[2]) : 0;
      inHunk = true;
      lines.push({ kind: "hunk", text: raw });
    } else if (!inHunk) {
      if (raw.startsWith("Binary files")) lines.push({ kind: "meta", text: "바이너리 파일이라 내용을 보여 줄 수 없습니다." });
    } else if (raw.startsWith("+")) {
      lines.push({ kind: "add", newNo: newNo++, text: raw.slice(1) });
    } else if (raw.startsWith("-")) {
      lines.push({ kind: "del", oldNo: oldNo++, text: raw.slice(1) });
    } else if (raw.startsWith("\\")) {
      lines.push({ kind: "meta", text: raw });
    } else if (raw.startsWith("diff --git")) {
      inHunk = false;
    } else {
      lines.push({ kind: "ctx", oldNo: oldNo++, newNo: newNo++, text: raw.slice(1) });
    }
  }
  return lines;
}
