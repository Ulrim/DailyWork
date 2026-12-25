-- 행 수준 보안(RLS): 사업장별 권한을 데이터베이스에서 검증한다.
--
-- 정책 작성 규칙 (성능)
--   권한 판별 함수를 `is_project_manager(project_id)` 처럼 행마다 호출하면 행 수에 비례해 느려진다
--   (변경 이력 10만 건에서 10초 이상). 그래서 정책에서는 질의당 한 번만 평가되는 형태를 쓴다.
--     회장/대표이사 여부 : (select public.is_executive())
--     소속 사업장       : project_id in (select public.my_project_ids())                -- 모든 역할
--     관리 사업장       : project_id in (select public.my_project_ids(array['site_manager']))
--     내부 구성원 사업장 : project_id in (select public.my_project_ids(array['site_manager', 'site_worker']))
--     본인             : (select auth.uid())
--   my_project_ids() 는 비활성 사용자에게 빈 목록을 돌려주므로 비활성 계정은 모든 권한을 잃는다.
--   의미는 is_project_member / is_project_manager / is_internal_member 와 같다.

alter table public.profiles enable row level security;
alter table public.projects enable row level security;
alter table public.project_members enable row level security;
alter table public.processes enable row level security;
alter table public.process_progress_logs enable row level security;
alter table public.tasks enable row level security;
alter table public.schedule_events enable row level security;
alter table public.daily_reports enable row level security;
alter table public.report_items enable row level security;
alter table public.report_photos enable row level security;
alter table public.report_reviews enable row level security;
alter table public.change_requests enable row level security;
alter table public.consolidated_reports enable row level security;
alter table public.notifications enable row level security;
alter table public.audit_logs enable row level security;

-- 테이블 권한: 비로그인(anon)은 접근 불가, 로그인 사용자는 RLS 범위 안에서만 접근
-- (Supabase 가 기본 부여하는 TRUNCATE·REFERENCES·TRIGGER 권한까지 모두 거둔 뒤 필요한 것만 준다)
revoke all on all tables in schema public from anon, public, authenticated;
revoke all on all sequences in schema public from anon, public;
grant select, insert, update, delete on all tables in schema public to authenticated;
grant all on all tables in schema public to service_role;
grant usage on all sequences in schema public to authenticated, service_role;
-- 이력·알림·검토 기록은 함수와 트리거로만 기록한다
revoke insert, update, delete on public.audit_logs from authenticated;
revoke insert, update, delete on public.report_reviews from authenticated;
revoke insert, update, delete on public.change_requests from authenticated;
revoke insert, update, delete on public.process_progress_logs from authenticated;
revoke insert, update, delete on public.consolidated_reports from authenticated;
revoke insert, delete on public.profiles from authenticated;
-- 알림은 읽음 표시만 바꿀 수 있다 (제목·내용·링크는 고칠 수 없다)
revoke insert, update, delete on public.notifications from authenticated;
grant update (is_read) on public.notifications to authenticated;

-- profiles ------------------------------------------------------------------
-- 조회: 본인, 회장/대표이사, 같은 사업장 구성원(협력업체는 현장관리자만 — visible_profile_ids 참고)
-- 비활성 사용자도 본인 프로필은 읽을 수 있어야 로그인 화면에서 비활성 안내를 할 수 있다.
create policy profiles_select on public.profiles for select to authenticated
  using (id = (select auth.uid()) or (select public.is_executive()) or id in (select public.visible_profile_ids()));
create policy profiles_update on public.profiles for update to authenticated
  using ((id = (select auth.uid()) and (select public.is_active_user())) or (select public.is_executive()))
  with check ((id = (select auth.uid()) and (select public.is_active_user())) or (select public.is_executive()));

-- projects ------------------------------------------------------------------
create policy projects_select on public.projects for select to authenticated
  using ((select public.is_executive()) or id in (select public.my_project_ids()));
create policy projects_insert on public.projects for insert to authenticated
  with check ((select public.is_executive()));
create policy projects_update on public.projects for update to authenticated
  using ((select public.is_executive())) with check ((select public.is_executive()));
create policy projects_delete on public.projects for delete to authenticated
  using ((select public.is_executive()));

