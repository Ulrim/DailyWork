"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { toMessage } from "@/lib/errors";
import { getSession, type SessionContext } from "@/lib/session";
import { createAdminClient } from "@/lib/supabase/admin";
import { ConfigError } from "@/lib/supabase/env";
import type { ActionResult } from "@/lib/types";
import { firstIssue, passwordSchema, userCreateSchema, userUpdateSchema, uuidSchema } from "@/lib/validation";

const DENIED = "이 작업을 수행할 권한이 없습니다.";
const NOT_MANAGEABLE =
  "이 계정은 여기서 관리할 수 없습니다. 다른 사업장에도 소속된 계정·현장관리자 계정의 정보 수정, 비밀번호 초기화, 사용 중지는 회장·대표이사에게 요청해 주세요.";
const CONFIG_ERROR = "서버 설정 오류로 계정 작업을 처리할 수 없습니다. 시스템 관리자에게 문의해 주세요. (서버 키 미설정)";
const NOT_ADDABLE =
  "추가할 수 없는 계정입니다. 이메일을 다시 확인해 주세요. 계정이 없으면 '계정 만들기'로 등록하고, 다른 사업장 소속 계정이면 회장·대표이사에게 요청해 주세요.";
const GLOBAL_ROLES = ["chairman", "ceo"] as const;
const projectRoleSchema = z.enum(["site_manager", "site_worker", "partner"]);
/** 사용 중지 계정의 로그인·토큰 갱신을 인증 서버에서 막는 기간 (약 100년) */
const BAN_FOREVER = "876000h";

type AdminClient = ReturnType<typeof createAdminClient>;

/** 요청자가 관리자(회장·대표이사·현재 사업장의 현장관리자)인지 서버에서 다시 확인한다. */
async function requireCaller(): Promise<SessionContext | null> {
  const session = await getSession();
  return session.isManager ? session : null;
}

/**
 * 서버 권한(service_role) 클라이언트. 인증 계정 생성·삭제, 비밀번호·로그인 차단 변경, 이메일로 계정 찾기에만 쓴다.
 * 프로필·역할 변경은 요청자 세션(RLS·DB 함수)으로 수행해 변경 이력에 작업자가 남게 한다.
 * 서버 키가 없으면 null 을 돌려준다 (호출부에서 안내 메시지로 바꾼다).
 */
function adminClient(): AdminClient | null {
  try {
    return createAdminClient();
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error;
    console.error("[설정 오류]", error.message);
    return null;
  }
}

/**
 * 대상 계정을 관리(정보 수정·사용 중지·비밀번호 초기화)할 수 있는지 DB 에 묻는다.
 * 규칙은 DB 함수 can_manage_account 한 곳에만 있다: 회장·대표이사는 모든 계정,
 * 현장관리자는 자기 사업장의 현장팀·협력업체 중 전사 역할이 없고 다른 사업장 소속이 없는 계정만.
 * 요청자 세션으로 호출하므로 auth.uid() 기준으로 판단된다.
 */
async function canManage(session: SessionContext, targetId: string): Promise<boolean> {
  const { data, error } = await session.supabase.rpc("can_manage_account", { p_target: targetId });
  if (error) {
    console.error("[계정 권한 확인 오류]", error.code, error.message);
    return false;
  }
  return data === true;
}

function refresh() {
  revalidatePath("/admin/users");
  revalidatePath("/history");
}

