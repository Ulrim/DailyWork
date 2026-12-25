# 배포 매뉴얼

운영 환경은 **Supabase 프로젝트(DB·인증·사진 저장소)** 와 **Next.js 앱 서버(Vercel)** 두 부분으로 구성된다.
테스트용과 운영용은 반드시 **서로 다른 Supabase 프로젝트**를 쓴다.

| 환경 | Supabase 프로젝트 | APP_ENV | 테스트 데이터 |
| --- | --- | --- | --- |
| 로컬 개발 | 로컬 스택 (`docs/LOCAL_DEV.md`) | development | `npm run seed:dev` |
| 검수(스테이징) | 별도 프로젝트 | staging | `npm run seed:dev` 가능 |
| 운영 | 운영 프로젝트 | production | **넣지 않는다** (시드 스크립트가 실행을 거부한다) |

배포 이후의 일상 업무(계정 발급, 장애 대응, 정기 백업)는 [운영 가이드](OPERATIONS.md)를 본다.

## 1. Supabase 프로젝트 만들기

1. https://supabase.com 에서 조직을 만들고 새 프로젝트를 생성한다. 리전은 **Northeast Asia (Seoul)** 로 한다.
2. 데이터베이스 비밀번호를 안전한 곳(비밀번호 관리자)에 보관한다. 백업·복원에 필요하다.
3. 운영 프로젝트는 유료 플랜(Pro 이상)을 권장한다. 무료 플랜은 일정 기간 미사용 시 일시 중지되고, 자동 백업이 없으며,
   아래 3번의 일부 보안 설정(유출 비밀번호 차단, 세션 시간 제한)을 쓸 수 없다.

## 2. DB 마이그레이션 적용

`supabase/migrations/` 의 SQL 파일이 테이블, 권한 함수, RLS 정책, 사진 저장소 버킷을 모두 만든다.

```bash
npx supabase login
npx supabase link --project-ref <프로젝트 ref>   # 대시보드 주소의 프로젝트 ID
npx supabase db push                             # 아직 적용되지 않은 마이그레이션만 적용
```

CLI 를 쓸 수 없으면 대시보드 **SQL Editor** 에서 파일 이름 순서대로 **빠짐없이** 내용을 붙여 넣어 실행한다.

적용 확인(SQL Editor):

```sql
select count(*) from pg_policies where schemaname = 'public';          -- 0 보다 커야 한다
select id, public from storage.buckets where id = 'report-photos';     -- public = false
```

## 3. 인증 설정 (대시보드 > Authentication)

메뉴 이름은 Supabase 대시보드 개편에 따라 조금씩 다를 수 있다. 항목 이름으로 찾는다.

| 항목 | 설정 | 이유 |
| --- | --- | --- |
| Sign In / Providers > **Allow new users to sign up** | **끔** | 계정은 앱의 계정 관리 화면에서만 만든다. 켜 두면 누구나 가입 요청을 보낼 수 있다 |
| Sign In / Providers > Email | 사용. 그 외 로그인 수단(전화, 소셜, 익명)은 모두 끔 | 이메일·비밀번호 로그인만 쓴다 |
| URL Configuration > **Site URL** | 운영 주소 (예: `https://field.example.co.kr`) | |
| Email > **Minimum password length** | 8 이상 (앱도 8자 미만을 거부한다) | |
| Email > **Password requirements** | 영문·숫자 조합 이상 권장 | 관리자가 정하는 임시 비밀번호도 이 규칙을 따라야 한다 |
| Email > **Prevent use of leaked passwords** | 켬 (Pro 플랜 이상) | 유출된 적 있는 비밀번호를 거부한다 |
| Sessions > **JWT expiry** (또는 JWT Keys > Access token expiry) | 3600초 (1시간, 기본값) | 계정 사용 중지·권한 변경이 반영되기까지의 최대 시간과 관련된다. 늘리지 않는다 |
| Sessions > **Time-box user sessions** | 예: 30일 (Pro 플랜 이상) | 이 기간이 지나면 다시 로그인해야 한다 |
| Sessions > **Inactivity timeout** | 예: 7일 (Pro 플랜 이상) | 이 기간 동안 쓰지 않은 기기는 다시 로그인해야 한다 |
| **Rate Limits** | 기본값 유지 | 아래 참고 |
| Attack Protection > **CAPTCHA** | 끔 (선택 사항, 아래 참고) | |