-- project_members -----------------------------------------------------------
-- 현장관리자는 현장팀·협력업체만 관리할 수 있고, 현장관리자 지정은 회장/대표이사만 한다.
-- 누구를 등록할 수 있는지는 project_members_guard 트리거가 추가로 제한한다.
create policy project_members_select on public.project_members for select to authenticated
  using ((user_id = (select auth.uid()) and (select public.is_active_user())) or ((select public.is_executive()) or project_id in (select public.my_project_ids(array['site_manager', 'site_worker']))));
create policy project_members_insert on public.project_members for insert to authenticated
  with check (
    (select public.is_executive())
    or (project_id in (select public.my_project_ids(array['site_manager'])) and role <> 'site_manager')
  );
create policy project_members_update on public.project_members for update to authenticated
  using (
    (select public.is_executive())
    or (project_id in (select public.my_project_ids(array['site_manager'])) and role <> 'site_manager')
  )
  with check (
    (select public.is_executive())
    or (project_id in (select public.my_project_ids(array['site_manager'])) and role <> 'site_manager')
  );
create policy project_members_delete on public.project_members for delete to authenticated
  using (
    (select public.is_executive())
    or (project_id in (select public.my_project_ids(array['site_manager'])) and role <> 'site_manager')
  );

-- processes -----------------------------------------------------------------
create policy processes_select on public.processes for select to authenticated
  using ((select public.is_executive()) or project_id in (select public.my_project_ids()));
create policy processes_insert on public.processes for insert to authenticated
  with check ((select public.is_executive()) or project_id in (select public.my_project_ids(array['site_manager'])));
create policy processes_update on public.processes for update to authenticated
  using ((select public.is_executive()) or project_id in (select public.my_project_ids(array['site_manager'])))
  with check ((select public.is_executive()) or project_id in (select public.my_project_ids(array['site_manager'])));
create policy processes_delete on public.processes for delete to authenticated
  using ((select public.is_executive()) or project_id in (select public.my_project_ids(array['site_manager'])));

create policy process_progress_logs_select on public.process_progress_logs for select to authenticated
  using ((select public.is_executive()) or project_id in (select public.my_project_ids(array['site_manager', 'site_worker'])));

-- tasks: 협력업체는 본인에게 배정된 업무만 본다 ---------------------------------
create policy tasks_select on public.tasks for select to authenticated
  using (
    ((select public.is_executive()) or project_id in (select public.my_project_ids(array['site_manager', 'site_worker'])))
    or (assignee_id = (select auth.uid()) and project_id in (select public.my_project_ids()))
  );
create policy tasks_insert on public.tasks for insert to authenticated
  with check ((select public.is_executive()) or project_id in (select public.my_project_ids(array['site_manager'])));
create policy tasks_update on public.tasks for update to authenticated
  using ((select public.is_executive()) or project_id in (select public.my_project_ids(array['site_manager'])))
  with check ((select public.is_executive()) or project_id in (select public.my_project_ids(array['site_manager'])));
create policy tasks_delete on public.tasks for delete to authenticated
  using ((select public.is_executive()) or project_id in (select public.my_project_ids(array['site_manager'])));

-- schedule_events -----------------------------------------------------------
-- 전체 일정(owner_id null)은 내부 구성원이 조회, 개인 일정은 본인과 관리자만 조회
create policy schedule_events_select on public.schedule_events for select to authenticated
  using (
    ((select public.is_executive()) or project_id in (select public.my_project_ids(array['site_manager'])))
    or (owner_id is null and project_id in (select public.my_project_ids(array['site_manager', 'site_worker'])))
    or (owner_id = (select auth.uid()) and project_id in (select public.my_project_ids()))
  );
create policy schedule_events_insert on public.schedule_events for insert to authenticated
  with check (
    ((select public.is_executive()) or project_id in (select public.my_project_ids(array['site_manager'])))
    or (owner_id = (select auth.uid()) and project_id in (select public.my_project_ids()))
  );
create policy schedule_events_update on public.schedule_events for update to authenticated
  using (
    ((select public.is_executive()) or project_id in (select public.my_project_ids(array['site_manager'])))
    or (owner_id = (select auth.uid()) and project_id in (select public.my_project_ids()))
  )
  with check (
    ((select public.is_executive()) or project_id in (select public.my_project_ids(array['site_manager'])))
    or (owner_id = (select auth.uid()) and project_id in (select public.my_project_ids()))
  );
