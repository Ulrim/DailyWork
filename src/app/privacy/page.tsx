import type { Metadata } from "next";
import Link from "next/link";
import { Card, CardBody, CardHeader } from "@/components/ui/card";

export const metadata: Metadata = { title: "개인정보 처리 안내" };

const ITEMS: { name: string; detail: string }[] = [
  { name: "이름", detail: "계정 식별, 작업일보·업무·이력의 작성자 표시" },
  { name: "이메일", detail: "로그인 아이디" },
  { name: "연락처", detail: "현장 업무 연락 (선택 입력)" },
  { name: "소속(회사)·직책", detail: "협력업체 구분, 보고서 표시 (선택 입력)" },
  { name: "작업 기록", detail: "작업일보, 업무, 일정, 승인·보완 이력 등 사용자가 입력한 업무 내용" },
  { name: "현장 사진", detail: "작업일보에 첨부한 사진" },
  { name: "접속·변경 기록", detail: "로그인 일시, 자료의 등록·수정·삭제 이력(변경 전후 값 포함)" },
];

/**
 * 시스템이 실제로 저장하는 항목을 알려 주는 안내 화면.
 * 법적 효력이 있는 개인정보 처리방침은 회사가 별도로 확정·고지한다 (docs/PRIVACY_POLICY_TEMPLATE.md).
 */
export default function PrivacyPage() {
  return (
    <main className="mx-auto w-full max-w-2xl px-4 py-8 md:py-12">
      <p className="text-sm font-semibold text-brand-700">CULIVER 현장관리</p>
      <h1 className="mt-1 text-2xl font-bold tracking-tight text-gray-900">개인정보 처리 안내</h1>
      <p className="mt-3 text-sm leading-relaxed text-gray-600">
        이 시스템은 주식회사 컬리버가 현장 업무 관리를 위해 운영하며, 계정은 회사가 발급합니다. 아래는 시스템에 저장되는 정보의 종류를
        알려 드리기 위한 안내입니다.
      </p>
      <p className="mt-3 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2.5 text-sm leading-relaxed text-amber-900">
        이 화면은 정식 개인정보 처리방침이 아닙니다. 처리 목적, 보유 기간, 제3자 제공·위탁, 권리 행사 방법 등 법정 고지 사항은 회사가
        별도로 제공하는 개인정보 처리방침을 따릅니다.
      </p>

      <Card className="mt-6">
        <CardHeader title="시스템에 저장되는 정보" description="계정을 발급할 때 관리자가 입력하거나, 사용 중에 본인이 입력·생성하는 정보입니다." />
        <CardBody className="p-0 md:p-0">
          <dl className="divide-y divide-gray-100">
            {ITEMS.map((item) => (
              <div key={item.name} className="grid grid-cols-[7rem_1fr] gap-3 px-4 py-3 text-sm md:px-5">
                <dt className="font-medium text-gray-900">{item.name}</dt>
                <dd className="text-gray-600">{item.detail}</dd>
              </div>
            ))}
          </dl>
        </CardBody>
      </Card>

      <Card className="mt-4">
        <CardHeader title="알아 두실 내용" />
        <CardBody>
          <ul className="list-disc space-y-2 pl-5 text-sm leading-relaxed text-gray-600">
            <li>비밀번호는 암호화되어 저장되며 관리자도 내용을 볼 수 없습니다.</li>
            <li>입력한 자료는 소속 사업장의 관리자와 회사 경영진이 업무 목적으로 열람합니다.</li>
            <li>로그인 상태를 유지하기 위한 필수 쿠키만 사용하며, 광고·분석용 추적 도구는 사용하지 않습니다.</li>
            <li>이름·연락처·소속·직책은 로그인 후 &lsquo;내 계정&rsquo;에서 확인하고 고칠 수 있습니다.</li>
            <li>열람·정정·삭제·처리 정지 요청과 그 밖의 문의는 소속 현장관리자 또는 회사의 개인정보 보호 담당자에게 해 주세요.</li>
          </ul>
        </CardBody>
      </Card>

      <p className="mt-8 text-center text-sm">
        <Link href="/" className="font-semibold text-brand-700 underline underline-offset-2">
          현장관리 시스템으로 돌아가기
        </Link>
      </p>
    </main>
  );
}
