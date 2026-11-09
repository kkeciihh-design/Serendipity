import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { hasAppAccess } from "./lib/access";
import { CSRF_COOKIE_NAME, SESSION_COOKIE_NAME, getCookieValue, isLocalRequest } from "./lib/request-security";
import { createCsrfToken, createSessionToken, verifySessionToken } from "./lib/security";
import { readInstanceState } from "./scripts/restore-core.mjs";
import { getDatabasePath } from "./lib/data-directory";

export function proxy(request: NextRequest) {
  if (hasAppAccess(request)) {
    const sessionCookies: { name: string; value: string; httpOnly: boolean }[] = [];
    if (request.nextUrl.pathname === "/settings" && isLocalRequest(request) && request.nextUrl.searchParams.get("locked") !== "1") {
      // Initialize a normal signed session before rendering so settings reads
      // and CSRF-protected writes work on the very first local visit.
      if (!verifySessionToken(getCookieValue(request, SESSION_COOKIE_NAME))) {
        sessionCookies.push({ name: SESSION_COOKIE_NAME, value: createSessionToken(12 * 60 * 60 * 1000), httpOnly: true });
      }
      if (!/^[A-Za-z0-9_-]{43}$/.test(getCookieValue(request, CSRF_COOKIE_NAME) ?? "")) {
        sessionCookies.push({ name: CSRF_COOKIE_NAME, value: createCsrfToken(), httpOnly: false });
      }
      for (const cookie of sessionCookies) request.cookies.set(cookie.name, cookie.value);
    }
    const headers = new Headers(request.headers);
    // Status polling reads its generation asynchronously in the route itself.
    // A synchronous read here can block an in-flight SQLite write from committing.
    if (request.nextUrl.pathname !== "/api/data-management/status") {
      headers.set("x-page-data-generation", readInstanceState(getDatabasePath()).dataGeneration);
    }
    const response = NextResponse.next({ request: { headers } });
    for (const cookie of sessionCookies) response.cookies.set({ ...cookie, sameSite: "lax", secure: false, path: "/", maxAge: 12 * 60 * 60 });
    return response;
  }

  const path = request.nextUrl.pathname;
  if (
    path === "/settings" ||
    path === "/api/settings/password" ||
    path === "/api/settings/session"
  ) {
    const headers = new Headers(request.headers);
    headers.set("x-page-data-generation", readInstanceState(getDatabasePath()).dataGeneration);
    return NextResponse.next({ request: { headers } });
  }

  if (path.startsWith("/api/")) {
    return NextResponse.json(
      { error: "请先验证个人密码。" },
      { status: 401 },
    );
  }

  const settingsUrl = request.nextUrl.clone();
  settingsUrl.pathname = "/settings";
  settingsUrl.search = "";
  return NextResponse.redirect(settingsUrl);
}

export const config = {
  // Public sample artwork must also work in Next's internal image optimizer.
  matcher: "/((?!_next/static|_next/image|images/|favicon.ico|icon.svg).*)",
};