- **Rate limits**: 로그인과 세션 갱신 요청은 모두 앱 서버(Vercel)를 거쳐 Supabase 로 가므로 Supabase 에서는 같은 IP 로 보인다.
  로그인·토큰 갱신 한도를 기본값보다 낮추면 여러 사용자가 동시에 쓸 때 정상 로그인까지 막힐 수 있다.
  무차별 로그인 시도는 6번의 **Vercel Firewall** 규칙으로 사용자 IP 기준으로 막는다.
- **CAPTCHA**: 켜면 로그인 요청에 CAPTCHA 토큰이 반드시 있어야 한다. 현재 앱의 로그인 화면은 토큰을 보내지 않으므로,
  **앱을 고치지 않고 켜면 아무도 로그인할 수 없다.** 필요해지면 로그인 화면에 Turnstile/hCaptcha 를 붙이는 개발을 먼저 한다.
- 세션 기간(Time-box, Inactivity)의 값은 회사 보안 기준에 맞춰 정한다. 현장 휴대폰에서 매일 로그인하지 않아도 되도록 너무 짧게 잡지 않는다.
- 앱은 메일을 보내지 않는다(비밀번호는 관리자가 초기화한다). 메일 템플릿·SMTP 설정은 필요 없다.

## 4. 환경변수

`.env.example` 에 목록과 설명이 있다. 값은 대시보드 **Project Settings > API (API Keys)** 에서 확인한다.

| 이름 | 값 | 비고 |
| --- | --- | --- |
| `NEXT_PUBLIC_SUPABASE_URL` | `https://<ref>.supabase.co` | 공개 가능 |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | `anon` 키 또는 새 형식 `sb_publishable_...` 키 | 공개 가능. 데이터는 RLS 로 보호된다 |
| `SUPABASE_SERVICE_ROLE_KEY` | `service_role` 키 또는 새 형식 `sb_secret_...` 키 | **비밀.** 서버 환경변수로만 등록한다 |
| `APP_ENV` | `production` | 운영에서는 반드시 production |

- 키는 두 형식 중 어느 쪽이든 된다. 새로 만드는 프로젝트는 새 형식(`sb_publishable_` / `sb_secret_`)을 권장한다. 한 쌍은 같은 형식으로 맞춘다.
- service_role / secret 키는 RLS 를 우회한다. 저장소에 커밋하거나 `NEXT_PUBLIC_` 접두사를 붙이지 않는다.
  유출이 의심되면 대시보드에서 즉시 재발급(폐기)하고 배포 환경변수를 교체한 뒤 다시 배포한다.
- `NEXT_PUBLIC_` 값과 보안 헤더(CSP 의 Supabase 주소)는 **빌드할 때** 정해진다. 값을 바꾸면 반드시 다시 배포한다.

## 5. 초기 관리자 계정 만들기

운영 DB 에는 테스트 계정이 없으므로 첫 관리자(회장 또는 대표이사)를 직접 만든다. 둘 중 한 가지 방법을 쓴다.

### 방법 A. 스크립트 (권장)

운영 키가 담긴 `.env.production.local` 파일을 **작업자 PC 에만** 두고 실행한다(커밋 금지, `.gitignore` 대상).

```bash
cp .env.example .env.production.local     # 운영 프로젝트의 값을 채운다
node --env-file=.env.production.local scripts/create-admin.mjs \
  --email ceo@example.co.kr --name "홍길동" --role ceo
# --role: chairman(회장) | ceo(대표이사)
# --password 를 생략하면 임시 비밀번호를 한 번만 출력한다
```

### 방법 B. Supabase 대시보드 + SQL

Node.js 를 쓸 수 없을 때.

1. 대시보드 **Authentication > Users > Add user > Create new user** 에서 이메일과 임시 비밀번호를 넣고
   **Auto Confirm User** 를 켠 채로 만든다. (프로필은 DB 트리거가 자동으로 만든다.)
2. **SQL Editor** 에서 이름과 전사 역할을 지정한다.

```sql
update public.profiles
set full_name = '홍길동',
    company = '주식회사 컬리버',
    global_role = 'ceo'            -- 'chairman'(회장) 또는 'ceo'(대표이사)
where email = 'ceo@example.co.kr';

-- 확인: 1행이 나와야 한다
select email, full_name, global_role, is_active from public.profiles where global_role is not null;
```

### 이후 순서

