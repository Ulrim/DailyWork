/**
 * proxy 가 모든 요청에 붙여 주는 "현재 경로" 헤더 이름.
 * 서버 레이아웃·서버 컴포넌트는 현재 경로를 알 수 없으므로, proxy 가 요청 헤더로 전달한다.
 * proxy 가 항상 덮어쓰므로 브라우저가 보낸 같은 이름의 헤더는 무시된다.
 */
export const PATHNAME_HEADER = "x-culiver-pathname";

/** 비밀번호 변경이 필요한 계정이 머물 수 있는 유일한 화면 */
export const ACCOUNT_PATH = "/admin/account";
