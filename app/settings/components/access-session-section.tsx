"use client";

import { useState } from "react";
import Link from "next/link";
import { LockKeyhole } from "lucide-react";
import type { SafeSettings } from "@/lib/settings";

type AccessSessionSectionProps = { settings: SafeSettings; csrfToken: string };

export function AccessSessionSection({ settings, csrfToken }: AccessSessionSectionProps) {


  const [isLoggingOut, setIsLoggingOut] = useState(false);

  const [logoutError, setLogoutError] = useState("");


  const logout = async () => {
    if (isLoggingOut) {
      return;
    }

    setIsLoggingOut(true);
    setLogoutError("");
    try {
      await fetch("/api/settings/session", {
        method: "DELETE",
        headers: { "x-csrf-token": csrfToken },
      });
      if (new URLSearchParams(window.location.search).get("locked") === "1") window.location.reload();
      else window.location.assign(`/settings?locked=1${window.location.hash}`);
    } catch {
      setLogoutError("没能锁定设置，稍后再试一次。");
    } finally {
      setIsLoggingOut(false);
    }
  };
  return <section className="settings-session dashboard-card">
        <div className="settings-card-head">
          <h3>访问与密码</h3>
          <span className="settings-chip" data-tone={settings.passwordConfigured ? "success" : "neutral"}>
            {settings.passwordConfigured ? "已设置密码" : "未设置密码"}
          </span>
        </div>
        <p className="settings-help">
          本机默认可直接进入设置。临时离开时可锁定设置；已设置的个人密码用于重新解锁和远程访问。
        </p>
        <div className="settings-actions">
          <Link href="/runtime" className="settings-btn settings-actions-start" data-variant="text">
            查看运行情况
          </Link>
          {!settings.passwordConfigured && <Link
            href="/settings?locked=1#data-management"
            className="app-primary-cta settings-btn"
          >
            <LockKeyhole aria-hidden="true" />
            设置访问密码
          </Link>}
          <button
            type="button"
            onClick={logout}
            disabled={isLoggingOut}
            className="settings-btn"
            data-variant="secondary"
          >
            <LockKeyhole aria-hidden="true" />
            {isLoggingOut ? "正在锁定…" : "锁定设置"}
          </button>
        </div>
        {logoutError ? (
          <p className="settings-feedback" data-tone="error" role="alert">{logoutError}</p>
        ) : null}
      </section>;
}