1. 만든 계정으로 로그인 → **내 계정**에서 비밀번호 변경
2. **사업장 관리**에서 사업장 등록
3. **계정 관리**에서 현장관리자·현장팀·협력업체 계정 생성 (현장관리자 지정은 회장/대표이사만 가능)
4. **공정 관리**에서 공정과 가중치(합계 100 권장), 계획 기간 등록
5. 회장·대표이사 계정은 **두 개 이상** 두는 것을 권장한다. 하나뿐인 관리자 계정을 쓸 수 없게 되면 아래 절차로 복구해야 한다.

### 관리자 계정을 쓸 수 없게 됐을 때 (유일한 회장/대표이사)

비밀번호 분실, 실수로 사용 중지, 담당자 퇴사 등으로 전사 관리자가 한 명도 남지 않으면 앱 안에서는 복구할 수 없다.
Supabase 대시보드 권한이 있는 사람이 다음 중 하나를 한다.

- **새 관리자 만들기**: 위의 방법 A 또는 B 로 다른 이메일의 관리자 계정을 만든다. 로그인해서 기존 계정을 계정 관리 화면에서 정리한다.
- **사용 중지된 관리자 되살리기** (SQL Editor):

```sql
update public.profiles set is_active = true where email = 'ceo@example.co.kr';
```

- **비밀번호 다시 정하기**: 작업자 PC 에서 서비스 키로 실행한다.

```bash
node --env-file=.env.production.local -e '
const { createClient } = require("@supabase/supabase-js");
const admin = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } });
(async () => {
  const email = "ceo@example.co.kr", password = "새-임시-비밀번호";
  const { data: profile } = await admin.from("profiles").select("id").eq("email", email).single();
  const { error } = await admin.auth.admin.updateUserById(profile.id, { password });
  console.log(error ? "실패: " + error.message : "비밀번호를 바꿨습니다. 로그인 후 내 계정에서 다시 변경하세요.");
})();'
```

복구에 쓴 임시 비밀번호는 로그인 직후 **내 계정**에서 바꾼다.

## 6. 앱 배포 (Vercel)

### 6-1. 요금제

Vercel **Hobby(무료) 플랜은 약관상 비상업적·개인 용도로만** 쓸 수 있다. 회사 업무에 쓰는 운영 배포는 **Pro 플랜**(팀)으로 올린다.
Hobby 는 기능 확인용 시험 배포까지만 쓴다.

### 6-2. 프로젝트 설정

1. GitHub 저장소를 Vercel 프로젝트로 가져온다. Framework 는 Next.js 로 자동 인식된다. 운영 배포 브랜치는 `main`.
2. **Environment Variables** 에 4번의 값을 **Production** 환경으로 등록한다.
   검수용은 **Preview** 환경에 스테이징 프로젝트의 값을 등록한다(운영 키를 Preview 에 넣지 않는다).
3. 함수 실행 리전은 저장소의 `vercel.json` 이 **Seoul(`icn1`)** 로 고정한다. DB(서울)와 같은 리전이어야 화면 응답이 빠르다.
   배포 후 Vercel 의 Deployment > Functions 에서 리전이 `icn1` 인지 확인한다.
4. 사용자 도메인을 연결하고 Supabase 의 Site URL(3번)과 맞춘다.
5. Preview 배포가 외부에 열리지 않도록 **Settings > Deployment Protection** (Vercel Authentication)을 켜 둔다.

### 6-3. 로그인 시도 제한 (Vercel Firewall)

**Firewall > Rules > New Rule** 에서 로그인 요청을 사용자 IP 기준으로 제한한다.

| 항목 | 값 |
| --- | --- |
| 조건 | Request Path **equals** `/login` **그리고** Method **equals** `POST` |
| 동작 | **Rate Limit** — 예: IP 당 60초에 10회, 초과 시 429 (Deny) |

- 로그인은 `/login` 으로 가는 POST 요청이므로 화면을 여는 것(GET)은 제한에 걸리지 않는다.
- 같은 공유기(현장 사무실)를 쓰는 여러 사람이 아침에 함께 로그인하는 경우를 고려해 너무 낮게 잡지 않는다.
- 제공되는 규칙 수와 한도는 요금제에 따라 다르다. Vercel 문서의 Firewall(WAF Rate Limiting) 항목을 확인한다.

### 6-4. 앱이 내보내는 보안 설정

`next.config.ts` 가 모든 응답에 다음 헤더를 붙인다. 별도 설정은 필요 없다.

