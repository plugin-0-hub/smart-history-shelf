#!/usr/bin/env bash
# 上传并发布扩展包到 Chrome 应用商店（Chrome Web Store API v1.1）。
set -euo pipefail

usage() {
  cat <<'EOF'
用法: scripts/publish.sh [zip路径] [--upload-only] [--target default|trustedTesters] [--bump [patch|minor|major]] [--skip-build] [--yes]

需要环境变量:
  CWS_EXTENSION_ID   商店条目 ID（扩展 ID）
  CWS_CLIENT_ID      OAuth 2.0 客户端 ID
  CWS_CLIENT_SECRET  OAuth 2.0 客户端密钥
  CWS_REFRESH_TOKEN  refresh token，scope 需包含 https://www.googleapis.com/auth/chromewebstore

未传 zip 路径时默认使用 scripts/build.sh 的产物；上传成功后可选择是否立即发布。
EOF
}

ZIP=""
UPLOAD_ONLY=0
TARGET="default"
SKIP_BUILD=0
ASSUME_YES=0
BUMP_ARGS=()
while [ $# -gt 0 ]; do
  case "$1" in
    --upload-only) UPLOAD_ONLY=1; shift ;;
    --target) TARGET="${2:-}"; [ -n "$TARGET" ] || { echo "--target 需要取值" >&2; exit 1; }; shift 2 ;;
    --bump)
      BUMP_ARGS=(--bump); shift
      case "${1:-}" in
        patch|minor|major) BUMP_ARGS=(--bump "$1"); shift ;;
      esac
      ;;
    --skip-build) SKIP_BUILD=1; shift ;;
    --yes|-y) ASSUME_YES=1; shift ;;
    -h|--help) usage; exit 0 ;;
    -*) echo "未知参数: $1" >&2; usage >&2; exit 1 ;;
    *) ZIP="$1"; shift ;;
  esac
done

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
[ -f "$PROJECT_ROOT/src/manifest.json" ] || { echo "未找到 src/manifest.json" >&2; exit 1; }

if [ -z "$ZIP" ]; then
  if [ "$SKIP_BUILD" = "0" ]; then
    "$SCRIPT_DIR/build.sh" --check ${BUMP_ARGS[@]+"${BUMP_ARGS[@]}"}
  fi
  ZIP="$(find "$PROJECT_ROOT/dist" -maxdepth 1 -name 'history-shelf-*.zip' -print 2>/dev/null | sort | tail -n 1)"
  [ -n "$ZIP" ] || { echo "dist 下没有可上传的 zip，请先运行 scripts/build.sh" >&2; exit 1; }
fi
[ -f "$ZIP" ] || { echo "zip 不存在: $ZIP" >&2; exit 1; }

for name in CWS_EXTENSION_ID CWS_CLIENT_ID CWS_CLIENT_SECRET CWS_REFRESH_TOKEN; do
  if [ -z "${!name:-}" ]; then
    echo "缺少环境变量 $name（见脚本头部说明）" >&2
    exit 1
  fi
done

json_field() {
  python3 -c 'import json,sys;data=json.load(sys.stdin);print(data.get(sys.argv[1],""))' "$1"
}

echo "获取访问令牌…"
TOKEN_RESPONSE="$(curl -sS -X POST https://oauth2.googleapis.com/token \
  -d "client_id=$CWS_CLIENT_ID" \
  -d "client_secret=$CWS_CLIENT_SECRET" \
  -d "refresh_token=$CWS_REFRESH_TOKEN" \
  -d "grant_type=refresh_token")"
ACCESS_TOKEN="$(printf '%s' "$TOKEN_RESPONSE" | json_field access_token || true)"
if [ -z "$ACCESS_TOKEN" ]; then
  echo "获取访问令牌失败: $TOKEN_RESPONSE" >&2
  exit 1
fi

echo "上传 ${ZIP#"$PROJECT_ROOT"/}…（$TARGET）"
UPLOAD_RESPONSE="$(curl -sS -X PUT \
  -H "Authorization: Bearer $ACCESS_TOKEN" \
  -H "x-goog-api-version: 2" \
  -H "Content-Type: application/zip" \
  --data-binary @"$ZIP" \
  "https://www.googleapis.com/upload/chromewebstore/v1.1/items/$CWS_EXTENSION_ID?uploadType=media")"
UPLOAD_STATE="$(printf '%s' "$UPLOAD_RESPONSE" | json_field uploadState || true)"
if [ "$UPLOAD_STATE" != "SUCCESS" ]; then
  echo "上传失败: $UPLOAD_RESPONSE" >&2
  exit 1
fi
echo "上传成功"

if [ "$UPLOAD_ONLY" = "1" ]; then
  echo "已上传但未发布（--upload-only）；可在商店后台手动提交审核。"
  exit 0
fi

if [ "$ASSUME_YES" = "0" ] && [ -t 0 ]; then
  printf '确认发布到 %s ？该操作会提交审核 [y/N] ' "$TARGET"
  read -r answer
  case "$answer" in
    y|Y|yes|YES) ;;
    *) echo "已取消发布"; exit 0 ;;
  esac
fi

echo "发布（$TARGET）…"
PUBLISH_RESPONSE="$(curl -sS -X POST \
  -H "Authorization: Bearer $ACCESS_TOKEN" \
  -H "x-goog-api-version: 2" \
  -H "Content-Length: 0" \
  "https://www.googleapis.com/chromewebstore/v1.1/items/$CWS_EXTENSION_ID/publish?publishTarget=$TARGET")"
STATUS="$(printf '%s' "$PUBLISH_RESPONSE" | python3 -c 'import json,sys;print(",".join(json.load(sys.stdin).get("status",[])))' 2>/dev/null || true)"
if [ "$STATUS" != "OK" ]; then
  echo "发布失败: $PUBLISH_RESPONSE" >&2
  exit 1
fi
echo "发布请求已提交: $PUBLISH_RESPONSE"
