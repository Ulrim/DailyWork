-- 권한 판별 함수, 트리거, 업무 규칙 함수(RPC)
--
-- 보안 원칙
--   * 새 함수는 기본적으로 누구도 실행할 수 없다(파일 끝의 기본 권한 설정). 함수를 추가하면
--     반드시 `grant execute ... to authenticated` (필요한 경우에만) 와 `to service_role` 을 명시한다.
--   * "업무 함수만 바꿀 수 있는 값"은 current_user 로 판별한다. PostgREST 요청은 authenticated/anon
--     역할로 실행되고, SECURITY DEFINER 함수 안에서는 함수 소유자(postgres)로 바뀐다.
--     호출자가 바꿀 수 있는 설정값(GUC)은 신뢰하지 않는다.

-- ---------------------------------------------------------------------------
-- 공통
-- ---------------------------------------------------------------------------
create or replace function public.kst_today() returns date
language sql stable
as $$ select (now() at time zone 'Asia/Seoul')::date $$;

create or replace function public.set_updated_at() returns trigger
language plpgsql
as $$
begin
  new.updated_at := now();
  return new;
end $$;

-- ---------------------------------------------------------------------------
-- 권한 판별 (RLS 정책에서 사용). 비활성 사용자는 모든 권한을 잃는다.
-- ---------------------------------------------------------------------------
create or replace function public.is_executive() returns boolean
language sql stable security definer set search_path = public
as $$
  select exists (
    select 1 from profiles
    where id = auth.uid() and is_active and global_role is not null
  )
$$;

-- 반환값: executive | site_manager | site_worker | partner | null(권한 없음)
create or replace function public.project_role(p_project uuid) returns text
language sql stable security definer set search_path = public
as $$
  select case
    when public.is_executive() then 'executive'
    else (
      select pm.role
      from project_members pm
      join profiles p on p.id = pm.user_id
      where pm.project_id = p_project and pm.user_id = auth.uid() and p.is_active
    )
  end
$$;

create or replace function public.is_project_member(p_project uuid) returns boolean
language sql stable security definer set search_path = public
as $$ select public.project_role(p_project) is not null $$;

create or replace function public.is_project_manager(p_project uuid) returns boolean
language sql stable security definer set search_path = public
as $$ select coalesce(public.project_role(p_project) in ('executive', 'site_manager'), false) $$;

-- 협력업체를 제외한 내부 구성원
create or replace function public.is_internal_member(p_project uuid) returns boolean
language sql stable security definer set search_path = public
as $$
  select coalesce(public.project_role(p_project) in ('executive', 'site_manager', 'site_worker'), false)
$$;

-- 활성 상태의 로그인 사용자인지
create or replace function public.is_active_user() returns boolean
language sql stable security definer set search_path = public
as $$ select exists (select 1 from profiles where id = auth.uid() and is_active) $$;

-- 로그인 사용자가 (지정한 역할로) 소속된 사업장 목록. 비활성 사용자는 빈 목록.
-- RLS 정책에서 `project_id in (select public.my_project_ids(...))` 형태로 써서
-- 행마다 함수를 호출하지 않고 질의당 한 번만 평가되게 한다.
create or replace function public.my_project_ids(p_roles text[] default null) returns setof uuid
language sql stable security definer set search_path = public
as $$
  select pm.project_id
  from project_members pm
  join profiles p on p.id = pm.user_id
  where pm.user_id = auth.uid() and p.is_active
    and (p_roles is null or pm.role = any (p_roles))
$$;

-- 같은 사업장 소속이어서 프로필을 볼 수 있는 사용자 목록.
--   내부 구성원(현장관리자·현장팀): 같은 사업장의 모든 구성원
--   협력업체: 같은 사업장의 현장관리자만 (다른 협력업체·현장팀의 연락처는 볼 수 없다)
create or replace function public.visible_profile_ids() returns setof uuid
language sql stable security definer set search_path = public
as $$
  select theirs.user_id
  from project_members mine
  join profiles me on me.id = mine.user_id
  join project_members theirs on theirs.project_id = mine.project_id
  where mine.user_id = auth.uid() and me.is_active
    and (mine.role in ('site_manager', 'site_worker') or theirs.role = 'site_manager')
$$;

create or replace function public.shares_project_with(p_user uuid) returns boolean
language sql stable security definer set search_path = public
as $$ select coalesce(p_user in (select public.visible_profile_ids()), false) $$;

-- 작성자가 수정 가능한 상태의 작업일보인지 확인
create or replace function public.can_edit_report(p_report uuid) returns boolean
language sql stable security definer set search_path = public
as $$
  select exists (
    select 1 from daily_reports r
    where r.id = p_report and r.author_id = auth.uid()
      and r.status in ('draft', 'revision_requested')
      and public.is_project_member(r.project_id)
  )
$$;

-- 계정 관리 권한: 호출자가 대상 계정의 정보 수정·비활성화·비밀번호 초기화를 할 수 있는지.
--   회장/대표이사: 모든 계정
--   현장관리자: 본인이 관리하는 사업장의 현장팀·협력업체 가운데, 전사 역할이 없고
--               다른 사업장에는 소속되지 않은 계정만 (여러 사업장에 걸친 계정은 회장/대표이사만 관리)
create or replace function public.can_manage_account(p_target uuid) returns boolean
language sql stable security definer set search_path = public
as $$
  select coalesce(
    exists (select 1 from profiles t where t.id = p_target)
    and (
      public.is_executive()
      or (
        not exists (select 1 from profiles t where t.id = p_target and t.global_role is not null)
        and exists (
          select 1
          from project_members mine
          join profiles me on me.id = mine.user_id and me.is_active
          join project_members theirs on theirs.project_id = mine.project_id
          where mine.user_id = auth.uid() and mine.role = 'site_manager'
            and theirs.user_id = p_target and theirs.role in ('site_worker', 'partner')
            and not exists (
              select 1 from project_members other
              where other.user_id = p_target and other.project_id <> mine.project_id
            )
        )
      )
    ), false)
$$;

-- ---------------------------------------------------------------------------
-- 프로필
-- ---------------------------------------------------------------------------
create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = public
as $$
begin
  insert into profiles (id, email, full_name, phone, company, position, created_by)
  values (
    new.id,
    coalesce(new.email, ''),
    coalesce(nullif(btrim(new.raw_user_meta_data ->> 'full_name'), ''), split_part(coalesce(new.email, '사용자'), '@', 1)),
    nullif(btrim(new.raw_user_meta_data ->> 'phone'), ''),
    nullif(btrim(new.raw_user_meta_data ->> 'company'), ''),
    nullif(btrim(new.raw_user_meta_data ->> 'position'), ''),
    -- app_metadata 는 서버(서비스 키)만 쓸 수 있다. 발급자가 실제 사용자일 때만 기록한다.
    (select p.id from profiles p where p.id::text = new.raw_app_meta_data ->> 'created_by')
  )
  on conflict (id) do nothing;
  return new;
end $$;

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- 로그인 사용자가 직접(PostgREST) 프로필을 고칠 때의 보호 규칙.
--   * 전사 역할·활성 여부·이메일: 회장/대표이사만
--   * must_change_password: 누구도 직접 바꿀 수 없다 (record_account_event / password_changed 로만)
-- SECURITY INVOKER 여야 current_user 로 "직접 수정"과 "업무 함수·서비스 키"를 구분할 수 있다.
create or replace function public.profiles_guard() returns trigger
language plpgsql set search_path = public
as $$
begin
  if current_user in ('authenticated', 'anon') then
    if new.id <> old.id then
      raise exception '계정 식별자는 변경할 수 없습니다.' using errcode = '42501';
    end if;
    if new.created_by is distinct from old.created_by then
      raise exception '계정 발급자는 변경할 수 없습니다.' using errcode = '42501';
    end if;
    if new.must_change_password is distinct from old.must_change_password then
      raise exception '비밀번호 변경 필요 여부는 직접 바꿀 수 없습니다.' using errcode = '42501';
    end if;
    if not public.is_executive() and (
      new.global_role is distinct from old.global_role
      or new.is_active is distinct from old.is_active
      or new.email is distinct from old.email
    ) then
      raise exception '권한이 없습니다: 역할, 활성 여부, 이메일은 관리자만 변경할 수 있습니다.'
        using errcode = '42501';
    end if;
  end if;
  return new;
end $$;

create trigger profiles_guard before update on public.profiles
  for each row execute function public.profiles_guard();
create trigger profiles_updated_at before update on public.profiles
  for each row execute function public.set_updated_at();
create trigger projects_updated_at before update on public.projects
  for each row execute function public.set_updated_at();
create trigger processes_updated_at before update on public.processes
  for each row execute function public.set_updated_at();
create trigger tasks_updated_at before update on public.tasks
  for each row execute function public.set_updated_at();
