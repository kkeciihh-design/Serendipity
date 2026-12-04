export const metadata = { title: "偏好设置" };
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
      <header className="settings-header page-container">
        <Link className="settings-back" href="/"><ArrowLeft aria-hidden="true" size={14} />返回首页</Link>
        <h1>偏好设置</h1>
        <p>让每一次出发，都更贴近你的习惯。</p>
      </header>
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
              "runtime-logs": <div className="settings-auth">{pageContent}</div>,
            }}
          />
        )}
      </div>
    </main>
  );
}
