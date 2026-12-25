#!/usr/bin/env bash
# 데이터베이스 복원. docs/BACKUP_RESTORE.md 참고.
#   SUPABASE_DB_URL="postgresql://..." scripts/restore-db.sh <백업 파일> [--with-accounts]
#
# 기본: 앱 데이터(public 스키마)를 백업 시점으로 되돌린다. 같은 프로젝트의 사고 복구용.
#       테이블 구조·권한 정책은 건드리지 않고 데이터만 교체하며, 전체가 한 트랜잭션이라 실패하면 아무것도 바뀌지 않는다.
# --with-accounts: 로그인 계정(auth.users, auth.identities)까지 함께 넣는다.
#       마이그레이션만 적용된 "비어 있는 새 프로젝트"로 이전·복제할 때 쓴다.
#
# 접속 주소는 postgres 계정의 Session pooler(5432 포트) 또는 Direct connection 을 쓴다.
# (트리거를 잠시 끄는 session_replication_role 설정이 Transaction pooler(6543)에서는 동작하지 않는다.
#  Direct connection 은 IPv6 전용이므로 IPv6 가 안 되는 서버에서는 Session pooler 를 쓴다.)
# 필요 도구: 서버(PostgreSQL 17)와 같거나 높은 주 버전의 pg_restore, psql.
set -euo pipefail
: "${SUPABASE_DB_URL:?SUPABASE_DB_URL 환경변수에 DB 접속 주소를 지정하세요}"
FILE="${1:?복원할 백업 파일을 지정하세요}"
MODE="${2:-}"
[ -f "$FILE" ] || { echo "파일이 없습니다: $FILE" >&2; exit 1; }
[ -z "$MODE" ] || [ "$MODE" = "--with-accounts" ] || { echo "알 수 없는 옵션: $MODE" >&2; exit 1; }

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
check_client_version pg_restore
# 백업 파일을 읽을 수 있는지(더 높은 버전의 pg_dump 로 만든 파일이 아닌지) 먼저 확인한다
pg_restore --list "$FILE" >/dev/null || { echo "백업 파일을 읽을 수 없습니다. 파일이 손상됐거나, 이 pg_restore 보다 높은 버전의 pg_dump 로 만든 파일입니다." >&2; exit 1; }

if [ "$MODE" = "--with-accounts" ]; then
  USERS="$(psql "$SUPABASE_DB_URL" -Atc "select count(*) from auth.users")"
  [ "$USERS" = "0" ] || { echo "대상 DB 에 이미 계정이 $USERS 개 있습니다. --with-accounts 는 비어 있는 새 프로젝트에만 사용합니다." >&2; exit 1; }
fi
read -r -p "대상 DB 의 앱 데이터를 '$FILE' 내용으로 교체합니다. 계속하려면 RESTORE 를 입력하세요: " answer
[ "$answer" = "RESTORE" ] || { echo "취소했습니다."; exit 1; }

TABLES="$(psql "$SUPABASE_DB_URL" -Atc "select string_agg(format('%I.%I', schemaname, tablename), ', ') from pg_tables where schemaname = 'public'")"
[ -n "$TABLES" ] || { echo "대상 DB 에 테이블이 없습니다. 먼저 마이그레이션을 적용하세요." >&2; exit 1; }

{
  echo "begin;"
  # 복원 중에는 트리거(이력 기록, 상태 보호, 알림)와 외래키 검사를 끈다
  echo "set local session_replication_role = replica;"
  echo "truncate table $TABLES;"
  if [ "$MODE" = "--with-accounts" ]; then
    pg_restore --data-only --schema=auth --table=users --table=identities --file=- "$FILE"
  fi
  pg_restore --data-only --schema=public --file=- "$FILE"
  echo "commit;"
} | psql "$SUPABASE_DB_URL" --quiet --set ON_ERROR_STOP=1 >/dev/null
echo "복원 완료"
