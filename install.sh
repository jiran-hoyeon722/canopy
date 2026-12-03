#!/usr/bin/env bash
# Canopy 설치 스크립트
#   curl -fsSL https://raw.githubusercontent.com/jiran-hoyeon722/canopy/main/install.sh | bash
# 환경 변수
#   CANOPY_VERSION=v0.3.0   특정 버전 설치 (기본: 최신 릴리스)
#   INSTALL_DIR=~/Applications  설치 위치 (기본: /Applications)
set -euo pipefail

REPO="jiran-hoyeon722/canopy"
APP_NAME="Canopy.app"

info() { printf '==> %s\n' "$*"; }
fail() { printf '오류: %s\n' "$*" >&2; exit 1; }

WORK_DIR=""
MOUNT_POINT=""
STAGING=""
cleanup() {
  if [[ -n "$STAGING" ]]; then
    rm -rf "$STAGING"
  fi
  if [[ -n "$MOUNT_POINT" ]]; then
    hdiutil detach -quiet "$MOUNT_POINT" >/dev/null 2>&1 || hdiutil detach -force -quiet "$MOUNT_POINT" >/dev/null 2>&1 || true
  fi
  if [[ -n "$WORK_DIR" ]]; then
    rm -rf "$WORK_DIR"
  fi
}

find_dmg_url() {
  local api
  if [[ -n "${CANOPY_VERSION:-}" ]]; then
    [[ "$CANOPY_VERSION" =~ ^v[0-9]+\.[0-9]+\.[0-9]+([-.][0-9A-Za-z.-]+)?$ ]] \
      || fail "CANOPY_VERSION 형식이 올바르지 않습니다: '$CANOPY_VERSION' (예: v0.3.0)"
    api="https://api.github.com/repos/$REPO/releases/tags/$CANOPY_VERSION"
  else
    api="https://api.github.com/repos/$REPO/releases/latest"
  fi

  local json
  json="$(curl -fsSL -H 'Accept: application/vnd.github+json' "$api")" \
    || fail "릴리스 정보를 가져오지 못했습니다 ($api). 네트워크 연결이나 버전 이름을 확인하세요. GitHub API 호출 한도에 걸렸다면 잠시 뒤 다시 시도하세요."

  local url
  url="$(printf '%s\n' "$json" \
    | grep -o '"browser_download_url"[[:space:]]*:[[:space:]]*"[^"]*_universal\.dmg"' \
    | head -n 1 \
    | sed -E 's/.*"(https:[^"]*)"$/\1/' || true)"
  [[ -n "$url" ]] || fail "릴리스에서 *_universal.dmg 파일을 찾지 못했습니다 ($api)."
  printf '%s\n' "$url"
}

quit_running_app() {
  local app="$1/$APP_NAME"
  local target="$app/Contents/MacOS/"
  pgrep -f "$target" >/dev/null 2>&1 || return 0

  info "실행 중인 Canopy를 종료합니다"
  osascript -e "tell application \"$app\" to quit" >/dev/null 2>&1 || true
  local i
  for ((i = 0; i < 20; i++)); do
    pgrep -f "$target" >/dev/null 2>&1 || return 0
    sleep 0.5
  done
  fail "Canopy가 종료되지 않았습니다. 앱을 직접 종료(⌘Q)한 뒤 다시 실행하세요."
}

main() {
  [[ "$(uname -s)" == "Darwin" ]] || fail "Canopy는 macOS 전용입니다."
  local cmd
  for cmd in curl hdiutil ditto xattr osascript pgrep; do
    command -v "$cmd" >/dev/null 2>&1 || fail "'$cmd' 명령을 찾을 수 없습니다."
  done

  local install_dir="${INSTALL_DIR:-/Applications}"
  install_dir="${install_dir%/}"
  if [[ ! -d "$install_dir" && -n "${INSTALL_DIR:-}" ]]; then
    mkdir -p "$install_dir" 2>/dev/null || fail "설치 위치를 만들지 못했습니다: $install_dir"
  fi
  [[ -d "$install_dir" ]] || fail "설치 위치가 없습니다: $install_dir"
  [[ -w "$install_dir" ]] || fail "설치 위치에 쓸 권한이 없습니다: $install_dir (INSTALL_DIR=~/Applications 로 바꾸거나 관리자 계정으로 실행하세요)"

  trap cleanup EXIT
  trap 'exit 130' INT TERM

  info "릴리스 정보를 확인합니다 (${CANOPY_VERSION:-최신 버전})"
  local url
  url="$(find_dmg_url)"

  WORK_DIR="$(mktemp -d "${TMPDIR:-/tmp}/canopy-install.XXXXXX")"
  local dmg="$WORK_DIR/${url##*/}"
  info "내려받는 중: ${url##*/}"
  curl -fL --progress-bar -o "$dmg" "$url" || fail "다운로드에 실패했습니다: $url"

  info "디스크 이미지를 엽니다"
  MOUNT_POINT="$WORK_DIR/mnt"
  mkdir -p "$MOUNT_POINT"
  hdiutil attach -nobrowse -readonly -noautoopen -quiet -mountpoint "$MOUNT_POINT" "$dmg" \
    || { MOUNT_POINT=""; fail "디스크 이미지를 열지 못했습니다. 파일이 손상되었을 수 있습니다: $dmg"; }
  [[ -d "$MOUNT_POINT/$APP_NAME" ]] || fail "디스크 이미지 안에 $APP_NAME 이 없습니다."

  quit_running_app "$install_dir"

  local dest="$install_dir/$APP_NAME"
  STAGING="$install_dir/.$APP_NAME.installing.$$"
  info "$dest 에 설치합니다"
  rm -rf "$STAGING"
  ditto "$MOUNT_POINT/$APP_NAME" "$STAGING" || fail "앱을 복사하지 못했습니다: $STAGING"
  rm -rf "$dest" || fail "기존 앱을 지우지 못했습니다: $dest"
  mv "$STAGING" "$dest" || fail "앱을 옮기지 못했습니다: $dest"
  STAGING=""

  # Gatekeeper가 서명 없는 앱을 막지 않도록 다운로드 격리 표시를 지운다.
  xattr -dr com.apple.quarantine "$dest" 2>/dev/null || true

  local version
  version="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' "$dest/Contents/Info.plist" 2>/dev/null || echo '알 수 없음')"
  info "Canopy $version 설치를 마쳤습니다: $dest"
  printf '    실행: open "%s"\n' "$dest"
}

main "$@"
