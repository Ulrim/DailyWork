"use server";

import { redirect } from "next/navigation";
import { ACCOUNT_PATH } from "@/lib/supabase/request";
import { createClient } from "@/lib/supabase/server";

/**
 * 브라우저에서 로그인(비밀번호 확인)을 마친 뒤 호출한다.
 * 비밀번호 확인 자체는 브라우저가 Supabase 인증 서버에 직접 요청하므로(사용자 IP 기준 요청 제한·CAPTCHA 적용),
 * 이 액션은 비밀번호를 받지 않고, 방금 만들어진 세션의 계정이 사용 가능한 상태인지만 확인한다.
 * 실패하면 화면에 보여 줄 메시지를 돌려주고, 성공하면 이동한다.
 */
export async function completeLogin(): Promise<string | null> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return "로그인 상태를 확인하지 못했습니다. 다시 로그인해 주세요.";

  const { data: profile } = await supabase
    .from("profiles")
    .select("is_active, must_change_password")
    .eq("id", user.id)
    .maybeSingle<{ is_active: boolean; must_change_password?: boolean }>();
  if (!profile?.is_active) {
    await supabase.auth.signOut();
    return "사용이 중지된 계정입니다. 관리자에게 문의해 주세요.";
  }
  redirect(profile.must_change_password ? `${ACCOUNT_PATH}?required=1` : "/dashboard");
}

export async function logout() {
  const supabase = await createClient();
  await supabase.auth.signOut();
  redirect("/login");
}
