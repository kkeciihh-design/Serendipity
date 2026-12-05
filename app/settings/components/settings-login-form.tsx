"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { LogIn, LockKeyhole } from "lucide-react";

type Feedback = {
  tone: "error" | "info" | "success";
  message: string;
};

export function SettingsLoginForm() {
  const router = useRouter();
  const passwordInput = useRef<HTMLInputElement>(null);
  const [password, setPassword] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [feedback, setFeedback] = useState<Feedback | null>(null);

  const login = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (isSubmitting) {
      return;
    }

    setIsSubmitting(true);
    setFeedback({
      tone: "info",
      message: "正在验证个人密码…",
    });

    try {
      const response = await fetch("/api/settings/session", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password }),
      });
      if (!response.ok) {
        const payload = (await response.json().catch(() => null)) as {
          error?: string;
        } | null;
        throw new Error(payload?.error ?? "验证个人密码失败。");
      }

      setFeedback({
        tone: "success",
        message: "已进入偏好设置。",
      });
      router.refresh();
    } catch (error) {
      setFeedback({
        tone: "error",
        message:
          error instanceof Error ? error.message : "验证个人密码失败。",
      });
      passwordInput.current?.focus();
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <form onSubmit={login} className="dashboard-card">
      <div className="settings-card-head"><h2 className="flex items-center gap-2 text-title text-ink">
        <LockKeyhole aria-hidden="true" className="size-5 text-accent" />
        验证个人密码
      </h2></div>
      <p className="settings-help">本机直接访问默认免密直通；个人密码用于远程访问或本机锁定状态下的安全保护。</p>
      <div className="settings-field mt-5">
        <label htmlFor="settings-login-password">个人密码</label>
        <input
          ref={passwordInput}
          id="settings-login-password"
          name="settings-login-password"
          type="password"
          value={password}
          onChange={(event) => { setPassword(event.target.value); if (feedback?.tone === "error") setFeedback(null); }}
          minLength={8}
          maxLength={128}
          autoComplete="current-password"
          required
          aria-invalid={feedback?.tone === "error" || undefined}
          aria-describedby={feedback ? "settings-login-feedback" : undefined}
          className="settings-input"
        />
      </div>
      <div className="settings-actions">
        <button type="submit" disabled={isSubmitting || password.length === 0} aria-busy={isSubmitting} className="app-primary-cta settings-btn min-h-11">
          <LogIn aria-hidden="true" />
          {isSubmitting ? "正在验证…" : "进入设置"}
        </button>
      </div>
      {feedback ? <p id="settings-login-feedback" role={feedback.tone === "error" ? "alert" : "status"} className="settings-feedback" data-tone={feedback.tone}>{feedback.message}</p> : null}
    </form>
  );
}
