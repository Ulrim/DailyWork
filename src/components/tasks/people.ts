import { GLOBAL_ROLE_LABEL, ROLE_LABEL } from "@/lib/constants";
import { fetchByIds } from "@/lib/paging";
import type { SessionContext } from "@/lib/session";
import type { GlobalRole, ProjectMember } from "@/lib/types";

export interface PersonOption {
  id: string;
  /** 이름 (역할) */
  label: string;
  name: string;
  active: boolean;
}

/**
 * 사업장 구성원(과 필요하면 경영진)을 선택 항목으로 만든다.
 * 담당자 선택, 개인별 보기의 대상 검증에 함께 쓴다. 조회 범위는 RLS 가 다시 제한한다.
 */
export async function loadProjectPeople(
  supabase: SessionContext["supabase"],
  projectId: string,
  options: { withExecutives?: boolean } = {},
): Promise<PersonOption[]> {
  const [members, executives] = await Promise.all([
    supabase.from("project_members").select("project_id, user_id, role").eq("project_id", projectId).returns<ProjectMember[]>(),
    options.withExecutives
      ? supabase.from("profiles").select("id, full_name, global_role").not("global_role", "is", null).eq("is_active", true)
      : null,
  ]);
  const memberRows = members.data ?? [];
  const { data: profiles } = await fetchByIds<{ id: string; full_name: string; is_active: boolean }>(
    memberRows.map((m) => m.user_id),
    (ids, from, to) => supabase.from("profiles").select("id, full_name, is_active").in("id", ids).order("id").range(from, to),
  );
  const profile = new Map(profiles.map((p) => [p.id, p]));
  const memberIds = new Set(memberRows.map((m) => m.user_id));

  return [
    ...memberRows
      .filter((m) => profile.has(m.user_id))
      .map((m) => {
        const p = profile.get(m.user_id)!;
        return { id: m.user_id, name: p.full_name, label: `${p.full_name} (${ROLE_LABEL[m.role]})`, active: p.is_active };
      })
      .sort((a, b) => a.label.localeCompare(b.label, "ko")),
    ...(executives?.data ?? [])
      .filter((e) => !memberIds.has(e.id as string))
      .map((e) => ({
        id: e.id as string,
        name: e.full_name as string,
        label: `${e.full_name} (${GLOBAL_ROLE_LABEL[e.global_role as GlobalRole]})`,
        active: true,
      })),
  ];
}