- `Content-Security-Policy`: 스크립트·스타일은 자기 사이트, 이미지·통신은 자기 사이트와 설정된 Supabase 주소만 허용, 다른 사이트에 끼워 넣기 금지
- `Strict-Transport-Security`, `X-Content-Type-Options`, `X-Frame-Options: DENY`, `Referrer-Policy`
- `Permissions-Policy`: 카메라만 허용(현장 사진), 마이크·위치 금지
- `X-Robots-Tag: noindex` 와 `/robots.txt`: 검색엔진 수집 금지

사진 저장소를 다른 도메인으로 옮기거나 외부 스크립트(분석 도구, 오류 수집 도구)를 붙이면 `next.config.ts` 의 CSP 에 해당 주소를 추가해야 한다.

### 6-5. 자체 서버에 올릴 때 (Node.js 22 이상)

```bash
git clone <저장소> && cd DailyWork
npm ci
# 환경변수는 .env.production.local 또는 서비스 관리자(systemd, pm2)에 등록
npm run build
npm run start -- -p 3000
```

- 앞단에 HTTPS 리버스 프록시(Nginx, Caddy 등)를 둔다. 휴대폰 카메라 촬영과 홈 화면 설치(PWA)는 HTTPS 에서만 동작한다.
- 프로세스는 systemd 나 pm2 로 상시 실행한다. 서버 시간대와 무관하게 앱은 Asia/Seoul 기준으로 동작한다.
- 로그인 시도 제한은 리버스 프록시의 rate limit 기능으로 `/login` POST 에 건다.

## 7. 모니터링

| 대상 | 방법 |
| --- | --- |
| 앱 서버가 살아 있는지 | `GET /api/health` → `{"status":"ok"}` (로그인 불필요, DB 접속 없음) |
| DB 까지 닿는지 | `GET /api/health?deep=1` → 정상 200, Supabase 에 닿지 않으면 503 |
| 앱 오류 | Vercel 프로젝트 > **Logs** (화면에 표시된 "오류 번호"로 검색) |
| DB·인증·저장소 오류 | Supabase 대시보드 > **Logs**, **Reports** |

- 외부 가동 감시 서비스(UptimeRobot, Better Stack 등)에 `/api/health?deep=1` 을 5분 간격으로 등록하고 담당자에게 알림이 가게 한다.
  더 짧은 간격이 필요하면 `/api/health` (DB 접속 없음)를 쓴다.
- 오류 자동 수집(Sentry 등)이나 로그 장기 보관(Vercel Log Drains)은 포함되어 있지 않다. 필요하면 계정을 만든 뒤 추가 개발한다.
- Supabase 대시보드의 **Advisors (Security / Performance)** 를 배포 직후와 마이그레이션 반영 뒤에 확인한다.

## 8. 배포 후 점검

- [ ] 관리자 로그인, 잘못된 비밀번호 로그인 거부
- [ ] 가입 차단 확인: Supabase 의 "Allow new users to sign up" 이 꺼져 있는지
- [ ] 현장팀 계정으로 휴대폰에서 작업일보 작성 → 사진 촬영 업로드 → 제출 (사진이 보이지 않으면 CSP·환경변수의 Supabase 주소 확인)
- [ ] 현장관리자 계정으로 승인 → 통합 작업일보·대시보드 공정률 반영
- [ ] 협력업체 계정으로 타인의 작업일보·전체 업무가 보이지 않는지 확인
- [ ] 보고서 인쇄(PDF 저장) 확인
- [ ] 아이폰·안드로이드에서 "홈 화면에 추가" → CULIVER 아이콘으로 설치되는지 확인
- [ ] `/api/health?deep=1` 이 200 인지, 응답 헤더에 `content-security-policy` 가 있는지 (`curl -I https://<도메인>/login`)
- [ ] Vercel 함수 리전이 `icn1` 인지
- [ ] 백업 1회 실행 및 복원 연습 (`docs/BACKUP_RESTORE.md`)
- [ ] 개인정보 처리방침 확정·고지 (`docs/PRIVACY_POLICY_TEMPLATE.md`)

## 9. 업데이트 절차

