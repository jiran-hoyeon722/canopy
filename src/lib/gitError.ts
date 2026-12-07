const RULES: [RegExp, string][] = [
  [/git 실행 실패/, "git을 실행하지 못했습니다. git이 설치돼 있는지 확인해 주세요."],
  [/dubious ownership|safe\.directory/i, "다른 사용자 소유 폴더라 git이 읽기를 거부했습니다 (safe.directory 설정 필요)."],
  [/permission denied|operation not permitted/i, "폴더를 읽을 권한이 없습니다."],
  [/\.lock'?: file exists|unable to create .*\.lock/i, "다른 git 작업이 저장소를 잠그고 있습니다."],
  [/bad object|bad revision|unknown revision|corrupt|loose object|packfile/i, "커밋 정보를 읽지 못했습니다. 저장소가 손상됐을 수 있습니다."],
  [/not a git repository|git 레포가 아닙니다/i, "git 저장소를 찾지 못했습니다. 폴더가 옮겨졌거나 .git이 지워졌을 수 있습니다."],
  [/no such file or directory|폴더가 없습니다/i, "폴더를 찾지 못했습니다. 옮겨졌거나 지워졌을 수 있습니다."],
  [/timed? ?out/i, "git이 제때 응답하지 않았습니다."],
];

// One plain line for the tile; the raw stderr stays available beside it.
export function gitErrorSummary(raw: string): string {
  for (const [re, text] of RULES) if (re.test(raw)) return text;
  return "그래프를 읽지 못했습니다.";
}