create trigger schedule_events_updated_at before update on public.schedule_events
  for each row execute function public.set_updated_at();
create trigger daily_reports_updated_at before update on public.daily_reports
  for each row execute function public.set_updated_at();
create trigger report_items_updated_at before update on public.report_items
  for each row execute function public.set_updated_at();

-- 등록 시각(created_at)은 로그인 사용자가 지정하거나 고칠 수 없다.
create or replace function public.stamp_created_at() returns trigger
language plpgsql
as $$
begin
  if current_user in ('authenticated', 'anon') then
    if tg_op = 'INSERT' then
      new.created_at := now();
    else
      new.created_at := old.created_at;
    end if;
  end if;
  return new;
end $$;

create trigger profiles_created_at before insert or update on public.profiles
  for each row execute function public.stamp_created_at();
create trigger projects_created_at before insert or update on public.projects
  for each row execute function public.stamp_created_at();
create trigger project_members_created_at before insert or update on public.project_members
  for each row execute function public.stamp_created_at();
create trigger processes_created_at before insert or update on public.processes
  for each row execute function public.stamp_created_at();
create trigger tasks_created_at before insert or update on public.tasks
  for each row execute function public.stamp_created_at();
create trigger schedule_events_created_at before insert or update on public.schedule_events
  for each row execute function public.stamp_created_at();
create trigger daily_reports_created_at before insert or update on public.daily_reports
  for each row execute function public.stamp_created_at();
create trigger report_items_created_at before insert or update on public.report_items
  for each row execute function public.stamp_created_at();
create trigger report_photos_created_at before insert or update on public.report_photos
  for each row execute function public.stamp_created_at();
create trigger notifications_created_at before insert or update on public.notifications
  for each row execute function public.stamp_created_at();

-- ---------------------------------------------------------------------------
-- 사업장 구성원 등록 규칙
-- ---------------------------------------------------------------------------
-- 현장관리자는 "아직 어느 사업장에도 속하지 않은 일반 계정"만 자기 사업장에 등록할 수 있다.
-- 전사 역할이 있는 계정이나 이미 다른 사업장에 속한 계정을 끌어와 프로필을 열람하거나
-- 계정 관리 권한(can_manage_account)을 얻는 것을 막는다. 여러 사업장 겸직은 회장/대표이사가 등록한다.
-- 관리자 권한 자체(누가 등록할 수 있는가)는 RLS 정책이 판단한다.
create or replace function public.project_members_guard() returns trigger
language plpgsql security definer set search_path = public
as $$
begin
  if auth.uid() is null or public.is_executive() or not public.is_project_manager(new.project_id) then
    return new;  -- 서버(서비스 키)·회장/대표이사는 제한 없음. 권한 없는 사용자는 RLS 가 거부한다.
  end if;
  if tg_op = 'UPDATE' then
    if new.project_id <> old.project_id or new.user_id <> old.user_id then
      raise exception '구성원의 사업장과 사용자는 바꿀 수 없습니다. 삭제한 뒤 다시 등록해 주세요.'
        using errcode = '42501';
    end if;
    return new;
  end if;
  if exists (select 1 from profiles where id = new.user_id and global_role is not null) then
    raise exception '회장·대표이사 계정은 사업장 구성원으로 등록할 수 없습니다.' using errcode = '42501';
  end if;
  if exists (
    select 1 from project_members where user_id = new.user_id and project_id <> new.project_id
  ) then
    raise exception '이미 다른 사업장에 소속된 사용자입니다. 회장 또는 대표이사에게 등록을 요청해 주세요.'
      using errcode = '42501';
  end if;
  -- 현장관리자는 본인이 발급한 계정만 등록할 수 있다. 그렇지 않으면 소속이 없는 남의 계정을
  -- 자기 사업장에 넣은 뒤 비밀번호를 초기화해 가로챌 수 있다.
  if not exists (select 1 from profiles where id = new.user_id and created_by = auth.uid()) then
    raise exception '기존 계정은 회장 또는 대표이사만 사업장에 추가할 수 있습니다.' using errcode = '42501';
  end if;
  return new;
end $$;

create trigger project_members_guard before insert or update on public.project_members
  for each row execute function public.project_members_guard();

-- ---------------------------------------------------------------------------
-- 알림
-- ---------------------------------------------------------------------------
create or replace function public.notify(
  p_user uuid, p_project uuid, p_type text, p_title text, p_body text, p_link text
) returns void
language plpgsql security definer set search_path = public
as $$
begin
  if p_user is null or p_user = auth.uid() then
    return;  -- 본인이 한 작업은 본인에게 알리지 않는다
  end if;
  if not exists (select 1 from profiles where id = p_user and is_active) then
    return;  -- 비활성 계정에는 알림을 쌓지 않는다
  end if;
  insert into notifications (user_id, project_id, type, title, body, link)
  values (p_user, p_project, p_type, p_title, p_body, p_link);
end $$;

-- 사업장 현장관리자에게 알림. 호출자 본인을 제외하고 알릴 현장관리자가 없으면
-- (현장관리자가 없거나, 유일한 현장관리자가 본인인 경우) 회장/대표이사에게 보낸다.
create or replace function public.notify_managers(
  p_project uuid, p_type text, p_title text, p_body text, p_link text
) returns void
language plpgsql security definer set search_path = public
as $$
declare
  v_user uuid;
  v_found boolean := false;
begin
  for v_user in
    select pm.user_id from project_members pm
    join profiles p on p.id = pm.user_id
    where pm.project_id = p_project and pm.role = 'site_manager' and p.is_active
      and pm.user_id is distinct from auth.uid()
  loop
    v_found := true;
    perform public.notify(v_user, p_project, p_type, p_title, p_body, p_link);
  end loop;
  if not v_found then
    for v_user in select id from profiles where global_role is not null and is_active loop
      perform public.notify(v_user, p_project, p_type, p_title, p_body, p_link);
    end loop;
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- 변경 이력
-- ---------------------------------------------------------------------------
create or replace function public.audit_row() returns trigger
language plpgsql security definer set search_path = public
as $$
declare
  v_old jsonb := case when tg_op in ('UPDATE', 'DELETE') then to_jsonb(old) end;
  v_new jsonb := case when tg_op in ('UPDATE', 'INSERT') then to_jsonb(new) end;
  v_row jsonb := coalesce(v_new, v_old);
  v_changed text[];
  v_project uuid;
begin
  if tg_op = 'UPDATE' then
    select array_agg(n.key order by n.key) into v_changed
    from jsonb_each(v_new) n
    where n.key <> 'updated_at' and n.value is distinct from v_old -> n.key;
    if v_changed is null then
      return null;  -- 실제 변경 없음
    end if;
  end if;
  v_project := case
    when tg_table_name = 'projects' then (v_row ->> 'id')::uuid
    else (v_row ->> 'project_id')::uuid
  end;
  insert into audit_logs (project_id, table_name, record_id, action, actor_id, old_data, new_data, changed_fields)
  values (
    v_project, tg_table_name,
    coalesce((v_row ->> 'id')::uuid, (v_row ->> 'user_id')::uuid),
    tg_op, auth.uid(), v_old, v_new, v_changed
  );
  return null;
end $$;

create trigger audit_profiles after insert or update or delete on public.profiles
  for each row execute function public.audit_row();
create trigger audit_projects after insert or update or delete on public.projects
  for each row execute function public.audit_row();
create trigger audit_project_members after insert or update or delete on public.project_members
  for each row execute function public.audit_row();
create trigger audit_processes after insert or update or delete on public.processes
  for each row execute function public.audit_row();
create trigger audit_tasks after insert or update or delete on public.tasks
  for each row execute function public.audit_row();
create trigger audit_schedule_events after insert or update or delete on public.schedule_events
  for each row execute function public.audit_row();
create trigger audit_daily_reports after insert or update or delete on public.daily_reports
  for each row execute function public.audit_row();
create trigger audit_report_items after insert or update or delete on public.report_items
  for each row execute function public.audit_row();
create trigger audit_report_photos after insert or delete on public.report_photos
  for each row execute function public.audit_row();
create trigger audit_change_requests after insert or update on public.change_requests
  for each row execute function public.audit_row();
create trigger audit_consolidated_reports after update on public.consolidated_reports
  for each row when (old.is_finalized is distinct from new.is_finalized
                     or old.summary is distinct from new.summary
                     or old.weather is distinct from new.weather)
  execute function public.audit_row();

