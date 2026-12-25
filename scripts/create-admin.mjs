// 초기 관리자(회장/대표이사) 계정을 만든다. 운영 환경 최초 설정 시 1회 실행한다.
//
//   node --env-file=.env.local scripts/create-admin.mjs --email ceo@example.com --name "홍길동" --role ceo
//
// 비밀번호는 생략하면 임시 비밀번호를 생성해 한 번만 출력한다 (권장).
// 직접 지정하려면 ADMIN_PASSWORD 환경변수를 쓴다. --password 인자도 받지만 셸 기록에 남으므로 권장하지 않는다.
// 계정 생성 뒤 어느 단계든 실패하면 만든 인증 계정을 지우고 0 이 아닌 코드로 끝난다.
import crypto from "node:crypto";
import { createClient } from "@supabase/supabase-js";

const USAGE =
  '사용법: node --env-file=.env.local scripts/create-admin.mjs --email <이메일> --name "<이름>" --role <chairman|ceo> [--password <비밀번호>]';
const fail = (message) => {
  console.error(message);
  process.exit(1);
};

const KNOWN = ["email", "name", "role", "password"];
const args = {};
const argv = process.argv.slice(2);
for (let i = 0; i < argv.length; i += 2) {
  const key = argv[i].startsWith("--") ? argv[i].slice(2) : null;
  const value = argv[i + 1];
  if (!key || !KNOWN.includes(key)) fail(`알 수 없는 인자: ${argv[i]}\n${USAGE}`);
  if (value === undefined || value.startsWith("--")) fail(`--${key} 의 값이 없습니다.\n${USAGE}`);
  args[key] = value;
}
const { email, name, role = "ceo" } = args;
if (!email || !name || !["chairman", "ceo"].includes(role)) fail(USAGE);
if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) fail("이메일 형식이 올바르지 않습니다.");

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const key = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SECRET_KEY;
if (!url || !key) fail("NEXT_PUBLIC_SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY(또는 SUPABASE_SECRET_KEY) 환경변수가 필요합니다.");

const valid = (value) => value.length >= 8 && value.length <= 72 && /[A-Za-z]/.test(value) && /\d/.test(value);
const given = args.password ?? (process.env.ADMIN_PASSWORD || undefined);
let password = given;
if (password === undefined) {
  do password = crypto.randomBytes(12).toString("base64url");
  while (!valid(password));
} else if (!valid(password)) {
  fail("비밀번호는 8자 이상 72자 이하이며 영문과 숫자를 모두 포함해야 합니다.");
}

const supabase = createClient(url, key, { auth: { autoRefreshToken: false, persistSession: false } });
const { data, error } = await supabase.auth.admin.createUser({
  email,
  password,
  email_confirm: true,
  user_metadata: { full_name: name, company: "주식회사 컬리버" },
});
if (error || !data?.user) {
  const message = error?.message ?? "응답에 계정 정보가 없습니다.";
  fail(
    /already|registered|exists/i.test(message)
      ? `계정 생성 실패: 이미 등록된 이메일입니다 (${email}).`
      : `계정 생성 실패: ${message}`,
  );
}
const userId = data.user.id;

/** 실패 시 방금 만든 인증 계정을 지워 역할 없는 계정이 남지 않게 한다. */
async function rollback(reason) {
  console.error(reason);
  const { error: deleteError } = await supabase.auth.admin.deleteUser(userId);
  if (deleteError) {
    console.error(`만든 계정을 지우지 못했습니다 (${deleteError.message}). Supabase 대시보드 Authentication > Users 에서 ${email} 을(를) 직접 삭제한 뒤 다시 실행하세요.`);
  } else {
    console.error("만든 계정을 삭제했습니다. 원인을 해결한 뒤 다시 실행하세요.");
  }
  process.exit(1);
}

try {
  // 프로필은 DB 트리거(on_auth_user_created)가 만든다. 실제로 수정된 행이 있는지 확인한다.
  const { data: updated, error: roleError } = await supabase.from("profiles").update({ global_role: role }).eq("id", userId).select("id, global_role");
  if (roleError) await rollback(`역할 지정 실패: ${roleError.message}`);
  if (updated?.length !== 1 || updated[0].global_role !== role) {
    await rollback("역할 지정 실패: 프로필이 만들어지지 않았습니다. supabase/migrations 의 마이그레이션이 모두 적용되었는지 확인하세요.");
  }
} catch (cause) {
  await rollback(`역할 지정 실패: ${cause instanceof Error ? cause.message : cause}`);
}

console.log(`관리자 계정을 만들었습니다: ${email} (${role === "chairman" ? "회장" : "대표이사"})`);
if (given === undefined) {
  // 임시 비밀번호이므로 첫 로그인 때 변경하도록 표시한다 (실패해도 계정은 유효하다)
  const { error: flagError } = await supabase.from("profiles").update({ must_change_password: true }).eq("id", userId);
  if (flagError) console.warn(`참고: 비밀번호 변경 필요 표시를 남기지 못했습니다 (${flagError.message}).`);
  console.log(`임시 비밀번호: ${password}\n로그인 후 '내 계정'에서 비밀번호를 변경해 주세요.`);
}
