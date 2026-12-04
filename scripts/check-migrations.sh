#!/usr/bin/env bash
# Migration đã phát hành không được sửa hoặc xóa (CLAUDE.md): chỉ được thêm file mới.
# Dùng trên CI cho pull request: so với nhánh đích.
set -euo pipefail
BASE="${1:-origin/main}"
changed=$(git diff --name-status "$BASE"...HEAD -- packages/db/migrations | grep -v '^A' || true)
if [ -n "$changed" ]; then
  echo "::error::Không sửa/xóa migration đã có; hãy thêm file migration mới:"
  echo "$changed"
  exit 1
fi
# Tên file mới phải theo thứ tự số tăng dần, không trùng số.
for dir in packages/db/migrations/core packages/db/migrations/citus; do
  dups=$(ls "$dir" | sed -E 's/^([0-9]+)_.*/\1/' | sort | uniq -d)
  if [ -n "$dups" ]; then echo "::error::Trùng số migration trong $dir: $dups"; exit 1; fi
done
echo "Migration hợp lệ."
