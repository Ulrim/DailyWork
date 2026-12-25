import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { UserManager, type UserRow } from "@/components/admin/user-manager";
import { PageHeader } from "@/components/ui/misc";
import { getSession } from "@/lib/session";
import { createAdminClient } from "@/lib/supabase/admin";
import type { Profile, ProjectMember } from "@/lib/types";

/**
 * 계정별 최근 로그인 시각 (회장·대표이사 화면 전용). 인증 서버의 정보라 서버 권한으로 읽는다.
 * 부가 정보이므로 실패하면 표시하지 않는다.
 */
async function lastSignIns(): Promise<Map<string, string | null> | null> {
  try {
    const { data, error } = await createAdminClient().auth.admin.listUsers({ page: 1, perPage: 1000 });
    if (error) throw error;
    return new Map(data.users.map((u) => [u.id, u.last_sign_in_at ?? null]));
  } catch (error) {
    console.error("[최근 로그인 조회 오류]", error instanceof Error ? error.message : error);
    return null;
  }
}

export const metadata: Metadata = { title: "계정 관리" };

export default async function UsersPage() {
  const session = await getSession();
  if (!session.isManager) redirect("/dashboard");
  const { supabase, project, isExecutive } = session;

  const { data: members } = project
    ? await supabase.from("project_members").select("project_id, user_id, role").eq("project_id", project.id).returns<ProjectMember[]>()
    : { data: [] as ProjectMember[] };
  const roleOf = new Map((members ?? []).map((m) => [m.user_id, m.role]));

  // 회장·대표이사는 전체 계정, 현장관리자는 현재 사업장 구성원만 본다 (RLS 도 같은 범위로 제한한다)
  let query = supabase.from("profiles").select("*").order("full_name");
  if (!isExecutive) query = query.in("id", [...roleOf.keys()]);
  const [{ data: profiles }, signIns] = await Promise.all([
    query.returns<(Profile & { must_change_password?: boolean })[]>(),
    isExecutive ? lastSignIns() : null,
  ]);

  const users: UserRow[] = (profiles ?? [])
    .filter((p) => isExecutive || roleOf.has(p.id))
    .map((p) => ({
      id: p.id,
      email: p.email,
      full_name: p.full_name,
      phone: p.phone,
      company: p.company,
      position: p.position,
      global_role: p.global_role,
      is_active: p.is_active,
      project_role: roleOf.get(p.id) ?? null,
      must_change_password: p.must_change_password === true,
      // undefined: 표시하지 않음(권한 없음·조회 실패), null: 로그인한 적 없음
      last_sign_in_at: signIns ? (signIns.get(p.id) ?? null) : undefined,
    }));

  return (
    <>
      <PageHeader
        title="계정 관리"
        description={
          project
            ? `${project.name} 기준 · ${isExecutive ? "전체 계정" : "현장팀·협력업체 계정"}을 관리합니다.`
            : "등록된 사업장이 없습니다. 사업장 관리에서 먼저 사업장을 등록해 주세요."
        }
        action={
          <Link href="/admin/account" className="text-sm font-semibold text-brand-700 underline underline-offset-2">
            내 계정
          </Link>
        }
      />
      <UserManager users={users} me={session.userId} isExecutive={isExecutive} hasProject={!!project} />
    </>
  );
}