-- ---------------------------------------------------------------------------
-- 작업일보 보호 트리거
-- ---------------------------------------------------------------------------
-- 상태·승인 정보는 아래 업무 함수(submit_report 등)를 통해서만 바뀐다.
-- 로그인 사용자의 직접 수정(current_user = authenticated/anon)은 거부하고, SECURITY DEFINER 업무 함수
-- (current_user = 함수 소유자)와 서버(service_role/postgres)만 허용한다.
-- 이 함수는 반드시 SECURITY INVOKER 로 둔다. (DEFINER 로 바꾸면 current_user 판별이 무력화된다)
create or replace function public.daily_reports_guard() returns trigger
language plpgsql
as $$
declare
  v_allowed boolean := current_user not in ('authenticated', 'anon');
begin
  if tg_op = 'INSERT' then
    if not v_allowed then
      new.status := 'draft';
      new.submitted_at := null;
      new.approved_at := null;
      new.approved_by := null;
    end if;
    return new;
  end if;

  if new.project_id <> old.project_id or new.author_id <> old.author_id then
    raise exception '작업일보의 사업장과 작성자는 변경할 수 없습니다.' using errcode = '42501';
  end if;
  if not v_allowed and (
    new.status is distinct from old.status
    or new.submitted_at is distinct from old.submitted_at
    or new.approved_at is distinct from old.approved_at
    or new.approved_by is distinct from old.approved_by
  ) then
    raise exception '작업일보 상태는 제출·승인 절차를 통해서만 변경할 수 있습니다.' using errcode = '42501';
  end if;
  return new;
end $$;

create trigger daily_reports_guard before insert or update on public.daily_reports
  for each row execute function public.daily_reports_guard();

-- 작업내역: project_id 를 작업일보에서 가져오고, 공정·업무가 같은 사업장인지 검증한다.
create or replace function public.report_items_guard() returns trigger
language plpgsql security definer set search_path = public
as $$
declare
  v_project uuid;
begin
  select project_id into v_project from daily_reports where id = new.report_id;
  if v_project is null then
    raise exception '작업일보를 찾을 수 없습니다.' using errcode = '23503';
  end if;
  new.project_id := v_project;
  if new.process_id is not null and not exists (
    select 1 from processes where id = new.process_id and project_id = v_project
  ) then
    raise exception '다른 사업장의 공정은 선택할 수 없습니다.' using errcode = '23514';
  end if;
  if new.task_id is not null and not exists (
    select 1 from tasks where id = new.task_id and project_id = v_project
  ) then
    raise exception '다른 사업장의 업무는 선택할 수 없습니다.' using errcode = '23514';
  end if;
  return new;
end $$;

create trigger report_items_guard before insert or update on public.report_items
  for each row execute function public.report_items_guard();

-- 사진: project_id·등록자를 강제하고, 경로와 연결 대상을 검증하며, 작업일보당 20장으로 제한한다.
create or replace function public.report_photos_guard() returns trigger
language plpgsql security definer set search_path = public
as $$
declare
  v_project uuid;
begin
  -- 같은 작업일보의 사진 등록을 직렬화해 동시 업로드에서도 장수 제한이 지켜지게 한다
  select project_id into v_project from daily_reports where id = new.report_id for no key update;
  if v_project is null then
    raise exception '작업일보를 찾을 수 없습니다.' using errcode = '23503';
  end if;
  new.project_id := v_project;
  if tg_op = 'INSERT' then
    new.uploaded_by := coalesce(auth.uid(), new.uploaded_by);
  elsif auth.uid() is not null then
    new.uploaded_by := old.uploaded_by;
  end if;
  if new.storage_path not like v_project::text || '/' || new.report_id::text || '/%' then
    raise exception '사진 경로가 올바르지 않습니다.' using errcode = '23514';
  end if;
  if new.item_id is not null and not exists (
    select 1 from report_items where id = new.item_id and report_id = new.report_id
  ) then
    raise exception '다른 작업일보의 작업내역에는 사진을 연결할 수 없습니다.' using errcode = '23514';
  end if;
  if (tg_op = 'INSERT' or new.report_id <> old.report_id)
     and (select count(*) from report_photos where report_id = new.report_id) >= 20 then
    raise exception '사진은 작업일보당 20장까지 등록할 수 있습니다.' using errcode = '23514';
  end if;
  return new;
end $$;

-- 저장소 업로드 허용 여부: 본인이 수정 가능한 작업일보이고, 그 폴더의 파일이 40개 미만일 때.
-- (등록 한도 20장 + 재시도·교체 여유분. 사진 기록 없이 파일만 무제한으로 올리는 것을 막는다)
create or replace function public.can_upload_report_photo(p_report uuid) returns boolean
language sql stable security definer set search_path = public
as $$
  select exists (
    select 1 from daily_reports r
    where r.id = p_report and public.can_edit_report(r.id)
      and (
        select count(*) from storage.objects o
        where o.bucket_id = 'report-photos'
          and o.name like r.project_id::text || '/' || r.id::text || '/%'
      ) < 40
  )
$$;

create trigger report_photos_guard before insert or update on public.report_photos
  for each row execute function public.report_photos_guard();

-- ---------------------------------------------------------------------------
-- 업무 배정 트리거
-- ---------------------------------------------------------------------------
create or replace function public.tasks_before_write() returns trigger
language plpgsql security definer set search_path = public
as $$
begin
  if not exists (
    select 1 from project_members where project_id = new.project_id and user_id = new.assignee_id
  ) and not exists (
    select 1 from profiles where id = new.assignee_id and global_role is not null
  ) then
    raise exception '담당자는 해당 사업장 구성원이어야 합니다.' using errcode = '23514';
  end if;
  if new.process_id is not null and not exists (
    select 1 from processes where id = new.process_id and project_id = new.project_id
  ) then
    raise exception '다른 사업장의 공정은 선택할 수 없습니다.' using errcode = '23514';
  end if;
  if tg_op = 'INSERT' then
    new.assigned_by := coalesce(auth.uid(), new.assigned_by);
  else
    if new.project_id <> old.project_id then
      raise exception '업무의 사업장은 변경할 수 없습니다.' using errcode = '42501';
    end if;
    if auth.uid() is not null then
      new.assigned_by := old.assigned_by;  -- 배정자는 등록 시점에 확정된다
    end if;
  end if;
  if new.status = 'done' then
    new.progress := 100;
    new.completed_at := coalesce(new.completed_at, now());
  else
    new.completed_at := null;
    if new.progress = 100 then
      new.status := 'done';
      new.completed_at := now();
    end if;
  end if;
  return new;
end $$;

create trigger tasks_before_write before insert or update on public.tasks
  for each row execute function public.tasks_before_write();

create or replace function public.tasks_notify() returns trigger
language plpgsql security definer set search_path = public
as $$
begin
  if tg_op = 'INSERT' or new.assignee_id <> old.assignee_id then
    perform public.notify(
      new.assignee_id, new.project_id, 'task_assigned',
      '새 업무가 배정되었습니다', new.title, '/tasks'
    );
  end if;
  return null;
end $$;

create trigger tasks_notify after insert or update on public.tasks
  for each row execute function public.tasks_notify();

-- 승인된 작업일보 가운데 해당 업무를 다룬 "가장 최근 작업일"의 작업내역.
-- (같은 작업일이면 나중에 승인된 일보, 같은 일보 안에서는 마지막 작업내역)
create or replace function public.latest_task_report_item(p_task uuid) returns public.report_items
language sql stable security definer set search_path = public
as $$
  select i.*
  from report_items i
  join daily_reports r on r.id = i.report_id
  where i.task_id = p_task and r.status = 'approved'
  order by r.work_date desc, r.approved_at desc, i.sort_order desc, i.created_at desc, i.id
  limit 1
$$;

-- 작업내역의 보고 내용을 업무 진행상태에 반영한다.
create or replace function public.apply_task_report_item(p_item public.report_items) returns void
language plpgsql security definer set search_path = public
as $$
begin
  if p_item.id is null or p_item.task_id is null then
    return;
  end if;
  update tasks set
    progress = case
      when p_item.status = 'completed' then 100
      else coalesce(p_item.task_progress, progress) end,
    status = case
      when p_item.status = 'completed' or p_item.task_progress = 100 then 'done'
      when p_item.status = 'on_hold' then 'on_hold'
      else 'in_progress' end
  where id = p_item.task_id;
end $$;

-- ---------------------------------------------------------------------------
-- 일정 트리거
-- ---------------------------------------------------------------------------
create or replace function public.schedule_events_before_write() returns trigger
language plpgsql security definer set search_path = public
as $$
begin
  if tg_op = 'INSERT' then
    new.created_by := coalesce(auth.uid(), new.created_by);
  else
    if new.project_id <> old.project_id then
      raise exception '일정의 사업장은 변경할 수 없습니다.' using errcode = '42501';
    end if;
    if auth.uid() is not null then
      new.created_by := old.created_by;
    end if;
  end if;
  if new.process_id is not null and not exists (
    select 1 from processes where id = new.process_id and project_id = new.project_id
  ) then
    raise exception '다른 사업장의 공정은 선택할 수 없습니다.' using errcode = '23514';
  end if;
  return new;
