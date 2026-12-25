// 헷갈리기 쉬운 글자(0/O, 1/l/I)를 뺀 문자 집합
const LETTERS = "abcdefghjkmnpqrstuvwxyzABCDEFGHJKMNPQRSTUVWXYZ";
const DIGITS = "23456789";

function pick(chars: string): string {
  // 편향 없이 고르기 위해 범위를 벗어난 난수는 버린다
  const limit = 256 - (256 % chars.length);
  const buffer = new Uint8Array(1);
  for (;;) {
    crypto.getRandomValues(buffer);
    if (buffer[0] < limit) return chars[buffer[0] % chars.length];
  }
}

/** 임시 비밀번호를 만든다 (기본 12자, 영문·숫자를 반드시 포함). 브라우저의 암호학적 난수를 사용한다. */
export function generateTempPassword(length = 12): string {
  for (;;) {
    const value = Array.from({ length }, () => pick(LETTERS + DIGITS)).join("");
    if (/[A-Za-z]/.test(value) && /\d/.test(value)) return value;
  }
}
