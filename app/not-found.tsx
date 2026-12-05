import Link from "next/link";
import { requirePageAppAccess } from "@/lib/page-access";

export default async function NotFoundPage() {
  await requirePageAppAccess();

  return (
    <main className="flex min-h-dvh items-center justify-center bg-canvas px-6 py-10">
      <section className="w-full max-w-md text-center">
        <h1 className="font-serif text-h1 text-ink">
          没有找到这个页面
        </h1>
        <p className="mt-4 text-body leading-7 text-ink-secondary">
          当前地址不存在，可以返回首页，或去「我的旅行」继续查看已存行程。
        </p>
        <div className="mt-6 flex flex-wrap justify-center gap-3"><Link
          href="/"
          className="app-primary-cta min-h-11 justify-center px-5 text-label"
        >
          返回首页
        </Link>
        <Link href="/trips" className="btn-secondary min-h-11 rounded-full">我的旅行</Link></div>
      </section>
    </main>
  );
}
