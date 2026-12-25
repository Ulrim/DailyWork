"use server";

import { revalidatePath } from "next/cache";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { PROJECT_COOKIE } from "@/lib/constants";
import { getSession } from "@/lib/session";

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

/**
 * 특정 사업장의 자료 한 건을 보고 있는 화면인지 판단한다.
 * 작업일보 작성·상세·수정 화면과, 주소(경로·검색어)에 자료 id 가 들어 있는 화면이 해당한다.
 */
function isProjectBoundLocation(location: string): boolean {
  const [pathname] = location.split("?");
  return /^\/reports\/[^/]+/.test(pathname) || UUID.test(location);
}

/**
 * 현재 사업장을 바꾼다. 접근 권한이 있는 사업장만 선택할 수 있다.
 * 이전 사업장의 자료를 보던 화면이면 그 자리에 머물지 않고 대시보드로 이동한다
 * (다른 사업장의 작업일보가 열린 채로 남거나, 작성 중인 내용이 이전 사업장에 저장되는 일을 막는다).
 * @param currentLocation 현재 화면의 경로와 검색어. 판단에만 쓰고 이동 주소로는 쓰지 않는다.
 */
export async function selectProject(projectId: string, currentLocation?: string) {
  if (typeof projectId !== "string") return;
  const session = await getSession();
  if (!session.projects.some((p) => p.id === projectId)) return;
  if (session.project?.id === projectId) return;
  (await cookies()).set(PROJECT_COOKIE, projectId, {
    path: "/",
    maxAge: 60 * 60 * 24 * 365,
    sameSite: "lax",
    httpOnly: true,
  });
  revalidatePath("/", "layout");
  if (typeof currentLocation === "string" && isProjectBoundLocation(currentLocation.slice(0, 2000))) {
    redirect("/dashboard");
  }
}