export async function createUser(input: unknown): Promise<ActionResult> {
  const session = await requireCaller();
  if (!session) return { ok: false, error: DENIED };
  const parsed = userCreateSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: firstIssue(parsed.error) };
  const { email, password, role, full_name, phone, company, position } = parsed.data;

  const isGlobal = (GLOBAL_ROLES as readonly string[]).includes(role);
  // 회장·대표이사·현장관리자 계정은 회장/대표이사만 만들 수 있다
  if ((isGlobal || role === "site_manager") && !session.isExecutive) {
    return { ok: false, error: "현장관리자는 현장팀·협력업체 계정만 만들 수 있습니다." };
  }
  if (!isGlobal && !session.project) return { ok: false, error: "먼저 사업장을 등록하고 선택해 주세요." };

  const admin = adminClient();
  if (!admin) return { ok: false, error: CONFIG_ERROR };
  const { data: created, error: createError } = await admin.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
    user_metadata: { full_name, phone, company, position },
    // 발급자를 남긴다. 현장관리자는 본인이 발급한 계정만 자기 사업장에 등록할 수 있다 (DB 트리거가 확인).
    app_metadata: { created_by: session.userId },
  });
  if (createError || !created?.user) {
    const message = createError?.message ?? "";
    if (/already|registered|exists|duplicate/i.test(message)) return { ok: false, error: "이미 등록된 이메일입니다." };
    if (/password/i.test(message)) return { ok: false, error: "사용할 수 없는 비밀번호입니다. 더 복잡한 비밀번호를 입력해 주세요." };
    console.error("[계정 생성 오류]", message);
    return { ok: false, error: "계정을 만들지 못했습니다. 잠시 후 다시 시도해 주세요." };
  }
  const newId = created.user.id;
  // 발급자를 프로필에 남긴다 (인증 서버가 app_metadata 를 계정 생성 뒤에 채우는 경우가 있어 직접 기록한다).
  // 이 값은 서버 권한으로만 쓸 수 있고, 현장관리자의 구성원 등록을 DB 트리거가 이 값으로 검증한다.
  const { error: issuerError } = await admin.from("profiles").update({ created_by: session.userId }).eq("id", newId);
  if (issuerError) {
    await admin.auth.admin.deleteUser(newId);
    console.error("[계정 생성 오류] 발급자 기록 실패", issuerError.message);
    return { ok: false, error: "계정을 만들지 못했습니다. 잠시 후 다시 시도해 주세요." };
  }

  // 역할 부여는 요청자 본인의 세션으로 수행해 DB(RLS)도 같은 규칙을 검증하게 한다
  let failure: string | null = null;
  if (isGlobal) {
    const { data, error } = await session.supabase.from("profiles").update({ global_role: role }).eq("id", newId).select("id");
    if (error) failure = toMessage(error);
    else if (!data?.length) failure = DENIED;
  } else {
    const { error } = await session.supabase
      .from("project_members")
      .insert({ project_id: session.project!.id, user_id: newId, role });
    if (error) failure = toMessage(error);
  }
  // 발급 이력을 남기고, 첫 로그인 때 비밀번호를 바꾸도록 표시한다 (요청자 세션: 이력에 작업자가 남는다)
  if (!failure) {
    const { error } = await session.supabase.rpc("record_account_event", { p_target: newId, p_event: "created" });
    if (error) failure = toMessage(error);
  }
  if (failure) {
    // 역할·이력 없는 계정이 남지 않게 되돌린다
    const { error } = await admin.auth.admin.deleteUser(newId);
    if (error) console.error("[계정 생성 되돌리기 오류]", newId, error.message);
    return { ok: false, error: failure };
  }
  refresh();
  return { ok: true };
}

export async function updateUser(targetId: string, input: unknown): Promise<ActionResult> {
  const session = await requireCaller();
  if (!session || !uuidSchema.safeParse(targetId).success) return { ok: false, error: DENIED };
  const parsed = userUpdateSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: firstIssue(parsed.error) };

  // DB 함수가 권한(can_manage_account)을 확인하고 요청자를 작업자로 기록하며 수정한다. 서버 권한은 쓰지 않는다.
  const { error } = await session.supabase.rpc("manager_update_profile", {
    p_target: targetId,
    p_full_name: parsed.data.full_name,
    p_phone: parsed.data.phone,
    p_company: parsed.data.company,
    p_position: parsed.data.position,
  });
  if (error) return { ok: false, error: toMessage(error) };
  refresh();
  return { ok: true };
}

export async function setUserActive(targetId: string, active: boolean): Promise<ActionResult> {
  const session = await requireCaller();
  if (!session || !uuidSchema.safeParse(targetId).success || typeof active !== "boolean") return { ok: false, error: DENIED };
  if (targetId === session.userId) return { ok: false, error: "본인 계정은 사용 중지할 수 없습니다." };
  const admin = adminClient();
  if (!admin) return { ok: false, error: CONFIG_ERROR };

  // 1) 프로필 상태 변경: DB 함수가 권한을 확인하고 요청자를 작업자로 기록한다.
  //    is_active 가 false 가 되는 즉시 RLS 가 이 계정의 업무 데이터 접근을 모두 막는다.
  const { error } = await session.supabase.rpc("manager_set_active", { p_target: targetId, p_active: active });
  if (error) return { ok: false, error: toMessage(error) };

  // 2) 인증 서버 차단: 사용 중지 계정은 로그인과 토큰 갱신이 거부되어, 남아 있는 세션도 토큰 만료와 함께 끝난다.
  //    (위 DB 함수가 성공했으므로 요청자의 권한은 이미 확인되었다.)
  const { error: banError } = await admin.auth.admin.updateUserById(targetId, { ban_duration: active ? "none" : BAN_FOREVER });
  if (banError) {
    console.error("[로그인 차단 변경 오류]", targetId, banError.message);
    if (active) {
      // 로그인 차단을 풀지 못했으면 프로필도 중지 상태로 되돌려, 다시 '사용 재개'를 누를 수 있게 한다
      const { error: revertError } = await session.supabase.rpc("manager_set_active", { p_target: targetId, p_active: false });
      if (revertError) console.error("[계정 상태 되돌리기 오류]", targetId, revertError.message);
      refresh();
      return { ok: false, error: "계정 사용을 재개하지 못했습니다. 잠시 후 다시 시도해 주세요." };
    }
    refresh();
    return {
      ok: false,
      error: "계정은 사용 중지했지만 기존 로그인 세션을 차단하지 못했습니다. '사용 재개' 후 다시 '사용 중지'해 주세요.",
    };
  }
  refresh();
  return { ok: true };
}

