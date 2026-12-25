/** 화면 이동 중 표시되는 가벼운 뼈대. 레이아웃(사이드바·상단바·하단 메뉴)은 그대로 남는다. */
export default function AppLoading() {
  return (
    <div className="no-print animate-pulse" role="status" aria-live="polite">
      <span className="sr-only">화면을 불러오는 중입니다</span>
      <div className="mb-4 md:mb-6">
        <div className="h-7 w-40 rounded-md bg-gray-200" />
        <div className="mt-2 h-4 w-56 max-w-full rounded bg-gray-200" />
      </div>
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        {[0, 1, 2, 3].map((i) => (
          <div key={i} className="h-20 rounded-xl border border-gray-200 bg-white" />
        ))}
      </div>
      <div className="mt-4 space-y-3">
        {[0, 1, 2].map((i) => (
          <div key={i} className="rounded-xl border border-gray-200 bg-white p-4">
            <div className="h-4 w-1/3 rounded bg-gray-200" />
            <div className="mt-3 h-3 w-full rounded bg-gray-100" />
            <div className="mt-2 h-3 w-2/3 rounded bg-gray-100" />
          </div>
        ))}
      </div>
    </div>
  );
}
