import Link from "next/link";
import { requirePageAppAccess } from "@/lib/page-access";

export default async function NotFoundPage() {
  await requirePageAppAccess();

  return (
    <main className="flex min-h-dvh items-center justify-center bg-[#FAF7F2] px-6 py-10">
      <section className="w-full max-w-md text-center">
        <h1 className="font-serif text-3xl font-bold tracking-normal text-[#18201C]">
          没有找到这个页面
        </h1>
        <p className="mt-4 text-base leading-7 text-[#4F5B53]">
          当前地址不存在，可以返回首页。
        </p>
        <Link
          href="/"
          className="mt-6 inline-flex rounded-md bg-[#1B362A] px-4 py-2 text-sm font-semibold text-white transition-colors hover:bg-[#12261D] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1B362A]"
        >
          返回首页
        </Link>
      </section>
    </main>
  );
}
