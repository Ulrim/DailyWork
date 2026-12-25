#!/usr/bin/env bash
# 데이터베이스 백업 (앱 데이터 + 계정). 사용법은 docs/BACKUP_RESTORE.md 참고.
#   SUPABASE_DB_URL="postgresql://postgres.[프로젝트 ref]:[비밀번호]@aws-0-[리전].pooler.supabase.com:5432/postgres" scripts/backup-db.sh [저장 폴더]
#
# 접속 주소는 Session pooler(5432 포트) 또는 Direct connection 을 쓴다.
#   - Transaction pooler(6543 포트)는 pg_dump 가 동작하지 않으므로 쓰지 않는다.
#   - Direct connection(db.[ref].supabase.co)은 IPv6 전용이다. IPv6 가 안 되는 서버에서는 Session pooler 를 쓴다.
# 필요 도구: 서버(PostgreSQL 17)와 같거나 높은 주 버전의 pg_dump, psql.
set -euo pipefail
: "${SUPABASE_DB_URL:?SUPABASE_DB_URL 환경변수에 DB 접속 주소를 지정하세요}"
# pg_dump/pg_restore 는 서버보다 낮은 주 버전이면 동작하지 않는다 (Supabase 는 PostgreSQL 17).
check_client_version() {
  local tool="$1" server_num server_major client_major
  command -v "$tool" >/dev/null 2>&1 || { echo "$tool 명령을 찾을 수 없습니다. PostgreSQL 클라이언트를 설치하세요 (docs/BACKUP_RESTORE.md 2-1)." >&2; exit 1; }
  command -v psql >/dev/null 2>&1 || { echo "psql 명령을 찾을 수 없습니다. PostgreSQL 클라이언트를 설치하세요 (docs/BACKUP_RESTORE.md 2-1)." >&2; exit 1; }
  server_num="$(psql "$SUPABASE_DB_URL" -Atc 'show server_version_num')" || {
    echo "DB 에 접속하지 못했습니다. SUPABASE_DB_URL(비밀번호, 호스트)을 확인하세요." >&2
    echo "IPv6 를 쓸 수 없는 서버에서는 Direct connection 대신 Session pooler(5432 포트) 주소를 사용합니다." >&2
    exit 1
  }
  server_major=$((server_num / 10000))
  client_major="$("$tool" --version | grep -oE '[0-9]+' | head -n1)"
  if [ "$client_major" -lt "$server_major" ]; then
    echo "$tool 버전($client_major)이 DB 서버 버전($server_major)보다 낮아 실행할 수 없습니다." >&2
    echo "PostgreSQL $server_major 이상의 클라이언트를 설치하세요. 예) Ubuntu: PGDG 저장소 추가 후 'sudo apt install postgresql-client-$server_major'" >&2
    echo "여러 버전이 설치되어 있으면 PATH 앞에 /usr/lib/postgresql/$server_major/bin 을 두고 다시 실행합니다. (docs/BACKUP_RESTORE.md 2-1)" >&2
    exit 1
  fi
}
check_client_version pg_dump

OUT_DIR="${1:-backups}"
STAMP="$(TZ=Asia/Seoul date +%Y%m%d-%H%M%S)"
mkdir -p "$OUT_DIR"
# 백업 파일에는 계정 정보와 개인정보가 들어 있으므로 본인만 읽을 수 있게 만든다
umask 077
FILE="$OUT_DIR/culiver-db-$STAMP.dump"
# public: 앱 데이터 / auth: 로그인 계정 / storage: 사진 목록(메타데이터). 사진 파일 자체는 backup-photos.mjs 로 받는다.
pg_dump "$SUPABASE_DB_URL" --format=custom --no-owner --no-privileges \
  --schema=public --schema=auth --schema=storage --file="$FILE" || {
  rm -f "$FILE"
  echo "백업 실패: pg_dump 가 오류로 끝났습니다. 위 메시지를 확인하세요." >&2
  exit 1
}
[ -s "$FILE" ] || { echo "백업 실패: 결과 파일이 비어 있습니다." >&2; exit 1; }
echo "백업 완료: $FILE ($(du -h "$FILE" | cut -f1))"