1. 스키마 변경은 `supabase/migrations/` 에 **새 파일**로 추가한다(이미 운영에 적용된 파일은 수정하지 않는다).
2. 스테이징 프로젝트에 `supabase db push` → 검수.
3. 운영 반영 직전 DB 백업 → 운영 프로젝트에 `supabase db push` → 앱 배포(`main` 병합).
4. 문제가 생기면 앱은 Vercel 의 이전 배포로 되돌리고(Instant Rollback), DB 는 백업에서 복원한다.

자세한 순서는 [운영 가이드](OPERATIONS.md)의 "마이그레이션 반영 절차"를 본다.

## 10. (선택) 작업일보 미제출 자동 알림 — 매일 18:00

현장관리자는 앱에서 버튼으로 미제출자에게 알림을 보낼 수 있다. 이를 매일 정해진 시각에 자동으로 보내고 싶을 때만 설정한다.
**선택 사항이며, 설정하지 않아도 앱은 정상 동작한다.** 스테이징 프로젝트에서 먼저 확인한 뒤 운영에 적용한다.

1. 대시보드 **Database > Extensions** 에서 `pg_cron` 을 켠다.
2. **SQL Editor** 에서 아래를 실행한다.

```sql
-- 1) 자동 실행용 함수: 오늘(한국 시간) 작업일보를 제출하지 않은 현장관리자·현장팀에게 알림을 넣는다.
--    앱의 미제출자 알림(remind_unsubmitted)은 로그인한 관리자만 실행할 수 있으므로,
--    로그인 없이 도는 예약 작업용으로 같은 일을 하는 함수를 따로 둔다.
create or replace function public.cron_remind_unsubmitted() returns integer
language plpgsql security definer set search_path = public
as $$
declare
  v_date date := (now() at time zone 'Asia/Seoul')::date;
  v_link text := '/reports/new?date=' || to_char(v_date, 'YYYY-MM-DD');
  v_count integer;
begin
  -- 토·일요일에는 보내지 않는다. 주말에도 작업하는 현장이면 아래 세 줄을 지운다.
  if extract(isodow from v_date) in (6, 7) then
    return 0;
  end if;

  insert into notifications (user_id, project_id, type, title, body, link)
  select pm.user_id, pm.project_id, 'report_reminder', '작업일보 미제출 안내',
         p.name || ' · ' || to_char(v_date, 'YYYY-MM-DD') || ' 작업일보가 아직 제출되지 않았습니다.', v_link
  from project_members pm
  join projects p on p.id = pm.project_id and p.status = 'active'
  join profiles u on u.id = pm.user_id and u.is_active
  where pm.role in ('site_manager', 'site_worker')
    and not exists (
      select 1 from daily_reports r
      where r.project_id = pm.project_id and r.author_id = pm.user_id
        and r.work_date = v_date and r.status in ('submitted', 'approved')
    )
    -- 같은 날 이미 알림을 받은 사람(관리자가 버튼으로 보낸 경우 포함)은 건너뛴다
    and not exists (
      select 1 from notifications n
      where n.user_id = pm.user_id and n.project_id = pm.project_id
        and n.type = 'report_reminder' and n.link = v_link
    );
  get diagnostics v_count = row_count;
  return v_count;
end $$;

-- 앱 사용자가 직접 호출하지 못하게 막는다 (예약 작업은 postgres 권한으로 실행된다)
revoke all on function public.cron_remind_unsubmitted() from public, anon, authenticated;

-- 2) 예약: pg_cron 은 UTC 기준이다. 09:00 UTC = 18:00 KST
select cron.schedule('culiver-report-reminder', '0 9 * * *', $$select public.cron_remind_unsubmitted()$$);
```

확인과 해제:

```sql
select public.cron_remind_unsubmitted();                      -- 지금 한 번 실행해 보기 (보낸 알림 수가 나온다)
select jobname, schedule, active from cron.job;               -- 등록된 예약
select status, return_message, start_time from cron.job_run_details order by start_time desc limit 5;  -- 최근 실행 결과
select cron.unschedule('culiver-report-reminder');            -- 예약 해제
drop function if exists public.cron_remind_unsubmitted();     -- 함수까지 지우기
```

- 공휴일은 구분하지 않는다. 쉬는 날에도 알림이 가는 것이 문제라면 예약을 끄거나 관리자의 수동 알림만 쓴다.
- 이 함수는 마이그레이션에 포함되어 있지 않다. 프로젝트를 새로 만들거나 복제하면 다시 실행해야 한다.
- 알림은 앱 안의 알림함에만 쌓인다(문자·메일·푸시 발송은 없다).
