# 데이터 백업 및 복원

백업 대상은 두 가지다.

| 대상 | 내용 | 방법 |
| --- | --- | --- |
| 데이터베이스 | 작업일보, 업무, 공정, 이력, 계정 등 | Supabase 자동 백업 + `scripts/backup-db.sh` |
| 사진 파일 | 저장소 버킷 `report-photos` | `scripts/backup-photos.mjs` |

DB 백업에는 사진의 **목록(경로)** 만 들어 있고 사진 파일 자체는 들어 있지 않다. 두 가지를 함께 백업해야 한다.

## 1. Supabase 자동 백업

- 유료 플랜(Pro 이상)은 매일 자동 백업되고 대시보드 **Database > Backups** 에서 복원할 수 있다.
- 분 단위 복구가 필요하면 PITR(Point-in-Time Recovery) 부가 기능을 켠다.
- 자동 백업은 같은 플랫폼 안에 보관되므로, 아래의 **별도 보관용 백업**을 주기적으로 함께 받는다.

## 2. 별도 보관용 백업 (권장: 매일 1회)

### 2-1. 준비물

- **PostgreSQL 클라이언트 17 이상** (`pg_dump`, `pg_restore`, `psql`). Supabase 의 DB 는 PostgreSQL 17 이고,
  `pg_dump` 는 **자기보다 높은 버전의 서버를 백업하지 못한다.** Ubuntu 24.04 의 기본 패키지(`postgresql-client`)는 16 이라 쓸 수 없다.
  스크립트는 시작할 때 버전을 확인하고, 낮으면 안내와 함께 중단한다.

  ```bash
  # Ubuntu / Debian: PostgreSQL 공식(PGDG) 저장소에서 17 설치
  sudo apt install -y postgresql-common
  sudo /usr/share/postgresql-common/pgdg/apt.postgresql.org.sh
  sudo apt install -y postgresql-client-17
  pg_dump --version          # 17 이상인지 확인. 16 이 나오면: export PATH=/usr/lib/postgresql/17/bin:$PATH

  # macOS
  brew install libpq && brew link --force libpq
  ```

- **Node.js 22 이상** (사진 백업용), 저장소 체크아웃과 `npm ci`.
- **DB 접속 주소**: 대시보드 상단 **Connect** (또는 Project Settings > Database > Connection string)에서 확인한다.

  | 종류 | 주소 형태 | 사용 |
  | --- | --- | --- |
  | **Session pooler** | `postgresql://postgres.<ref>:<DB비밀번호>@aws-0-<리전>.pooler.supabase.com:5432/postgres` | **권장.** IPv4 에서 동작한다 |
  | Direct connection | `postgresql://postgres:<DB비밀번호>@db.<ref>.supabase.co:5432/postgres` | IPv6 전용. IPv6 가 되는 서버에서만 |
  | Transaction pooler | `...pooler.supabase.com:6543/...` | **사용 불가** (pg_dump·복원이 동작하지 않는다) |

  비밀번호에 특수문자가 있으면 URL 인코딩한다(예: `@` → `%40`).

### 2-2. 실행

백업 파일은 **저장소 폴더 밖**의 접근이 제한된 위치에 둔다(예: `/backup/culiver`).
저장소 안의 `backups/` 폴더와 `*.dump` 파일은 실수로 커밋되지 않도록 `.gitignore` 에 들어 있지만, 처음부터 밖에 두는 것이 안전하다.

```bash
# 1) 데이터베이스
export SUPABASE_DB_URL="postgresql://postgres.<ref>:<DB비밀번호>@aws-0-<리전>.pooler.supabase.com:5432/postgres"
scripts/backup-db.sh /backup/culiver            # → /backup/culiver/culiver-db-YYYYMMDD-HHMMSS.dump

# 2) 사진 파일 (이미 받은 파일은 건너뛰는 증분 방식)
node --env-file=.env.production.local scripts/backup-photos.mjs /backup/culiver/photos
```

- 백업 파일에는 개인정보와 계정 정보(암호화된 비밀번호)가 들어 있다. 접근이 제한된 저장 공간(사내 NAS, 암호화된 클라우드 저장소)에 보관한다.
  DB 백업 파일은 만든 사람만 읽을 수 있는 권한(600)으로 만들어진다.
- 보존 기준 예: 일간 14일, 주간 8주, 월간 12개월. (보존 기간은 개인정보 처리방침의 보유 기간과 맞춘다.)

### 2-3. 자동 실행 (cron 예시, 매일 02:30)

DB 백업이 실패해도 사진 백업은 따로 돌도록 두 줄로 나누고, 실패하면 알 수 있게 한다.

