"use client";

export default function GlobalErrorPage({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  console.error(error);

  return (
    <html lang="zh-CN">
      <body className="flex min-h-dvh items-center justify-center bg-[#FAF7F2] px-6 py-10">
        <main className="w-full max-w-md text-center">
          <h1 className="font-serif text-3xl font-bold tracking-normal text-[#18201C]">
            应用出现了问题
          </h1>
          <p className="mt-4 text-base leading-7 text-[#4F5B53]">
            如果问题持续出现，可前往「运行状态」页面查看服务诊断，或在「个人设置」中通过备份恢复。
          </p>
          <button
            type="button"
            onClick={reset}
            className="mt-6 rounded-md bg-[#1B362A] px-4 py-2 text-sm font-semibold text-white transition-colors hover:bg-[#12261D] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1B362A]"
          >
            重试
          </button>
        </main>
      </body>
    </html>
  );
}
