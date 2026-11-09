export const metadata = { title: "设置 · Serendipity" };
import Link from "next/link";
import { cookies, headers } from "next/headers";
import { isLocalHeaders } from "@/lib/request-security";
import { verifySessionToken } from "@/lib/security";
import { getSafeSettings, isPasswordConfigured } from "@/lib/settings";
import { PasswordSetupForm } from "./components/password-setup-form";
import { SettingsLoginForm } from "./components/settings-login-form";
import { SettingsTabs } from "./components/settings-tabs";
import { SettingsWorkspace } from "./components/settings-workspace";
import { SettingsGallery } from "@/app/components/gallery-studio";
import { pageCoverPhoto } from "@/lib/cover-destination";
import { EditorialCover } from "@/app/components/editorial-cover";

export const dynamic = "force-dynamic";

export default async function SettingsPage({ searchParams }: {
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}) {
  const [cookieStore, headerStore, query] = await Promise.all([
    cookies(),
    headers(),
    searchParams,
  ]);
  const passwordConfigured = await isPasswordConfigured();
  const isLocal = isLocalHeaders(headerStore);
  const sessionToken = cookieStore.get("serendipity_session")?.value;
  // Explicit locking retains password setup/login coverage on the local server.
  const authenticated = verifySessionToken(sessionToken) || (isLocal && query.locked !== "1");
  const csrfToken = cookieStore.get("serendipity_csrf")?.value ?? "";
  const safeSettings = authenticated ? await getSafeSettings() : null;

  let pageContent;
  if (authenticated) {
    pageContent = (
      <SettingsWorkspace
        initialSettings={safeSettings!}
        csrfToken={csrfToken}
      />
    );
  } else if (!passwordConfigured) {
    pageContent = <PasswordSetupForm isLocal={isLocal} />;
  } else {
    pageContent = <SettingsLoginForm />;
  }

  return (
    <main className="settings-page">
      {/* The same photographic cover band as /trips and /runtime: the masthead
          row and the heading share one landscape, and the warm-white workspace
          begins on a flat edge below it. The page keeps its 1440px column. */}
      <EditorialCover
        photo={pageCoverPhoto("settings")}
        nav={
          <>
            <Link className="inline-flex items-center gap-2 rounded-full bg-white/12 px-4 py-1.5 text-sm font-medium text-white transition hover:bg-white/20" href="/">
              ← 返回首页
            </Link>
            <span className="font-serif text-sm tracking-wide text-white/75">Serendipity · 个人旅行规划工作室</span>
          </>
        }
        title="个人设置"
        note="让模型懂你的偏好，让山河陪你启程。"
        tags={[
          "Serendipity · 旅行工作室",
          safeSettings?.ai.keyConfigured ? "AI 配置已保存" : authenticated ? "AI 待配置" : "设置受密码保护",
        ]}
        actions={<Link className="inline-flex items-center gap-2 rounded-full bg-white/12 px-4 py-1.5 text-sm font-medium text-white transition hover:bg-white/20" href="/runtime">运行状态 ↗</Link>}
      />
      <div className="settings-container">
        {authenticated ? pageContent : <SettingsTabs preservePanels={false} panels={{"ai-service": <div className="settings-auth">{pageContent}</div>, sources:<div className="settings-auth">{pageContent}</div>, gallery: isLocal ? <SettingsGallery/> : <div className="settings-auth">{pageContent}</div>, "data-management":<div className="settings-auth">{pageContent}</div>}}/>}
      </div>
    </main>
  );
}
