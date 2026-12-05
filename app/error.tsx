"use client";

import Link from "next/link";

export default function ErrorPage({
  error,
  retry,
}: {
  error: Error & { digest?: string };
  retry: () => void;
}) {
  console.error(error);

  return (
    <main className="flex min-h-dvh items-center justify-center bg-canvas px-6 py-10">
      <section className="w-full max-w-md text-center">
        <h1 className="font-serif text-h1 text-ink">
          页面出现了问题
        </h1>
        <p className="mt-4 text-body leading-7 text-ink-secondary">
          可以先重试。若仍无法打开，请到「运行状态」查看连接情况，或在「偏好设置」中恢复旅行备份。
        </p>
        <div className="mt-6 flex flex-wrap justify-center gap-3"><button
          type="button"
          onClick={retry}
          className="app-primary-cta min-h-11 justify-center px-5 text-label"
        >
          重试
        </button>
        <Link href="/trips" className="btn-secondary min-h-11 rounded-full">我的旅行</Link></div>
      </section>
    </main>
  );
}
