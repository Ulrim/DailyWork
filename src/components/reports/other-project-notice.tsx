import Link from "next/link";
import { Button } from "@/components/ui/button";
import { Card, CardBody } from "@/components/ui/card";

/** 선택된 사업장이 아닌 다른 사업장의 작업일보 주소를 열었을 때의 안내 */
export function OtherProjectNotice({ projectName, currentName }: { projectName: string | null; currentName: string }) {
  return (
    <Card>
      <CardBody className="space-y-3 py-8 text-center">
        <h1 className="text-lg font-bold text-gray-900">다른 사업장의 작업일보입니다</h1>
        <p className="text-sm leading-relaxed text-gray-600">
          이 작업일보는 {projectName ? <strong className="text-gray-900">{projectName}</strong> : "다른"} 사업장에 속해 있습니다.
          <br />
          지금 선택된 사업장은 <strong className="text-gray-900">{currentName}</strong> 입니다. 화면 상단에서 사업장을 바꾼 뒤 다시 열어 주세요.
        </p>
        <div className="flex flex-wrap justify-center gap-2 pt-1">
          <Button asChild size="lg">
            <Link href="/reports">작업일보 목록으로</Link>
          </Button>
          <Button asChild size="lg" variant="outline">
            <Link href="/dashboard">홈으로</Link>
          </Button>
        </div>
      </CardBody>
    </Card>
  );
}