```cron
MAILTO=ops@example.co.kr
PATH=/usr/lib/postgresql/17/bin:/usr/local/bin:/usr/bin:/bin
30 2 * * * cd /opt/culiver && SUPABASE_DB_URL='postgresql://...' scripts/backup-db.sh /backup/culiver >> /var/log/culiver-backup.log 2>&1 || echo "CULIVER DB 백업 실패: /var/log/culiver-backup.log 확인"
50 2 * * * cd /opt/culiver && node --env-file=.env.production.local scripts/backup-photos.mjs /backup/culiver/photos >> /var/log/culiver-backup.log 2>&1 || echo "CULIVER 사진 백업 실패: /var/log/culiver-backup.log 확인"
```

- cron 은 출력이 있을 때 `MAILTO` 로 메일을 보낸다(서버에 메일 발송 설정이 있어야 한다). 메일을 쓸 수 없으면 `echo` 대신
  사내 메신저 웹훅이나 Healthchecks 같은 감시 서비스 호출(`curl`)로 바꾼다.
- 설정한 뒤 **다음 날 백업 파일이 실제로 생겼는지** 확인하고, 이후에도 주 1회 파일 날짜와 크기를 본다.

## 3. 복원

복원 스크립트는 **데이터만** 교체한다. 테이블 구조와 권한 정책은 마이그레이션으로 관리하므로 건드리지 않는다.
전체가 한 트랜잭션으로 실행되어, 중간에 실패하면 아무것도 바뀌지 않는다.

### 3-1. 같은 프로젝트에서 데이터 사고 복구 (잘못된 대량 수정·삭제)

가장 안전한 방법은 대시보드의 자동 백업/PITR 복원이다. 별도 백업 파일로 되돌릴 때는:

```bash
export SUPABASE_DB_URL="postgresql://..."
scripts/restore-db.sh /backup/culiver/culiver-db-20261124-023000.dump
```

- 앱 데이터(`public` 스키마의 모든 테이블)를 비우고 백업 시점의 내용으로 채운다. 확인 문구 `RESTORE` 를 입력해야 실행된다.
- 로그인 계정(auth)은 그대로 둔다. 백업 시점 이후에 만든 계정은 프로필이 없어 로그인이 거부되므로, 계정 관리에서 다시 만든다.
- 백업 시점 이후에 올린 사진 파일은 저장소에 남지만 작업일보와의 연결은 사라진다.

### 3-2. 새 프로젝트로 이전·복제 (재해 복구, 스테이징 복제)

```bash
# 1) 새 Supabase 프로젝트에 마이그레이션 적용
npx supabase link --project-ref <새 프로젝트 ref> && npx supabase db push

# 2) 계정과 데이터 넣기 (계정이 하나도 없는 새 프로젝트여야 한다)
export SUPABASE_DB_URL="postgresql://...새 프로젝트..."
scripts/restore-db.sh /backup/culiver/culiver-db-20261124-023000.dump --with-accounts

# 3) 사진 파일 올리기 (.env 는 새 프로젝트의 값)
node --env-file=.env.restore.local scripts/restore-photos.mjs /backup/culiver/photos
```

`--with-accounts` 는 로그인 계정(`auth.users`, `auth.identities`)을 비밀번호 포함 그대로 옮기므로 사용자는 기존 비밀번호로 로그인한다.

복원은 트리거와 외래키 검사를 잠시 끄기 위해 `session_replication_role` 을 바꾼다. Supabase 의 `postgres` 계정으로
**Session pooler(5432) 또는 Direct connection** 에 접속해야 한다(Transaction pooler 6543 은 안 된다).
복원 스크립트도 백업과 같이 `pg_restore` 버전(17 이상)을 먼저 확인한다.

### 3-3. 복원 후 확인

```sql
select count(*) from daily_reports;
select status, count(*) from daily_reports group by status;
select count(*) from report_photos;
select max(created_at) from audit_logs;   -- 백업 시점과 일치하는지
```

앱에서 로그인, 최근 작업일보와 사진 표시, 대시보드 공정률을 확인한다.

## 4. 복원 연습

백업은 복원해 봐야 믿을 수 있다. 분기 1회 스테이징 프로젝트에 3-2 절차로 복원해 보고 소요 시간과 결과를 기록한다.

## 5. 개별 데이터 되돌리기

단건 실수는 전체 복원 대신 **변경 이력** 화면에서 수정 전 값을 확인해 다시 입력한다.
`audit_logs` 테이블에는 모든 등록·수정·삭제의 전후 값이 남는다.

```sql
select created_at, action, changed_fields, old_data, new_data
from audit_logs
where table_name = 'daily_reports' and record_id = '<작업일보 id>'
order by created_at;
```
