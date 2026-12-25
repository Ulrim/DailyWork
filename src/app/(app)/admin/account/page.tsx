import type { Metadata } from "next";
import { AccountForm } from "@/components/admin/account-form";
import { PageHeader } from "@/components/ui/misc";
import { GLOBAL_ROLE_LABEL, ROLE_LABEL } from "@/lib/constants";
import { getSession } from "@/lib/session";

export const metadata: Metadata = { title: "내 계정" };

export default async function AccountPage() {
  const { profile, role, project } = await getSession();
  const roleLabel = profile.global_role ? GLOBAL_ROLE_LABEL[profile.global_role] : role ? ROLE_LABEL[role] : "소속 없음";
  const mustChange = profile.must_change_password === true;
  return (
    <>
      <PageHeader title="내 계정" description={`${profile.email} · ${roleLabel}${project && !profile.global_role ? ` (${project.name})` : ""}`} />
      {mustChange && (
        <div role="alert" className="mb-4 rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-amber-900">
          <p className="text-[15px] font-semibold">비밀번호를 변경해 주세요</p>
          <p className="mt-1 text-sm leading-relaxed">
            지금 비밀번호는 관리자가 발급한 임시 비밀번호입니다. 본인만 아는 새 비밀번호로 바꾼 뒤에 다른 화면을 사용할 수 있습니다.
          </p>
        </div>
      )}
      <AccountForm
        mustChangePassword={mustChange}
        initial={{
          full_name: profile.full_name,
          phone: profile.phone ?? "",
          company: profile.company ?? "",
          position: profile.position ?? "",
        }}
      />
    </>
  );
}
