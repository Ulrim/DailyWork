"use client";

import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { Select } from "@/components/ui/form";
import { cn } from "@/lib/utils";

/**
 * 관리자용 개인별 보기 선택. 선택하면 같은 화면을 해당 구성원 기준으로 다시 연다.
 * 실제 조회 대상은 서버에서 사업장 구성원인지 다시 확인한다.
 */
export function PersonFilter({
  id,
  label,
  param,
  basePath,
  query,
  value,
  people,
  allLabel,
  className,
}: {
  id: string;
  /** 화면에는 보이지 않는 접근성용 이름 */
  label: string;
  /** 선택한 사람을 담을 쿼리 이름 (assignee, person) */
  param: string;
  basePath: string;
  /** 함께 유지할 쿼리 */
  query: Record<string, string | undefined>;
  value: string;
  people: { id: string; label: string }[];
  allLabel: string;
  className?: string;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();

  function go(next: string) {
    const params = new URLSearchParams();
    for (const [k, v] of Object.entries(query)) if (v && k !== param) params.set(k, v);
    if (next) params.set(param, next);
    const qs = params.toString();
    startTransition(() => router.push(qs ? `${basePath}?${qs}` : basePath));
  }

  return (
    <div className={cn("w-full sm:w-64", className)}>
      <label htmlFor={id} className="sr-only">{label}</label>
      <Select id={id} value={value} disabled={pending} onChange={(e) => go(e.target.value)} aria-busy={pending}>
        <option value="">{allLabel}</option>
        {people.map((p) => (
          <option key={p.id} value={p.id}>{p.label}</option>
        ))}
      </Select>
    </div>
  );
}
