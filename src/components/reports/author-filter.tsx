"use client";

import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { Select } from "@/components/ui/form";

/** 작업일보 목록의 작성자 선택 (관리자용). 고르면 해당 작성자의 작업일보만 보여 준다. */
export function AuthorFilter({
  authors,
  value,
  hrefs,
}: {
  authors: { id: string; name: string }[];
  value: string;
  /** 작성자 id(전체는 빈 문자열)별 이동 주소. 서버에서 다른 조건을 유지한 채로 만든다. */
  hrefs: Record<string, string>;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  return (
    <Select
      aria-label="작성자"
      data-testid="author-filter"
      value={value}
      disabled={pending}
      onChange={(e) => {
        const href = hrefs[e.target.value];
        if (href) startTransition(() => router.push(href));
      }}
      className="w-auto min-w-36 max-w-full shrink-0 md:h-9"
    >
      <option value="">작성자 전체</option>
      {authors.map((a) => (
        <option key={a.id} value={a.id}>{a.name}</option>
      ))}
    </Select>
  );
}