end $$;

create trigger schedule_events_before_write before insert or update on public.schedule_events
  for each row execute function public.schedule_events_before_write();

-- ---------------------------------------------------------------------------
-- 공정률
-- ---------------------------------------------------------------------------
-- 계획 공정률: 계획 기간 대비 경과일의 선형 값
create or replace function public.planned_progress(p_start date, p_end date, p_as_of date)
returns numeric
language sql immutable
as $$
  select case
    when p_as_of < p_start then 0
    when p_as_of >= p_end then 100
    else round(((p_as_of - p_start + 1)::numeric / (p_end - p_start + 1)) * 100, 2)
  end
$$;

-- 공정 실적률의 기준은 실적 기록(process_progress_logs)이다. processes.progress 는 그 기록에서 산출한
-- "현재 값"이며, 과거 일자 기준 값도 같은 규칙으로 구한다.
--
-- 산출 규칙 (p_as_of 가 null 이면 전체 기록, 아니면 그 날짜까지의 기록):
--   1. 기록일(log_date)이 가장 늦은 날의 기록을 쓴다.
--   2. 같은 날에 관리자가 직접 입력한 기록(source_report_id is null)이 있으면 그 가운데 가장 나중 것을 쓴다.
--      (잘못 승인된 값을 관리자가 공정 화면에서 바로잡을 수 있어야 하므로 직접 입력이 우선한다)
--      단, 그 직접 입력보다 나중에 승인된 작업일보가 있으면 그중 가장 높은 값이 우선한다.
--   3. 직접 입력이 없으면 그 날 승인된 작업일보들의 값 가운데 가장 높은 값을 쓴다.
--      (누계 실적률이므로, 같은 날 여러 사람이 보고하면 승인 순서와 무관하게 높은 값이 남는다)
--   4. 기록이 하나도 없으면 0 이다. 0 이 아닌 값을 직접 입력하면 항상 기록이 남으므로
--      "기록 없음"은 "입력된 적 없음" 또는 "반영됐던 승인이 모두 취소됨"을 뜻한다.
create or replace function public.latest_progress_log(p_process uuid, p_as_of date)
returns public.process_progress_logs
language sql stable
as $$
  with scope as (
    select l.* from public.process_progress_logs l
    where l.process_id = p_process and (p_as_of is null or l.log_date <= p_as_of)
  ),
  day as (
    select * from scope where log_date = (select max(log_date) from scope)
  ),
  manual as (
    select created_at from day where source_report_id is null order by created_at desc limit 1
  )
  select d.*
  from day d
  order by
    -- 직접 입력 이후에 승인된 작업일보가 있으면 그 값이 직접 입력보다 새 정보다
    (d.source_report_id is not null
      and d.created_at > coalesce((select created_at from manual), '-infinity'::timestamptz)
      and exists (select 1 from manual)) desc,
    (d.source_report_id is null) desc,
    case when d.source_report_id is null then d.created_at end desc nulls last,
    d.progress desc,
    d.created_at desc
  limit 1
$$;

-- 특정 일자 기준 공정 실적률 (기록이 없으면 0)
create or replace function public.process_progress_at(p_process uuid, p_as_of date)
returns numeric
language sql stable
as $$ select coalesce((public.latest_progress_log(p_process, p_as_of)).progress, 0) $$;

-- 관리자가 공정 실적률을 직접 바꾸면 직접 입력 기록을 남긴다.
-- 기록에서 산출한 값과 같아지는 변경(= recompute_process_progress 가 한 갱신)은 기록하지 않는다.
create or replace function public.processes_log_progress() returns trigger
language plpgsql security definer set search_path = public
as $$
declare
  v_last date;
begin
  if tg_op = 'INSERT' and new.progress = 0 then
    return null;
  end if;
  if tg_op = 'UPDATE' and new.progress = old.progress then
    return null;
  end if;
  if public.process_progress_at(new.id, null) = new.progress then
    return null;
  end if;
  -- 직접 입력은 입력 시점부터 유효해야 하므로, 더 늦은 날짜의 기록이 있으면 그 날짜에 맞춘다
  select max(log_date) into v_last from process_progress_logs where process_id = new.id;
  insert into process_progress_logs (project_id, process_id, log_date, progress, source_report_id, recorded_by, created_at)
  values (
    new.project_id, new.id, greatest(public.kst_today(), coalesce(v_last, public.kst_today())),
    new.progress, null, auth.uid(), clock_timestamp()
  );
  return null;
end $$;

create trigger processes_log_progress after insert or update on public.processes
  for each row execute function public.processes_log_progress();

-- 실적 기록에서 공정의 현재 실적률·실제 시작일·실제 종료일을 다시 산출한다.
--   실적률    : 위 산출 규칙
--   실제 시작일: 이 공정을 다룬 승인된 작업일보의 가장 이른 작업일과 기존 값 중 이른 날.
--               p_revoked_date 는 방금 승인이 취소된 작업일보의 작업일로, 기존 값이 그 날짜면
--               그 일보에서 온 값으로 보고 남은 승인 일보 기준으로 다시 정한다.
--   실제 종료일: 실적률이 100 이상이면 (기존 값 또는 100 에 도달한 기록일), 아니면 비운다.
create or replace function public.recompute_process_progress(p_process uuid, p_revoked_date date default null)
returns void
language plpgsql security definer set search_path = public
as $$
declare
  p processes;
  l process_progress_logs;
  v_progress numeric;
  v_first date;
  v_start date;
  v_end date;
begin
  -- 같은 공정을 건드리는 동시 승인을 직렬화한다 (잠금 이후의 조회는 먼저 끝난 승인의 기록을 본다).
  -- FOR UPDATE 는 외래키 검사(실적 기록·작업내역 등록)가 잡는 KEY SHARE 잠금과 충돌해 교착을 만들 수 있으므로
  -- 일반 UPDATE 와 같은 수준인 FOR NO KEY UPDATE 를 쓴다.
  select * into p from processes where id = p_process for no key update;
  if p.id is null then
    return;
  end if;
  l := public.latest_progress_log(p_process, null);
  v_progress := coalesce(l.progress, 0);

  select min(r.work_date) into v_first
  from report_items i
  join daily_reports r on r.id = i.report_id
  where i.project_id = p.project_id and i.process_id = p_process and r.status = 'approved';

  v_start := p.actual_start;
  if p_revoked_date is not null and v_start = p_revoked_date then
    -- 승인된 일보도, 실적 기록도 남지 않았으면 착수 전 상태로 되돌린다
    v_start := case when v_first is null and l.id is not null then v_start end;
  end if;
  if v_first is not null then
    v_start := least(coalesce(v_start, v_first), v_first);
  end if;

  if v_progress >= 100 then
    v_end := coalesce(p.actual_end, l.log_date, public.kst_today());
    if v_start is not null and v_end < v_start then
      v_end := v_start;
    end if;
  end if;

  update processes
    set progress = v_progress, actual_start = v_start, actual_end = v_end
    where id = p_process
      and (progress, actual_start, actual_end) is distinct from (v_progress, v_start, v_end);
end $$;

-- 작업일보의 현재 상태에 맞게 공정 실적 기록을 맞춘다.
--   승인 상태   : 실적률을 적은 공정마다 기록 1건(log_date = 작업일)을 만들거나 갱신한다.
--                 이후 날짜의 기록이 이미 있어도 자기 날짜의 기록은 반드시 남긴다.
--   그 밖의 상태: 이 작업일보에서 온 기록을 모두 지운다 (수정 요청 승인으로 승인이 풀린 경우).
-- 그런 다음 관련 공정의 현재 값을 다시 산출한다. 기록이 바뀌었으면 true 를 돌려준다.
create or replace function public.sync_report_progress(p_report uuid) returns boolean
language plpgsql security definer set search_path = public
as $$
declare
  r daily_reports;
  v_process uuid;
  v_progress numeric;
  v_changed boolean := false;
begin
  select * into r from daily_reports where id = p_report;
  if r.id is null then
    return false;
  end if;
  for v_process, v_progress in
    select x.process_id, max(x.progress)
    from (
      select i.process_id, case when r.status = 'approved' then i.process_progress end as progress
      from report_items i
      where i.report_id = r.id and i.process_id is not null
      union all
      select l.process_id, null from process_progress_logs l where l.source_report_id = r.id
    ) x
    group by x.process_id
    order by x.process_id  -- 잠금 순서를 고정해 교착을 피한다
  loop
    if v_progress is null then
      delete from process_progress_logs where process_id = v_process and source_report_id = r.id;
      v_changed := v_changed or found;
    else
      insert into process_progress_logs (project_id, process_id, log_date, progress, source_report_id, recorded_by)
      values (r.project_id, v_process, r.work_date, v_progress, r.id, auth.uid())
      on conflict (process_id, source_report_id) where source_report_id is not null
      do update set log_date = excluded.log_date, progress = excluded.progress,
                    recorded_by = excluded.recorded_by, created_at = now();
      v_changed := true;
    end if;
    perform public.recompute_process_progress(
      v_process, case when r.status <> 'approved' then r.work_date end
    );
  end loop;
  return v_changed;
