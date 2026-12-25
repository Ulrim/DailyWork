import type { Metadata } from "next";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { LoginForm } from "./login-form";

export const metadata: Metadata = { title: "로그인" };

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ reason?: string }> }) {
  const { reason } = await searchParams;

  // 이미 로그인한 사용자는 바로 업무 화면으로 보낸다. 세션 쿠키가 있을 때만 인증 서버에 확인한다.
  // (proxy 가 아니라 여기서 확인해야, 폐기된 세션의 쿠키가 남아 있어도 로그인 화면과 업무 화면 사이를 오가지 않는다.)
  if (!reason && (await cookies()).getAll().some((c) => c.name.startsWith("sb-") && c.name.includes("-auth-token"))) {
    const supabase = await createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (user) redirect("/dashboard");
  }

  return (
    <main className="flex min-h-dvh items-center justify-center bg-brand-900 px-4 py-10">
      <div className="w-full max-w-sm">
        <div className="mb-6 text-center text-white">
          <p className="text-sm font-medium tracking-[0.3em] text-brand-200">CULIVER</p>
          <h1 className="mt-2 text-2xl font-bold">스마트팜 통합 현장관리</h1>
          <p className="mt-2 text-sm text-brand-200">주식회사 컬리버</p>
        </div>
        <div className="rounded-2xl bg-white p-6 shadow-xl">
          <LoginForm notice={reason === "inactive" ? "사용이 중지된 계정입니다. 관리자에게 문의해 주세요." : undefined} />
          <p className="mt-4 text-center text-xs leading-relaxed text-gray-500">
            계정 발급·비밀번호 초기화는 현장관리자 또는 본사 관리자에게 요청해 주세요.
            <br />
            <a href="/privacy" className="underline">개인정보 처리 안내</a>
          </p>
        </div>
      </div>
    </main>
  );
}
