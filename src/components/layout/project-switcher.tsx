"use client";

import { usePathname } from "next/navigation";
import { useTransition } from "react";
import { selectProject } from "@/app/(app)/actions";

/** 작업일보를 작성·수정하는 화면. 사업장을 바꾸면 저장하지 않은 입력이 사라지므로 먼저 확인한다. */
const EDITING = /^\/reports\/(new|[^/]+\/edit)$/;

export function ProjectSwitcher({ projects, current }: { projects: { id: string; name: string }[]; current: string }) {
  const pathname = usePathname();
  const [pending, start] = useTransition();
  if (projects.length === 0) return <span className="text-sm text-gray-500">소속 사업장 없음</span>;
  if (projects.length === 1) {
    return <p className="truncate text-[15px] font-semibold text-gray-900">{projects[0].name}</p>;
  }

  function change(projectId: string) {
    if (projectId === current) return;
    if (EDITING.test(pathname) && !window.confirm("사업장을 바꾸면 저장하지 않은 입력 내용이 사라집니다. 계속할까요?")) return;
    // 다른 사업장의 자료 화면에 머물지 않도록 현재 위치를 함께 보낸다 (서버에서 대시보드로 이동시킨다)
    const location = pathname + window.location.search;
    start(async () => {
      await selectProject(projectId, location);
    });
  }

  return (
    <select
      aria-label="사업장 선택"
      value={current}
      disabled={pending}
      onChange={(e) => change(e.target.value)}
      className="h-10 max-w-full truncate rounded-lg border border-gray-300 bg-white pl-3 pr-8 text-[15px] font-semibold text-gray-900 md:text-sm"
    >
      {projects.map((p) => (
        <option key={p.id} value={p.id}>
          {p.name}
        </option>
      ))}
    </select>
  );
}