end $$;

-- 전체 공정률 = Σ(가중치 × 공정률) ÷ Σ가중치
create or replace function public.project_progress(p_project uuid, p_as_of date default null)
returns table (actual numeric, planned numeric, total_weight numeric)
language sql stable
as $$
  with d as (select coalesce(p_as_of, public.kst_today()) as as_of),
  rows as (
    select
      p.weight,
      case when d.as_of >= public.kst_today() then p.progress
           else public.process_progress_at(p.id, d.as_of) end as actual,
      public.planned_progress(p.planned_start, p.planned_end, d.as_of) as planned
    from public.processes p, d
    where p.project_id = p_project
  )
  select
    coalesce(round(sum(weight * actual) / nullif(sum(weight), 0), 2), 0),
    coalesce(round(sum(weight * planned) / nullif(sum(weight), 0), 2), 0),
    coalesce(sum(weight), 0)
  from rows
$$;

-- 공정별 현황 (계획률, 지연 여부 포함)
-- 지연: 미완료 공정이 계획 종료일을 넘겼거나, "어제까지의" 계획률보다 10%p 이상 뒤처진 경우.
-- 실적은 작업 다음 날 승인되는 것이 보통이므로 오늘 계획분은 비교에서 뺀다
-- (계획 시작일 아침부터 지연으로 표시되지 않게 한다). 화면에 보이는 계획률은 오늘 기준 그대로다.
create or replace view public.process_status
with (security_invoker = true) as
select
  p.*,
  public.planned_progress(p.planned_start, p.planned_end, public.kst_today()) as planned_progress,
  (
    p.progress < 100 and (
      p.planned_end < public.kst_today()
      or public.planned_progress(p.planned_start, p.planned_end, public.kst_today() - 1) - p.progress >= 10
    )
  ) as is_delayed
from public.processes p;

-- ---------------------------------------------------------------------------
-- 통합 작업일보
-- ---------------------------------------------------------------------------
create or replace function public.build_consolidated_snapshot(p_project uuid, p_date date)
returns jsonb
language sql stable security definer set search_path = public
as $$
  with approved as (
    select r.*, p.full_name, p.company, p.position,
      coalesce(pm.role, case when p.global_role is not null then 'executive' end) as member_role
    from daily_reports r
    join profiles p on p.id = r.author_id
    left join project_members pm on pm.project_id = r.project_id and pm.user_id = r.author_id
    where r.project_id = p_project and r.work_date = p_date and r.status = 'approved'
  ),
  items as (
    select i.*, a.full_name, pr.name as process_name, pr.sort_order as process_order, t.title as task_title
    from report_items i
    join approved a on a.id = i.report_id
    left join processes pr on pr.id = i.process_id
    left join tasks t on t.id = i.task_id
  )
  select jsonb_build_object(
    'report_date', p_date,
    'worker_count', (select count(*) from approved),
    'total_work_minutes', (select coalesce(sum(work_minutes), 0) from approved),
    'progress', (select jsonb_build_object('actual', pp.actual, 'planned', pp.planned)
                 from public.project_progress(p_project, p_date) pp),
    'reports', coalesce((
      select jsonb_agg(jsonb_build_object(
        'report_id', a.id,
        'author_id', a.author_id,
        'author_name', a.full_name,
        'company', a.company,
        'role', a.member_role,
        'start_time', to_char(a.start_time, 'HH24:MI'),
        'end_time', to_char(a.end_time, 'HH24:MI'),
        'break_minutes', a.break_minutes,
        'work_minutes', a.work_minutes,
        'notes', a.notes,
        'support_request', a.support_request,
        'next_day_plan', a.next_day_plan,
        'photo_count', (select count(*) from report_photos ph where ph.report_id = a.id),
        'items', coalesce((
          select jsonb_agg(jsonb_build_object(
            'process_name', i.process_name,
            'task_title', i.task_title,
            'content', i.content,
            'result', i.result,
            'quantity', i.quantity,
            'unit', i.unit,
            'status', i.status,
            'process_progress', i.process_progress
          ) order by i.sort_order, i.created_at)
          from items i where i.report_id = a.id
        ), '[]'::jsonb)
      ) order by a.full_name)
      from approved a
    ), '[]'::jsonb),
    'by_process', coalesce((
      select jsonb_agg(g.obj order by g.process_order nulls last, g.process_name)
      from (
        select
          min(i.process_order) as process_order,
          coalesce(i.process_name, '공정 미지정') as process_name,
          jsonb_build_object(
            'process_id', i.process_id,
            'process_name', coalesce(i.process_name, '공정 미지정'),
            'worker_count', count(distinct i.report_id),
            'items', jsonb_agg(jsonb_build_object(
              'author_name', i.full_name,
              'content', i.content,
              'result', i.result,
              'quantity', i.quantity,
              'unit', i.unit,
              'status', i.status
            ) order by i.full_name, i.sort_order)
          ) as obj
        from items i
        group by i.process_id, i.process_name
      ) g
    ), '[]'::jsonb),
    'issues', coalesce((
      select jsonb_agg(jsonb_build_object('author_name', a.full_name, 'text', a.notes) order by a.full_name)
      from approved a where nullif(btrim(a.notes), '') is not null
    ), '[]'::jsonb),
    'support_requests', coalesce((
      select jsonb_agg(jsonb_build_object('author_name', a.full_name, 'text', a.support_request) order by a.full_name)
      from approved a where nullif(btrim(a.support_request), '') is not null
    ), '[]'::jsonb),
    'next_day_plans', coalesce((
      select jsonb_agg(jsonb_build_object('author_name', a.full_name, 'text', a.next_day_plan) order by a.full_name)
      from approved a where nullif(btrim(a.next_day_plan), '') is not null
    ), '[]'::jsonb)
  )
$$;

-- 확정되지 않은 통합 작업일보를 최신 승인 내용으로 다시 취합한다.
create or replace function public.refresh_consolidated_report(p_project uuid, p_date date)
returns void
language plpgsql security definer set search_path = public
as $$
begin
  insert into consolidated_reports (project_id, report_date, snapshot, generated_at)
  values (p_project, p_date, public.build_consolidated_snapshot(p_project, p_date), now())
  on conflict (project_id, report_date) do update
    set snapshot = excluded.snapshot, generated_at = now()
    where not consolidated_reports.is_finalized;
end $$;

-- 공정 실적 기록이 바뀌면 그 날짜 이후의(확정되지 않은) 통합 작업일보에 담긴 공정률만 갱신한다.
create or replace function public.refresh_consolidated_progress(p_project uuid, p_after date)
returns void
language plpgsql security definer set search_path = public
as $$
begin
  update consolidated_reports c
    set snapshot = jsonb_set(
      c.snapshot, '{progress}',
      (select jsonb_build_object('actual', pp.actual, 'planned', pp.planned)
       from public.project_progress(c.project_id, c.report_date) pp)
    )
    where c.project_id = p_project and c.report_date > p_after and not c.is_finalized;
end $$;

-- 관리자: 날씨·종합 의견 저장 및 확정/확정 해제
create or replace function public.save_consolidated_report(
  p_project uuid, p_date date, p_weather text, p_summary text, p_finalize boolean
) returns uuid
language plpgsql security definer set search_path = public
as $$
declare
  v_id uuid;
  v_finalize boolean := coalesce(p_finalize, false);
begin
  if not public.is_project_manager(p_project) then
    raise exception '통합 작업일보는 관리자만 저장할 수 있습니다.' using errcode = '42501';
  end if;
  if p_date is null then
    raise exception '날짜를 선택해 주세요.' using errcode = 'P0001';
  end if;
  if p_date > public.kst_today() then
    raise exception '미래 날짜의 통합 작업일보는 저장할 수 없습니다.' using errcode = 'P0001';
  end if;
  -- 확정 해제 후 재취합할 수 있도록 먼저 확정 상태를 푼다
  update consolidated_reports
    set is_finalized = false, finalized_by = null, finalized_at = null
    where project_id = p_project and report_date = p_date and is_finalized and not v_finalize;
  perform public.refresh_consolidated_report(p_project, p_date);
  update consolidated_reports
    set weather = nullif(btrim(p_weather), ''),
        summary = nullif(btrim(p_summary), ''),
        is_finalized = v_finalize,
        finalized_by = case when v_finalize then auth.uid() end,
        finalized_at = case when v_finalize then now() end
    where project_id = p_project and report_date = p_date
    returning id into v_id;
  return v_id;
