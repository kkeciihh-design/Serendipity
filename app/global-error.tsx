"use client";

import Link from "next/link";

export default function GlobalErrorPage({
  error,
  retry,
}: {
  error: Error & { digest?: string };
  retry: () => void;
}) {
  console.error(error);

  return (
    <html lang="zh-CN">
      <head><title>应用出现了问题 · 迹遇</title><style>{`
        * { box-sizing: border-box; }
        body { margin: 0; min-height: 100dvh; display: flex; align-items: center; justify-content: center; padding: 40px 24px; background: #F7F9FB; color: #0F172A; font-family: system-ui, "Microsoft YaHei", sans-serif; }
        main { width: 100%; max-width: 448px; text-align: center; }
        h1 { margin: 0; font-size: 32px; line-height: 1.25; font-weight: 600; }
        p { margin: 16px 0 0; color: #475569; font-size: 15px; line-height: 1.8; }
        .actions { display: flex; flex-wrap: wrap; justify-content: center; gap: 12px; margin-top: 24px; }
        button, a { display: inline-flex; align-items: center; justify-content: center; min-height: 44px; padding: 0 20px; border: 1px solid #CBD5E1; border-radius: 999px; background: #FFFFFF; color: #0F172A; font: 500 15px system-ui, "Microsoft YaHei", sans-serif; text-decoration: none; cursor: pointer; }
        button { border-color: transparent; background: #0F172A; color: #FFFFFF; }
        button:hover { background: #1E293B; }
        a:hover { background: #F1F5F9; }
        :focus-visible { outline: 2px solid #0EA5E9; outline-offset: 3px; }
      `}</style></head>
      <body>
        <main>
          <h1>应用出现了问题</h1>
          <p>可以先重试。若仍无法打开，请到「运行状态」查看连接情况，或在「偏好设置」中恢复旅行备份。</p>
          <div className="actions">
            <button type="button" onClick={retry}>重试</button>
            <Link href="/trips" prefetch={false}>我的旅行</Link>
          </div>
        </main>
      </body>
    </html>
  );
}
