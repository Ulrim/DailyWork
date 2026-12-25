import Link from "next/link";
import { Button } from "@/components/ui/button";
import { Card, CardBody } from "@/components/ui/card";

// (app) 안에서 notFound() 가 호출되면 메뉴와 사업장 선택을 그대로 둔 채 안내한다.
export default function AppNotFound() {
  return (
    <Card className="mx-auto mt-6 max-w-md">
      <CardBody className="text-center">
        <h1 className="text-lg font-semibold text-gray-900">자료를 찾을 수 없습니다</h1>
        <p className="mt-2 text-sm leading-relaxed text-gray-600">
          삭제되었거나 볼 권한이 없는 자료입니다. 다른 사업장의 자료라면 상단에서 사업장을 바꾼 뒤 다시 열어 주세요.
        </p>
        <div className="mt-5 flex flex-col gap-2">
          <Button asChild size="lg">
            <Link href="/dashboard">대시보드로 이동</Link>
          </Button>
          <Button asChild size="lg" variant="outline">
            <Link href="/reports">작업일보 목록</Link>
          </Button>
        </div>
      </CardBody>
    </Card>
  );
}