end $$;

-- ---------------------------------------------------------------------------
-- 작업일보 제출 / 검토 / 수정 요청
-- ---------------------------------------------------------------------------
create or replace function public.submit_report(p_report uuid) returns void
language plpgsql security definer set search_path = public
as $$
declare
  r daily_reports;
  v_name text;
begin
  select * into r from daily_reports where id = p_report for update;
  if r.id is null or r.author_id <> auth.uid() or not public.is_project_member(r.project_id) then
    raise exception '본인의 작업일보만 제출할 수 있습니다.' using errcode = '42501';
  end if;
  if r.status not in ('draft', 'revision_requested') then
    raise exception '이미 제출된 작업일보입니다.' using errcode = 'P0001';
  end if;
  if r.work_date > public.kst_today() then
    raise exception '미래 날짜의 작업일보는 제출할 수 없습니다.' using errcode = 'P0001';
  end if;
  if not exists (select 1 from report_items where report_id = r.id) then
    raise exception '작업내역을 1건 이상 입력해야 제출할 수 있습니다.' using errcode = 'P0001';
  end if;

  update daily_reports
    set status = 'submitted', submitted_at = now(), approved_at = null, approved_by = null
    where id = r.id;

  insert into report_reviews (report_id, project_id, actor_id, action)
  values (r.id, r.project_id, auth.uid(),
          case when r.status = 'revision_requested' then 'resubmitted' else 'submitted' end);

  select full_name into v_name from profiles where id = r.author_id;
  perform public.notify_managers(
    r.project_id, 'report_submitted', '작업일보가 제출되었습니다',
    v_name || ' · ' || to_char(r.work_date, 'YYYY-MM-DD'), '/reports/' || r.id
  );
end $$;

-- p_decision: 'approved' | 'revision_requested'
create or replace function public.review_report(p_report uuid, p_decision text, p_comment text default null)
returns void
language plpgsql security definer set search_path = public
as $$
declare
  r daily_reports;
  it report_items;
  v_task uuid;
  v_progress_changed boolean;
begin
  select * into r from daily_reports where id = p_report for update;
  if r.id is null or not public.is_project_manager(r.project_id) then
    raise exception '작업일보를 검토할 권한이 없습니다.' using errcode = '42501';
  end if;
  if r.author_id = auth.uid() then
    raise exception '본인이 작성한 작업일보는 직접 검토할 수 없습니다.' using errcode = '42501';
  end if;
  if p_decision is null or p_decision not in ('approved', 'revision_requested') then
    raise exception '잘못된 검토 결과입니다.' using errcode = 'P0001';
  end if;
  if r.status <> 'submitted' then
    raise exception '제출 상태의 작업일보만 검토할 수 있습니다.' using errcode = 'P0001';
  end if;
  if p_decision = 'revision_requested' and nullif(btrim(coalesce(p_comment, '')), '') is null then
    raise exception '보완 요청 사유를 입력해 주세요.' using errcode = 'P0001';
  end if;

  if p_decision = 'approved' then
    update daily_reports set status = 'approved', approved_at = now(), approved_by = auth.uid()
      where id = r.id;
  else
    update daily_reports set status = 'revision_requested', approved_at = null, approved_by = null
      where id = r.id;
  end if;

  insert into report_reviews (report_id, project_id, actor_id, action, comment)
  values (r.id, r.project_id, auth.uid(), p_decision, nullif(btrim(coalesce(p_comment, '')), ''));

  if p_decision = 'approved' then
    -- 공정: 실적 기록을 남기고 현재 값을 다시 산출한다 (승인 순서와 무관하게 같은 결과)
    v_progress_changed := public.sync_report_progress(r.id);

    -- 업무: 이 일보가 해당 업무의 "가장 최근 작업일" 보고일 때만 반영한다.
    -- 더 최근 작업일의 일보가 이미 승인되어 있으면 업무 상태를 되돌리지 않는다.
    for v_task in
      select distinct i.task_id from report_items i
      where i.report_id = r.id and i.task_id is not null
      order by i.task_id
    loop
      perform 1 from tasks where id = v_task for no key update;
      it := public.latest_task_report_item(v_task);
      if it.report_id = r.id then
        perform public.apply_task_report_item(it);
      end if;
    end loop;

    perform public.refresh_consolidated_report(r.project_id, r.work_date);
    if v_progress_changed then
      perform public.refresh_consolidated_progress(r.project_id, r.work_date);
    end if;
    perform public.notify(
      r.author_id, r.project_id, 'report_approved', '작업일보가 승인되었습니다',
      to_char(r.work_date, 'YYYY-MM-DD') || ' 작업일보', '/reports/' || r.id
    );
  else
    perform public.notify(
      r.author_id, r.project_id, 'report_revision_requested', '작업일보 보완 요청',
      to_char(r.work_date, 'YYYY-MM-DD') || ' · ' || btrim(p_comment), '/reports/' || r.id
    );
  end if;
end $$;

-- 승인 완료된 작업일보의 수정 요청
create or replace function public.request_report_change(p_report uuid, p_reason text) returns uuid
language plpgsql security definer set search_path = public
as $$
declare
  r daily_reports;
  v_id uuid;
  v_name text;
begin
  select * into r from daily_reports where id = p_report for update;
  if r.id is null or r.author_id <> auth.uid() or not public.is_project_member(r.project_id) then
    raise exception '본인의 작업일보만 수정 요청할 수 있습니다.' using errcode = '42501';
  end if;
  if r.status <> 'approved' then
    raise exception '승인 완료된 작업일보만 수정 요청할 수 있습니다.' using errcode = 'P0001';
  end if;
  if nullif(btrim(coalesce(p_reason, '')), '') is null then
    raise exception '수정 요청 사유를 입력해 주세요.' using errcode = 'P0001';
  end if;
  if exists (select 1 from change_requests where report_id = r.id and status = 'pending') then
    raise exception '이미 처리 대기 중인 수정 요청이 있습니다.' using errcode = 'P0001';
  end if;

  insert into change_requests (report_id, project_id, requester_id, reason)
  values (r.id, r.project_id, auth.uid(), btrim(p_reason))
  returning id into v_id;
  insert into report_reviews (report_id, project_id, actor_id, action, comment)
  values (r.id, r.project_id, auth.uid(), 'change_requested', btrim(p_reason));

  select full_name into v_name from profiles where id = r.author_id;
  perform public.notify_managers(
    r.project_id, 'change_requested', '승인된 작업일보 수정 요청',
    v_name || ' · ' || to_char(r.work_date, 'YYYY-MM-DD'), '/reports/' || r.id
  );
  return v_id;
end $$;

-- 수정 요청 처리. 승인하면 작업일보의 승인이 풀리고(보완 요청 상태), 승인으로 반영됐던 효과를 되돌린다.
--   * 공정: 이 일보에서 온 실적 기록을 지우고 남은 기록으로 실적률을 다시 산출한다.
--   * 업무: 이 일보가 업무 상태를 결정하고 있었다면, 남은 승인 일보 가운데 가장 최근 보고로 되돌린다.
--           (남은 승인 보고가 없으면 업무는 그대로 둔다)
--   * 통합 작업일보: 다시 취합한다. 이미 확정된 날짜면 확정을 풀고 관리자에게 알린다.
create or replace function public.review_change_request(
  p_request uuid, p_approve boolean, p_comment text default null
) returns void
language plpgsql security definer set search_path = public
as $$
declare
  c change_requests;
  r daily_reports;
  it report_items;
  v_task uuid;
  v_tasks uuid[];
  v_progress_changed boolean;
  v_finalized boolean;
  v_finalized_by uuid;
  v_link text;
