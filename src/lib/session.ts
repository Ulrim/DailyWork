import "server-only";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { cache } from "react";
import { PROJECT_COOKIE } from "./constants";
import { ACCOUNT_PATH, PATHNAME_HEADER } from "./supabase/request";
import { createClient } from "./supabase/server";
import type { AppRole, Profile, Project, ProjectMember } from "./types";

/** 세션에 실리는 프로필. 임시 비밀번호 상태(must_change_password)를 함께 가진다. */
export type SessionProfile = Profile & { must_change_password?: boolean };

export interface SessionContext {
  supabase: Awaited<ReturnType<typeof createClient>>;
  userId: string;
  profile: SessionProfile;
  projects: Project[];
  /** 현재 선택된 사업장. 소속 사업장이 없으면 null. */
  project: Project | null;
  role: AppRole | null;
  isExecutive: boolean;
  /** 회장·대표이사·현장관리자 */
  isManager: boolean;
  /** 협력업체를 제외한 내부 구성원 */
  isInternal: boolean;
}

/**
 * 로그인 사용자와 현재 사업장·역할을 구한다. 요청당 한 번만 조회한다.
 * 여기서 구한 역할은 화면 구성용이며, 데이터 접근은 DB(RLS)가 다시 검증한다.
 *
 * 임시 비밀번호(관리자가 발급·초기화한 비밀번호)를 쓰는 계정은 '내 계정' 화면으로 보낸다.
 * 레이아웃과 모든 화면·서버 액션이 이 함수를 거치므로 여기 한 곳에서 처리하고,
 * 현재 경로는 proxy 가 넣어 주는 헤더로 판별한다 ('내 계정' 화면과 거기서 보낸 서버 액션,
 * 그리고 getSession 을 쓰지 않는 로그아웃은 그대로 동작하므로 무한 이동이 생기지 않는다).
 * 이 이동은 사용자 안내를 위한 장치이며 보안 경계가 아니다. 권한은 언제나 DB(RLS)가 판단한다.
 */
export const getSession = cache(async (): Promise<SessionContext> => {
  const supabase = await createClient();
  // 토큰을 인증 서버에서 직접 확인한다 (세션 폐기·비밀번호 초기화가 즉시 반영된다)
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login");

  const [{ data: profile }, { data: projects }, { data: memberships }] = await Promise.all([
    supabase.from("profiles").select("*").eq("id", user.id).maybeSingle<SessionProfile>(),
    supabase.from("projects").select("*").order("name").returns<Project[]>(),
    supabase.from("project_members").select("project_id, user_id, role").eq("user_id", user.id).returns<ProjectMember[]>(),
  ]);
  if (!profile || !profile.is_active) {
    await supabase.auth.signOut();
    redirect("/login?reason=inactive");
  }
  if (profile.must_change_password) {
    const pathname = (await headers()).get(PATHNAME_HEADER);
    if (pathname !== ACCOUNT_PATH) redirect(`${ACCOUNT_PATH}?required=1`);
  }

  const list = projects ?? [];
  const selected = (await cookies()).get(PROJECT_COOKIE)?.value;
  const project = list.find((p) => p.id === selected) ?? list[0] ?? null;
  const isExecutive = profile.global_role !== null;
  const role: AppRole | null = isExecutive
    ? "executive"
    : (memberships?.find((m) => m.project_id === project?.id)?.role ?? null);

  return {
    supabase,
    userId: user.id,
    profile,
    projects: list,
    project,
    role,
    isExecutive,
    isManager: role === "executive" || role === "site_manager",
    isInternal: role !== null && role !== "partner",
  };
});

/** 사업장이 반드시 필요한 화면에서 사용한다. */
export async function requireProject() {
  const session = await getSession();
  if (!session.project || !session.role) redirect("/no-project");
  return session as SessionContext & { project: Project; role: AppRole };
}

export async function requireManager() {
  const session = await requireProject();
  if (!session.isManager) redirect("/dashboard");
  return session;
}

export async function requireInternal() {
  const session = await requireProject();
  if (!session.isInternal) redirect("/dashboard");
  return session;
}