export async function resetUserPassword(targetId: string, password: string): Promise<ActionResult> {
  const session = await requireCaller();
  if (!session || !uuidSchema.safeParse(targetId).success) return { ok: false, error: DENIED };
  const parsed = passwordSchema.safeParse(password);
  if (!parsed.success) return { ok: false, error: firstIssue(parsed.error) };
  if (targetId === session.userId) return { ok: false, error: "본인 비밀번호는 '내 계정'에서 변경해 주세요." };
  if (!(await canManage(session, targetId))) return { ok: false, error: session.isExecutive ? DENIED : NOT_MANAGEABLE };
  const admin = adminClient();
  if (!admin) return { ok: false, error: CONFIG_ERROR };

  // 관리자 권한으로 비밀번호를 바꾸면 인증 서버(GoTrue)가 그 계정의 모든 세션과 갱신 토큰을 함께 폐기한다.
  // 이후 앱 요청은 getSession() 의 getUser 확인에서 바로 로그인 화면으로 돌아간다.
  // (supabase-js 의 auth.admin.signOut 은 대상 사용자의 토큰이 있어야 해서 여기서는 쓸 수 없다.)
  const { error } = await admin.auth.admin.updateUserById(targetId, { password: parsed.data });
  if (error) {
    console.error("[비밀번호 초기화 오류]", error.message);
    return { ok: false, error: "비밀번호를 변경하지 못했습니다. 더 복잡한 비밀번호로 다시 시도해 주세요." };
  }
  // 초기화 이력을 남기고(작업자 = 요청자), 다음 로그인 때 비밀번호를 바꾸도록 표시한다
  const { error: recordError } = await session.supabase.rpc("record_account_event", { p_target: targetId, p_event: "password_reset" });
  if (recordError) {
    console.error("[비밀번호 초기화 이력 오류]", session.userId, targetId, recordError.code, recordError.message);
    return {
      ok: false,
      error: "비밀번호는 변경되었지만 변경 이력을 기록하지 못했습니다. 같은 비밀번호로 한 번 더 초기화해 주세요.",
    };
  }
  refresh();
  return { ok: true };
}

/** 전사 역할(회장·대표이사) 지정/해제. 회장·대표이사만 가능하며 본인 역할은 바꿀 수 없다. */
export async function setGlobalRole(targetId: string, role: string | null): Promise<ActionResult> {
  const session = await requireCaller();
  if (!session?.isExecutive || !uuidSchema.safeParse(targetId).success) return { ok: false, error: DENIED };
  const parsed = z.enum(GLOBAL_ROLES).nullable().safeParse(role || null);
  if (!parsed.success) return { ok: false, error: "잘못된 역할입니다." };
  if (targetId === session.userId) return { ok: false, error: "본인의 전사 역할은 변경할 수 없습니다." };

  const { data, error } = await session.supabase.from("profiles").update({ global_role: parsed.data }).eq("id", targetId).select("id");
  if (error) return { ok: false, error: toMessage(error) };
  if (!data?.length) return { ok: false, error: DENIED };
  refresh();
  return { ok: true };
}