begin
  select * into c from change_requests where id = p_request for update;
  if c.id is null or not public.is_project_manager(c.project_id) then
    raise exception '수정 요청을 처리할 권한이 없습니다.' using errcode = '42501';
  end if;
  if c.requester_id = auth.uid() then
    raise exception '본인의 수정 요청은 직접 처리할 수 없습니다.' using errcode = '42501';
  end if;
  if p_approve is null then
    raise exception '잘못된 처리 결과입니다.' using errcode = 'P0001';
  end if;
  if c.status <> 'pending' then
    raise exception '이미 처리된 수정 요청입니다.' using errcode = 'P0001';
  end if;
  select * into r from daily_reports where id = c.report_id for update;

  update change_requests
    set status = case when p_approve then 'approved' else 'rejected' end,
        reviewer_id = auth.uid(),
        review_comment = nullif(btrim(coalesce(p_comment, '')), ''),
        reviewed_at = now()
    where id = c.id;
  insert into report_reviews (report_id, project_id, actor_id, action, comment)
  values (c.report_id, c.project_id, auth.uid(),
          case when p_approve then 'change_approved' else 'change_rejected' end,
          nullif(btrim(coalesce(p_comment, '')), ''));

  if p_approve then
    -- 이 일보가 현재 상태를 결정하고 있는 업무 (승인을 풀기 전에 확인한다)
    select coalesce(array_agg(t.task_id order by t.task_id), '{}') into v_tasks
    from (
      select distinct i.task_id from report_items i
      where i.report_id = r.id and i.task_id is not null
    ) t
    where (public.latest_task_report_item(t.task_id)).report_id = r.id;

    update daily_reports set status = 'revision_requested', approved_at = null, approved_by = null
      where id = r.id;

    v_progress_changed := public.sync_report_progress(r.id);

    foreach v_task in array v_tasks loop
      perform 1 from tasks where id = v_task for no key update;
      it := public.latest_task_report_item(v_task);
      if it.id is not null then
        perform public.apply_task_report_item(it);
      end if;
    end loop;

    -- 승인이 풀린 작업일보는 재승인 전까지 통합 작업일보에서 빠진다.
    -- 확정된 통합 작업일보에 취소된 내용이 남지 않도록 확정을 풀고 다시 취합한다.
    select cr.is_finalized, cr.finalized_by into v_finalized, v_finalized_by
    from consolidated_reports cr
    where cr.project_id = r.project_id and cr.report_date = r.work_date
    for update;
    if coalesce(v_finalized, false) then
      update consolidated_reports
        set is_finalized = false, finalized_by = null, finalized_at = null
        where project_id = r.project_id and report_date = r.work_date;
    end if;
    perform public.refresh_consolidated_report(r.project_id, r.work_date);
    if v_progress_changed then
      perform public.refresh_consolidated_progress(r.project_id, r.work_date);
    end if;
    if coalesce(v_finalized, false) then
      v_link := '/consolidated?date=' || to_char(r.work_date, 'YYYY-MM-DD');
      perform public.notify_managers(
        r.project_id, 'consolidated_reopened', '확정된 통합 작업일보가 다시 열렸습니다',
        to_char(r.work_date, 'YYYY-MM-DD') || ' · 작업일보 수정 요청이 승인되어 확정이 해제되었습니다. 확인 후 다시 확정해 주세요.',
        v_link
      );
      -- 확정한 사람이 위 알림 대상(현장관리자 또는 회장/대표이사)에 없었다면 따로 알린다
      if v_finalized_by is not null and not exists (
        select 1 from notifications n
        where n.user_id = v_finalized_by and n.type = 'consolidated_reopened'
          and n.link = v_link and n.created_at = now()
      ) then
        perform public.notify(
          v_finalized_by, r.project_id, 'consolidated_reopened', '확정된 통합 작업일보가 다시 열렸습니다',
          to_char(r.work_date, 'YYYY-MM-DD') || ' · 작업일보 수정 요청이 승인되어 확정이 해제되었습니다. 확인 후 다시 확정해 주세요.',
          v_link
        );
      end if;
    end if;
  end if;

  perform public.notify(
    c.requester_id, c.project_id,
    case when p_approve then 'change_approved' else 'change_rejected' end,
    case when p_approve then '수정 요청이 승인되었습니다' else '수정 요청이 반려되었습니다' end,
    to_char(r.work_date, 'YYYY-MM-DD') || ' 작업일보', '/reports/' || c.report_id
  );
end $$;

-- 작업일보와 작업내역을 한 번에(한 트랜잭션으로) 저장한다.
-- 호출자 권한으로 실행되므로 RLS 와 보호 트리거가 그대로 적용된다.
-- p_data: { work_date, start_time, end_time, break_minutes, notes, support_request, next_day_plan,
--           items: [{ id?, process_id, task_id, content, result, quantity, unit, status, task_progress, process_progress }] }
create or replace function public.save_report(p_project uuid, p_report uuid, p_data jsonb) returns uuid
language plpgsql set search_path = public
as $$
declare
  v_id uuid;
  v_item jsonb;
  v_item_id uuid;
  v_index integer := 0;
  v_keep uuid[] := '{}';
begin
  if p_report is null then
    insert into daily_reports (
      project_id, author_id, work_date, start_time, end_time, break_minutes, notes, support_request, next_day_plan
    ) values (
      p_project, auth.uid(),
      (p_data ->> 'work_date')::date, (p_data ->> 'start_time')::time, (p_data ->> 'end_time')::time,
      (p_data ->> 'break_minutes')::integer,
      nullif(btrim(p_data ->> 'notes'), ''), nullif(btrim(p_data ->> 'support_request'), ''),
      nullif(btrim(p_data ->> 'next_day_plan'), '')
    ) returning id into v_id;
  else
    update daily_reports set
      work_date = (p_data ->> 'work_date')::date,
      start_time = (p_data ->> 'start_time')::time,
      end_time = (p_data ->> 'end_time')::time,
      break_minutes = (p_data ->> 'break_minutes')::integer,
      notes = nullif(btrim(p_data ->> 'notes'), ''),
      support_request = nullif(btrim(p_data ->> 'support_request'), ''),
      next_day_plan = nullif(btrim(p_data ->> 'next_day_plan'), '')
    where id = p_report and author_id = auth.uid()
    returning id into v_id;
    if v_id is null then
      raise exception '수정할 수 없는 작업일보입니다. 이미 제출되었거나 권한이 없습니다.' using errcode = '42501';
    end if;
  end if;

  for v_item in select * from jsonb_array_elements(coalesce(p_data -> 'items', '[]'::jsonb)) loop
    if nullif(v_item ->> 'id', '') is not null then
      update report_items set
        process_id = nullif(v_item ->> 'process_id', '')::uuid,
        task_id = nullif(v_item ->> 'task_id', '')::uuid,
        sort_order = v_index,
        content = v_item ->> 'content',
        result = nullif(btrim(v_item ->> 'result'), ''),
        quantity = nullif(v_item ->> 'quantity', '')::numeric,
        unit = nullif(btrim(v_item ->> 'unit'), ''),
        status = v_item ->> 'status',
        task_progress = nullif(v_item ->> 'task_progress', '')::integer,
        process_progress = nullif(v_item ->> 'process_progress', '')::numeric
      where id = (v_item ->> 'id')::uuid and report_id = v_id
      returning id into v_item_id;
      if v_item_id is null then
        raise exception '작업내역을 찾을 수 없습니다. 화면을 새로 고친 뒤 다시 시도해 주세요.' using errcode = 'P0001';
      end if;
    else
      insert into report_items (
        report_id, project_id, process_id, task_id, sort_order, content, result, quantity, unit,
        status, task_progress, process_progress
      ) values (
        v_id, p_project,
        nullif(v_item ->> 'process_id', '')::uuid, nullif(v_item ->> 'task_id', '')::uuid, v_index,
        v_item ->> 'content', nullif(btrim(v_item ->> 'result'), ''),
        nullif(v_item ->> 'quantity', '')::numeric, nullif(btrim(v_item ->> 'unit'), ''),
        v_item ->> 'status',
        nullif(v_item ->> 'task_progress', '')::integer, nullif(v_item ->> 'process_progress', '')::numeric
      ) returning id into v_item_id;
    end if;
    v_keep := v_keep || v_item_id;
    v_index := v_index + 1;
  end loop;

  delete from report_items where report_id = v_id and not (id = any (v_keep));
  return v_id;
end $$;

-- 담당자가 본인 업무의 진행상태를 갱신한다
create or replace function public.update_my_task(p_task uuid, p_status text, p_progress integer)
returns void
language plpgsql security definer set search_path = public
as $$
declare
  t tasks;
begin
  select * into t from tasks where id = p_task for update;
  if t.id is null or t.assignee_id <> auth.uid() or not public.is_project_member(t.project_id) then
    raise exception '본인에게 배정된 업무만 변경할 수 있습니다.' using errcode = '42501';
  end if;
  update tasks set status = p_status, progress = p_progress where id = p_task;
end $$;

-- ---------------------------------------------------------------------------
-- 작업일보 제출 현황 (해당 일자, 현장관리자·현장팀 기준)
-- ---------------------------------------------------------------------------
create or replace function public.submission_status(p_project uuid, p_date date)
returns table (
  user_id uuid, full_name text, company text, role text, report_id uuid, status text
)
language plpgsql stable security definer set search_path = public
as $$
begin
  if not public.is_internal_member(p_project) then
    raise exception '제출 현황을 조회할 권한이 없습니다.' using errcode = '42501';
  end if;
  return query
    select pm.user_id, p.full_name, p.company, pm.role, r.id, r.status
    from project_members pm
    join profiles p on p.id = pm.user_id and p.is_active
    left join daily_reports r
      on r.project_id = pm.project_id and r.author_id = pm.user_id and r.work_date = p_date
    where pm.project_id = p_project and pm.role in ('site_manager', 'site_worker')
    order by p.full_name;
