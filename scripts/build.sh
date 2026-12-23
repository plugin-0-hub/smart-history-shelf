#!/usr/bin/env bash
# 打包 Smart History Shelf（SHS）为可直接上传 Chrome 应用商店的 zip。
set -euo pipefail

usage() {
  cat <<'EOF'
用法: scripts/build.sh [--check] [--bump [patch|minor|major]] [--out <zip路径>]

  --check  打包前用 node --check 校验全部 JS 语法（需要 node）
  --bump   打包前递增 manifest.json 的 version，默认 patch，也可写 minor / major
  --out    指定输出路径，默认 dist/history-shelf-<version>.zip
EOF
}

CHECK=0
BUMP=0
BUMP_LEVEL="patch"
OUT=""
while [ $# -gt 0 ]; do
  case "$1" in
    --check) CHECK=1; shift ;;
    --bump)
      BUMP=1; shift
      case "${1:-}" in
        patch|minor|major) BUMP_LEVEL="$1"; shift ;;
      esac
      ;;
    --out) OUT="${2:-}"; [ -n "$OUT" ] || { echo "--out 需要路径" >&2; exit 1; }; shift 2 ;;
    -h|--help) usage; exit 0 ;;
    *) echo "未知参数: $1" >&2; usage >&2; exit 1 ;;
  esac
done

# 项目根目录为 scripts/ 的上一级，扩展源码位于根目录下的 src/，产物输出到根目录 dist/
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
SRC_DIR="$PROJECT_ROOT/src"
[ -f "$SRC_DIR/manifest.json" ] || { echo "未找到 $SRC_DIR/manifest.json" >&2; exit 1; }

if [ "$BUMP" = "1" ]; then
  python3 - "$SRC_DIR/manifest.json" "$BUMP_LEVEL" <<'PY'
import re, sys

path, level = sys.argv[1], sys.argv[2]
text = open(path, encoding="utf-8").read()
match = re.search(r'("version"\s*:\s*")([^"]+)(")', text)
if not match:
    sys.exit("manifest.json 中没有 version 字段")
old = match.group(2)
if not re.fullmatch(r"\d+(\.\d+){0,3}", old):
    sys.exit(f"version 格式不符合 Chrome 要求: {old}")
parts = [int(part) for part in old.split(".")]
if level == "major":
    parts = [parts[0] + 1] + [0] * (len(parts) - 1)
elif level == "minor":
    if len(parts) == 1:
        parts = [parts[0], 1]
    else:
        parts[1] += 1
        parts[2:] = [0] * (len(parts) - 2)
else:
    parts[-1] += 1
if any(part > 65535 for part in parts):
    sys.exit("版本号分段超过 65535，无法继续递增")
new = ".".join(str(part) for part in parts)
# 只替换 version 的值，保留 manifest.json 原有排版
open(path, "w", encoding="utf-8").write(text[:match.start(2)] + new + text[match.end(2):])
print(f"版本 {old} → {new}")
PY
fi

VERSION="$(python3 -c 'import json,sys;print(json.load(open(sys.argv[1],encoding="utf-8"))["version"])' "$SRC_DIR/manifest.json")"
[ -n "$OUT" ] || OUT="$PROJECT_ROOT/dist/history-shelf-$VERSION.zip"
mkdir -p "$(dirname "$OUT")"

if [ "$CHECK" = "1" ]; then
  if ! command -v node >/dev/null 2>&1; then
    echo "跳过 JS 校验：未安装 node" >&2
  else
    TMP_DIR="$(mktemp -d)"
    trap 'rm -rf "$TMP_DIR"' EXIT
    while IFS= read -r file; do
      # 扩展脚本是 ES Module 且含顶层 await，复制成 .mjs 再校验
      copy="$TMP_DIR/$(basename "$file").mjs"
      cp "$file" "$copy"
      if ! node --check "$copy" >/dev/null 2>&1; then
        echo "JS 语法错误: ${file#"$SRC_DIR"/}" >&2
        exit 1
      fi
    done < <(find "$SRC_DIR" -name '*.js' -not -path '*/node_modules/*' -not -path "$SRC_DIR/dist/*")
    echo "JS 语法校验通过"
  fi
fi

python3 - "$SRC_DIR" "$OUT" <<'PY'
import json, os, sys, zipfile

root, out = sys.argv[1], sys.argv[2]
# 只有这些内容会进入商店包，其余（README、scripts、dist 等）一律排除
INCLUDE = [
    "manifest.json", "popup.html", "popup.css", "popup.js",
    "dashboard.html", "dashboard.css", "dashboard.js",
    "js", "icons", "_locales",
]
SKIP_DIRS = {"node_modules", "__pycache__", ".git"}

entries = []
for name in INCLUDE:
    path = os.path.join(root, name)
    if not os.path.exists(path):
        sys.exit(f"缺少必要文件或目录: {name}")
    if os.path.isfile(path):
        entries.append((path, name))
        continue
    for dirpath, dirnames, filenames in os.walk(path):
        dirnames[:] = sorted(d for d in dirnames if d not in SKIP_DIRS)
        for filename in sorted(filenames):
            if filename.startswith(".") or filename.endswith((".md", ".zip")):
                continue
            full = os.path.join(dirpath, filename)
            entries.append((full, os.path.relpath(full, root).replace(os.sep, "/")))

names = {rel for _, rel in entries}
if "manifest.json" not in names:
    sys.exit("打包结果缺少根目录的 manifest.json")

manifest = json.load(open(os.path.join(root, "manifest.json"), encoding="utf-8"))
required = [manifest.get("action", {}).get("default_popup"), *manifest.get("icons", {}).values()]
missing = [item for item in required if item and item not in names]
if missing:
    sys.exit("manifest 引用的文件缺失: " + ", ".join(missing))

with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as archive:
    for full, rel in entries:
        archive.write(full, rel)

print(f"版本: {manifest.get('version')}")
print(f"文件数: {len(names)}")
print(f"包大小: {os.path.getsize(out) / 1024:.1f} KB")
PY

echo "已生成: ${OUT#"$PROJECT_ROOT"/}"
