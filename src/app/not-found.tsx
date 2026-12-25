import type { Metadata } from "next";
import Link from "next/link";
import { Button } from "@/components/ui/button";

export const metadata: Metadata = { title: "페이지를 찾을 수 없습니다" };

export default function NotFound() {
  return (
    <main className="flex min-h-dvh flex-col items-center justify-center px-5 py-10 text-center">
      <span className="flex size-12 items-center justify-center rounded-xl bg-brand-800 text-lg font-bold text-white">C</span>
      <h1 className="mt-5 text-xl font-bold text-gray-900">페이지를 찾을 수 없습니다</h1>
      <p className="mt-2 max-w-sm text-sm leading-relaxed text-gray-600">
        주소가 바뀌었거나 삭제된 자료입니다. 다른 사업장의 자료라면 상단에서 사업장을 바꾼 뒤 다시 열어 주세요.
      </p>
      <div className="mt-6 flex w-full max-w-xs flex-col gap-2">
        <Button asChild size="lg">
          <Link href="/dashboard">대시보드로 이동</Link>
        </Button>
        <Button asChild size="lg" variant="outline">
          <Link href="/reports">작업일보 목록</Link>
        </Button>
      </div>
    </main>
  );
}