end $$;

-- 미제출자에게 작업일보 제출 알림을 보낸다 (관리자 전용).
-- 대상: 해당 일자에 제출·승인된 작업일보가 없는 활성 현장관리자·현장팀 (호출자 본인 제외).
-- 반환값: 알림을 보낸 인원 수.
create or replace function public.remind_unsubmitted(p_project uuid, p_date date) returns integer
language plpgsql security definer set search_path = public
as $$
declare
  v_user uuid;
  v_count integer := 0;
begin
  if p_project is null or not public.is_project_manager(p_project) then
    raise exception '제출 알림은 관리자만 보낼 수 있습니다.' using errcode = '42501';
  end if;
  if p_date is null then
    raise exception '날짜를 선택해 주세요.' using errcode = 'P0001';
  end if;
  if p_date > public.kst_today() then
    raise exception '미래 날짜에는 제출 알림을 보낼 수 없습니다.' using errcode = 'P0001';
  end if;
  for v_user in
    select pm.user_id
    from project_members pm
    join profiles p on p.id = pm.user_id and p.is_active
    where pm.project_id = p_project
      and pm.role in ('site_manager', 'site_worker')
      and pm.user_id is distinct from auth.uid()
      and not exists (
        select 1 from daily_reports r
        where r.project_id = pm.project_id and r.author_id = pm.user_id
          and r.work_date = p_date and r.status in ('submitted', 'approved')
      )
      -- 같은 날짜의 알림을 아직 읽지 않은 사람에게는 다시 보내지 않는다
      and not exists (
        select 1 from notifications n
        where n.user_id = pm.user_id and n.type = 'report_reminder' and not n.is_read
          and n.link = '/reports/new?date=' || to_char(p_date, 'YYYY-MM-DD')
      )
  loop
    perform public.notify(
      v_user, p_project, 'report_reminder', '작업일보를 제출해 주세요',
      to_char(p_date, 'YYYY-MM-DD') || ' 작업일보가 아직 제출되지 않았습니다.',
      '/reports/new?date=' || to_char(p_date, 'YYYY-MM-DD')
    );
    v_count := v_count + 1;
  end loop;
  return v_count;
end $$;

-- ---------------------------------------------------------------------------
-- 계정 관리 (호출자 세션으로 실행되어 변경 이력에 실제 처리자가 남는다)
-- ---------------------------------------------------------------------------
-- 프로필 수정. 권한은 can_manage_account 로 판단한다.
create or replace function public.manager_update_profile(
  p_target uuid, p_full_name text, p_phone text, p_company text, p_position text
) returns void
language plpgsql security definer set search_path = public
as $$
begin
  if auth.uid() is null or not public.can_manage_account(p_target) then
    raise exception '이 계정을 수정할 권한이 없습니다.' using errcode = '42501';
  end if;
  if nullif(btrim(coalesce(p_full_name, '')), '') is null then
    raise exception '이름을 입력해 주세요.' using errcode = 'P0001';
  end if;
  update profiles
    set full_name = btrim(p_full_name),
        phone = nullif(btrim(coalesce(p_phone, '')), ''),
        company = nullif(btrim(coalesce(p_company, '')), ''),
        position = nullif(btrim(coalesce(p_position, '')), '')
    where id = p_target;
end $$;

-- 계정 활성/비활성 전환. 본인 계정은 대상이 될 수 없다.
create or replace function public.manager_set_active(p_target uuid, p_active boolean) returns void
language plpgsql security definer set search_path = public
as $$
begin
  if auth.uid() is null or not public.can_manage_account(p_target) then
    raise exception '이 계정을 관리할 권한이 없습니다.' using errcode = '42501';
  end if;
  if p_target = auth.uid() then
    raise exception '본인 계정의 활성 여부는 변경할 수 없습니다.' using errcode = '42501';
  end if;
  if p_active is null then
    raise exception '잘못된 요청입니다.' using errcode = 'P0001';
  end if;
  update profiles set is_active = p_active where id = p_target;
end $$;

-- 계정 생성·비밀번호 초기화를 변경 이력에 남기고, 대상이 다음 로그인 때 비밀번호를 바꾸게 한다.
-- 실제 생성·초기화는 서버가 인증 서버(auth)에 요청하므로 DB 트리거로는 기록할 수 없어 따로 기록한다.
-- p_event: 'created' | 'password_reset'
create or replace function public.record_account_event(p_target uuid, p_event text) returns void
language plpgsql security definer set search_path = public
as $$
declare
  v_project uuid;
begin
  if auth.uid() is null or not public.can_manage_account(p_target) then
    raise exception '이 계정을 관리할 권한이 없습니다.' using errcode = '42501';
  end if;
  if p_event is null or p_event not in ('created', 'password_reset') then
    raise exception '잘못된 계정 이벤트입니다.' using errcode = 'P0001';
  end if;
  -- 대상이 한 사업장에만 속해 있으면 그 사업장의 현장관리자도 이력에서 볼 수 있게 한다
  select case when count(*) = 1 then (array_agg(pm.project_id))[1] end into v_project
  from project_members pm where pm.user_id = p_target;

  insert into audit_logs (project_id, table_name, record_id, action, actor_id, new_data, changed_fields)
  values (v_project, 'accounts', p_target, 'UPDATE', auth.uid(),
          jsonb_build_object('event', p_event), array['event']);
  update profiles set must_change_password = true where id = p_target;
end $$;

-- 본인이 비밀번호를 바꾼 뒤 호출한다: 비밀번호 변경 필요 표시를 지운다.
create or replace function public.password_changed() returns void
language plpgsql security definer set search_path = public
as $$
begin
  if auth.uid() is null then
    raise exception '로그인이 필요합니다.' using errcode = '42501';
  end if;
  update profiles set must_change_password = false
    where id = auth.uid() and must_change_password;
end $$;

-- ---------------------------------------------------------------------------
-- 실행 권한
-- ---------------------------------------------------------------------------
-- 모든 함수의 실행 권한을 거둔 뒤, 로그인 사용자가 호출해도 되는 함수만 명시적으로 허용한다.
-- 여기에 없는 함수(알림 발송, 취합, 실적 재산출, 트리거 함수 등)는 업무 함수 안에서만 쓰인다.
-- 트리거 함수는 실행 권한 없이도 트리거로 동작한다.
revoke execute on all functions in schema public from public, anon, authenticated;
grant execute on all functions in schema public to service_role;

grant execute on function
  -- RLS 정책·뷰에서 쓰는 판별 함수
  public.kst_today(),
  public.is_executive(),
  public.is_active_user(),
  public.project_role(uuid),
  public.is_project_member(uuid),
  public.is_project_manager(uuid),
  public.is_internal_member(uuid),
  public.my_project_ids(text[]),
  public.visible_profile_ids(),
  public.shares_project_with(uuid),
  public.can_edit_report(uuid),
  public.can_upload_report_photo(uuid),
  public.can_manage_account(uuid),
  -- 조회
  public.planned_progress(date, date, date),
  public.latest_progress_log(uuid, date),
  public.process_progress_at(uuid, date),
  public.project_progress(uuid, date),
  public.submission_status(uuid, date),
  -- 업무 함수(RPC)
  public.save_report(uuid, uuid, jsonb),
  public.submit_report(uuid),
  public.review_report(uuid, text, text),
  public.request_report_change(uuid, text),
  public.review_change_request(uuid, boolean, text),
  public.save_consolidated_report(uuid, date, text, text, boolean),
  public.update_my_task(uuid, text, integer),
  public.remind_unsubmitted(uuid, date),
  public.manager_update_profile(uuid, text, text, text, text),
  public.manager_set_active(uuid, boolean),
  public.record_account_event(uuid, text),
  public.password_changed()
to authenticated;

-- 이후 마이그레이션에서 만드는 함수·테이블이 자동으로 열리지 않게 한다.
--   * PostgreSQL 은 새 함수의 실행 권한을 PUBLIC 에 기본 부여한다. 이 기본값은 스키마 단위로는
--     거둘 수 없으므로 (IN SCHEMA 없이) 마이그레이션 실행 역할의 전역 기본값에서 거둔다.
--   * Supabase 는 public 스키마의 새 객체에 anon/authenticated 권한을 기본 부여한다. 이것도 거둔다.
-- 따라서 새 함수·테이블에는 필요한 역할에 대한 grant 를 반드시 명시해야 한다.
-- (마이그레이션은 항상 같은 역할로 실행한다. Supabase 에서는 postgres)
alter default privileges revoke execute on functions from public;
alter default privileges in schema public revoke execute on functions from anon, authenticated;
alter default privileges in schema public revoke all on tables from anon, authenticated;
alter default privileges in schema public revoke all on sequences from anon;