/** 현재 사업장에서의 역할 지정. role 이 null 이면 사업장에서 제외한다. */
export async function setProjectRole(targetId: string, role: string | null): Promise<ActionResult> {
  const session = await requireCaller();
  if (!session || !uuidSchema.safeParse(targetId).success) return { ok: false, error: DENIED };
  if (!session.project) return { ok: false, error: "먼저 사업장을 등록하고 선택해 주세요." };
  const parsed = projectRoleSchema.nullable().safeParse(role || null);
  if (!parsed.success) return { ok: false, error: "잘못된 역할입니다." };
  if (targetId === session.userId) return { ok: false, error: "본인의 역할은 변경할 수 없습니다." };
  if (parsed.data === "site_manager" && !session.isExecutive) {
    return { ok: false, error: "현장관리자 지정은 회장·대표이사만 할 수 있습니다." };
  }

  const { supabase, project } = session;
  const { data: target } = await supabase.from("profiles").select("global_role").eq("id", targetId).maybeSingle();
  if (!target) return { ok: false, error: DENIED };
  if (target.global_role && parsed.data) {
    return { ok: false, error: "회장·대표이사는 모든 사업장에 접근하므로 사업장 역할을 지정할 필요가 없습니다." };
  }
  const { data: existing } = await supabase
    .from("project_members")
    .select("role")
    .eq("project_id", project.id)
    .eq("user_id", targetId)
    .maybeSingle();

  // 아래 쓰기는 요청자 세션으로 수행한다. 현장관리자 관련 변경은 RLS 가 회장·대표이사에게만 허용한다.
  if (parsed.data === null) {
    if (!existing) return { ok: true };
    const { data, error } = await supabase
      .from("project_members").delete().eq("project_id", project.id).eq("user_id", targetId).select("user_id");
    if (error) return { ok: false, error: toMessage(error) };
    if (!data?.length) return { ok: false, error: DENIED };
  } else if (existing) {
    const { data, error } = await supabase
      .from("project_members").update({ role: parsed.data }).eq("project_id", project.id).eq("user_id", targetId).select("user_id");
    if (error) return { ok: false, error: toMessage(error) };
    if (!data?.length) return { ok: false, error: DENIED };
  } else {
    const { error } = await supabase.from("project_members").insert({ project_id: project.id, user_id: targetId, role: parsed.data });
    if (error) return { ok: false, error: toMessage(error) };
  }
  refresh();
  return { ok: true };
}

/** 이미 계정이 있는 사용자를 이메일로 찾아 현재 사업장에 추가한다 (현장팀·협력업체). */
export async function addMemberByEmail(email: string, role: string): Promise<ActionResult> {
  const session = await requireCaller();
  if (!session) return { ok: false, error: DENIED };
  if (!session.project) return { ok: false, error: "먼저 사업장을 등록하고 선택해 주세요." };
  const parsed = z
    .object({ email: z.string().trim().toLowerCase().email("이메일 형식이 올바르지 않습니다."), role: projectRoleSchema })
    .safeParse({ email, role });
  if (!parsed.success) return { ok: false, error: firstIssue(parsed.error) };
  if (!session.isExecutive) {
    return { ok: false, error: "기존 계정을 사업장에 추가하는 것은 회장·대표이사만 할 수 있습니다." };
  }

  // 다른 사업장 소속 계정은 요청자에게 보이지 않을 수 있어 서버 권한으로 찾는다 (권한 확인 후).
  // 현장관리자에게는 계정이 없는 경우와 추가할 수 없는 경우(사용 중지·경영진·다른 사업장 소속)를
  // 같은 문구로 안내해, 이메일로 전사 계정의 존재·상태를 알아낼 수 없게 한다.
  const generic = !session.isExecutive;
  const admin = adminClient();
  if (!admin) return { ok: false, error: CONFIG_ERROR };
  const { data: target, error: lookupError } = await admin
    .from("profiles")
    .select("id, is_active, global_role")
    .eq("email", parsed.data.email)
    .maybeSingle();
  if (lookupError) {
    console.error("[계정 조회 오류]", lookupError.code, lookupError.message);
    return { ok: false, error: "계정을 확인하지 못했습니다. 잠시 후 다시 시도해 주세요." };
  }
  if (!target) return { ok: false, error: generic ? NOT_ADDABLE : "해당 이메일의 계정이 없습니다. '계정 만들기'로 새 계정을 등록해 주세요." };
  if (!target.is_active) return { ok: false, error: generic ? NOT_ADDABLE : "사용이 중지된 계정입니다." };
  if (target.global_role) return { ok: false, error: generic ? NOT_ADDABLE : "회장·대표이사는 사업장에 추가할 필요가 없습니다." };

  // 추가는 요청자 세션으로 수행한다. 현장관리자가 다른 사업장 소속 계정을 끌어오는 것은 DB 가 거부한다.
  const { error } = await session.supabase
    .from("project_members")
    .insert({ project_id: session.project.id, user_id: target.id, role: parsed.data.role });
  if (error) {
    // 이미 이 사업장 구성원인 계정은 요청자도 목록에서 볼 수 있으므로 그대로 알려 준다
    if (error.code === "23505") return { ok: false, error: "이미 이 사업장에 소속된 계정입니다." };
    if (!generic) return { ok: false, error: toMessage(error) };
    if (error.code !== "42501") console.error("[구성원 추가 오류]", error.code, error.message);
    return { ok: false, error: NOT_ADDABLE };
  }
  refresh();
  return { ok: true };
}
