"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { KeyRound, ShieldCheck } from "lucide-react";

type Feedback = {
  tone: "error" | "info" | "success";
  message: string;
};

export function PasswordSetupForm({ isLocal }: { isLocal: boolean }) {
  const router = useRouter();
  const [password, setPassword] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [feedback, setFeedback] = useState<Feedback | null>(null);
  const mismatch = confirmation.length > 0 && password !== confirmation;

  const submitPassword = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (isSubmitting || password.length < 8 || password !== confirmation) {
      return;
    }

    setIsSubmitting(true);
    setFeedback({
      tone: "info",
      message: "正在设置个人密码…",
    });

    try {
      const response = await fetch("/api/settings/password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password, confirmation }),
      });
      if (!response.ok) {
        const payload = (await response.json().catch(() => null)) as {
          error?: string;
        } | null;
        throw new Error(payload?.error ?? "设置个人密码失败。");
      }

      setFeedback({
        tone: "success",
        message: "个人密码已设置。",
      });
      router.refresh();
    } catch (error) {
      setFeedback({
        tone: "error",
        message:
          error instanceof Error ? error.message : "设置个人密码失败。",
      });
    } finally {
      setIsSubmitting(false);
    }
  };

  if (!isLocal) {
    return (
      <section className="dashboard-card">
        <div className="settings-card-head"><h2 className="text-title text-ink">请在本机完成首次设置</h2></div>
        <p className="settings-help">首次个人密码只能从本机浏览器设置。完成后再从其他设备访问。</p>
      </section>
    );
  }

  return (
    <form onSubmit={submitPassword} className="dashboard-card">
      <div className="settings-card-head"><h2 className="flex items-center gap-2 text-title text-ink">
        <ShieldCheck aria-hidden="true" className="size-5 text-accent" />
        设置访问密码
      </h2></div>
      <p className="settings-help">本机直接访问默认免密直通；个人密码用于远程访问或本机锁定状态下的安全保护。</p>
      <div className="mt-5 space-y-5">
        <div className="settings-field">
          <label htmlFor="settings-password">个人密码</label>
          <input
            id="settings-password"
            name="settings-password"
            type="password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            minLength={8}
            maxLength={128}
            autoComplete="new-password"
            aria-describedby="settings-password-help"
            required
            className="settings-input"
          />
          <p id="settings-password-help" className="settings-help">请使用至少 8 位、最多 128 位的密码。</p>
        </div>
        <div className="settings-field">
          <label htmlFor="settings-password-confirmation">确认个人密码</label>
          <input
            id="settings-password-confirmation"
            name="settings-password-confirmation"
            type="password"
            value={confirmation}
            onChange={(event) => setConfirmation(event.target.value)}
            minLength={8}
            maxLength={128}
            autoComplete="new-password"
            aria-invalid={mismatch || undefined}
            aria-describedby={mismatch ? "settings-password-mismatch" : undefined}
            required
            className="settings-input"
          />
          {mismatch ? <p id="settings-password-mismatch" className="settings-help" data-tone="error">两次输入的密码不一致，请再核对一次。</p> : null}
        </div>
      </div>
      <div className="settings-actions">
        <button type="submit" disabled={isSubmitting || password !== confirmation || password.length < 8} aria-busy={isSubmitting} className="app-primary-cta settings-btn min-h-11">
          <KeyRound aria-hidden="true" />
          {isSubmitting ? "正在设置…" : "设置密码"}
        </button>
      </div>
      {feedback ? <p role={feedback.tone === "error" ? "alert" : "status"} className="settings-feedback" data-tone={feedback.tone}>{feedback.message}</p> : null}
    </form>
  );
}
