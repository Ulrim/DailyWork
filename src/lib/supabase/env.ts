/**
 * Supabase 접속 설정. 브라우저 번들에도 들어가므로 NEXT_PUBLIC_* 는 반드시 아래처럼
 * 이름을 그대로 적어 참조해야 한다 (빌드 시 문자열로 치환된다).
 *
 * 공개 키는 기존 anon(JWT) 키와 새 publishable(sb_publishable_…) 키를 모두 받는다.
 * 두 키는 같은 방식(apikey)으로 전달되므로 값만 바꾸면 된다.
 */
export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConfigError";
  }
}

export function supabaseEnv(): { url: string; anonKey: string } {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim();
  const anonKey = (
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY
  )?.trim();
  if (!url || !anonKey) {
    throw new ConfigError(
      "서버 설정 오류: NEXT_PUBLIC_SUPABASE_URL 과 NEXT_PUBLIC_SUPABASE_ANON_KEY(또는 NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY) 환경변수가 설정되지 않았습니다. 배포 환경(Production)의 환경변수를 확인한 뒤 다시 배포해 주세요.",
    );
  }
  if (!/^https?:\/\/[^\s/]+/.test(url)) {
    throw new ConfigError(
      "서버 설정 오류: NEXT_PUBLIC_SUPABASE_URL 값이 올바른 주소(https://…)가 아닙니다. 환경변수를 확인해 주세요.",
    );
  }
  return { url, anonKey };
}

/** 서버 전용 키(service_role JWT 또는 sb_secret_…). 브라우저 번들에는 포함되지 않는다. */
export function supabaseServiceKey(): string {
  const key = (process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SECRET_KEY)?.trim();
  if (!key) {
    throw new ConfigError(
      "서버 설정 오류: SUPABASE_SERVICE_ROLE_KEY(또는 SUPABASE_SECRET_KEY) 환경변수가 설정되지 않았습니다. 계정 발급·비밀번호 초기화에 필요합니다.",
    );
  }
  return key;
}