create policy schedule_events_delete on public.schedule_events for delete to authenticated
  using (
    ((select public.is_executive()) or project_id in (select public.my_project_ids(array['site_manager'])))
    or (owner_id = (select auth.uid()) and project_id in (select public.my_project_ids()))
  );

-- daily_reports -------------------------------------------------------------
-- 조회: 본인, 관리자, 그리고 내부 구성원은 승인된 일보
-- 작성/수정: 본인이 작성중·보완 요청 상태일 때만. 상태 변경은 업무 함수로만 가능하다
-- (daily_reports_guard 트리거가 막고, 수정 정책의 with check 도 같은 조건을 건다).
create policy daily_reports_select on public.daily_reports for select to authenticated
  using (
    ((select public.is_executive()) or project_id in (select public.my_project_ids(array['site_manager'])))
    or (author_id = (select auth.uid()) and project_id in (select public.my_project_ids()))
    or (status = 'approved' and project_id in (select public.my_project_ids(array['site_manager', 'site_worker'])))
  );
create policy daily_reports_insert on public.daily_reports for insert to authenticated
  with check (author_id = (select auth.uid()) and ((select public.is_executive()) or project_id in (select public.my_project_ids())));
create policy daily_reports_update on public.daily_reports for update to authenticated
  using (
    author_id = (select auth.uid()) and ((select public.is_executive()) or project_id in (select public.my_project_ids()))
    and status in ('draft', 'revision_requested')
  )
  with check (
    author_id = (select auth.uid()) and ((select public.is_executive()) or project_id in (select public.my_project_ids()))
    and status in ('draft', 'revision_requested')
  );
create policy daily_reports_delete on public.daily_reports for delete to authenticated
  using (author_id = (select auth.uid()) and ((select public.is_executive()) or project_id in (select public.my_project_ids())) and status = 'draft');

-- report_items / report_photos: 조회는 작업일보 조회 권한을 따른다 ----------------
-- 수정은 작성자가 수정 가능한 상태의 작업일보일 때만 (can_edit_report)
create policy report_items_select on public.report_items for select to authenticated
  using (exists (select 1 from public.daily_reports r where r.id = report_id));
create policy report_items_insert on public.report_items for insert to authenticated
  with check (public.can_edit_report(report_id));
create policy report_items_update on public.report_items for update to authenticated
  using (public.can_edit_report(report_id)) with check (public.can_edit_report(report_id));
create policy report_items_delete on public.report_items for delete to authenticated
  using (public.can_edit_report(report_id));

create policy report_photos_select on public.report_photos for select to authenticated
  using (exists (select 1 from public.daily_reports r where r.id = report_id));
create policy report_photos_insert on public.report_photos for insert to authenticated
  with check (public.can_edit_report(report_id));
create policy report_photos_update on public.report_photos for update to authenticated
  using (public.can_edit_report(report_id)) with check (public.can_edit_report(report_id));
create policy report_photos_delete on public.report_photos for delete to authenticated
  using (public.can_edit_report(report_id));

create policy report_reviews_select on public.report_reviews for select to authenticated
  using (exists (select 1 from public.daily_reports r where r.id = report_id));

create policy change_requests_select on public.change_requests for select to authenticated
  using (
    ((select public.is_executive()) or project_id in (select public.my_project_ids(array['site_manager'])))
    or (requester_id = (select auth.uid()) and project_id in (select public.my_project_ids()))
  );

-- consolidated_reports ------------------------------------------------------
create policy consolidated_reports_select on public.consolidated_reports for select to authenticated
  using ((select public.is_executive()) or project_id in (select public.my_project_ids(array['site_manager', 'site_worker'])));

-- notifications -------------------------------------------------------------
create policy notifications_select on public.notifications for select to authenticated
  using (user_id = (select auth.uid()) and (select public.is_active_user()));
create policy notifications_update on public.notifications for update to authenticated
  using (user_id = (select auth.uid()) and (select public.is_active_user()))
  with check (user_id = (select auth.uid()) and (select public.is_active_user()));

-- audit_logs ----------------------------------------------------------------
-- 회장/대표이사는 전체, 현장관리자는 관리 사업장의 이력만 (project_id 가 없는 이력은 회장/대표이사만)
create policy audit_logs_select on public.audit_logs for select to authenticated
  using (((select public.is_executive()) or project_id in (select public.my_project_ids(array['site_manager']))));
