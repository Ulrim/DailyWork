import "server-only";
import { createClient } from "@supabase/supabase-js";
import { supabaseEnv, supabaseServiceKey } from "./env";

/**
 * service_role(secret) 키를 쓰는 관리자 클라이언트. RLS 를 우회하므로
 * 호출 전에 반드시 요청자의 권한을 DB 함수(can_manage_account 등)로 확인해야 한다.
 * 용도: 인증 계정 생성·삭제, 비밀번호·로그인 차단 변경, 이메일로 계정 찾기.
 * 프로필·권한 데이터 변경에는 쓰지 않는다 (변경 이력의 작업자가 사라진다).
 *
 * 환경변수가 없으면 ConfigError 를 던진다.
 */
export function createAdminClient() {
  return createClient(supabaseEnv().url, supabaseServiceKey(), {
    auth: { autoRefreshToken: false, persistSession: false },
  });
}
