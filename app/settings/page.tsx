export const metadata = { title: "设置 · Serendipity" };
import Link from "next/link";
import { ArrowLeft } from "lucide-react";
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
      <EditorialCover
        photo={pageCoverPhoto("settings")}
        nav={
          <Link className="editorial-cover-chip" href="/">
            <ArrowLeft aria-hidden="true" className="size-(--icon-sm)" />
            返回首页
          </Link>
        }
        title="设置"
        note="AI 服务、地图和备份，都在这里设置。"
      />
      <div className="settings-container page-container">
        {authenticated ? pageContent : (
          <SettingsTabs
            locked
            preservePanels={false}
            panels={{
              "ai-service": <div className="settings-auth">{pageContent}</div>,
              sources: <div className="settings-auth">{pageContent}</div>,
              gallery: isLocal ? <SettingsGallery /> : <div className="settings-auth">{pageContent}</div>,
              "data-management": <div className="settings-auth">{pageContent}</div>,
            }}
          />
        )}
      </div>
    </main>
  );
}
