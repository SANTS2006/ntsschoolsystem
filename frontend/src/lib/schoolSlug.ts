import { createContext, useContext } from "react";

/** Every school lives under its own address: `/<school slug>/dashboard`, `/<school slug>/login`, ... The
 * web app also has a few top-level paths of its own (the platform console, the generic sign-in, public
 * pages and — for old bookmarks — the bare module names). A path that starts with one of these is NOT
 * a school. Keep in step with `apps/tenants/reserved.py`, which stops a school taking one of these as
 * its slug. */
export const RESERVED_PATHS = new Set([
  "academics", "admin", "admissions", "api", "apply", "assets", "assignments", "attendance", "audit",
  "change-password", "communications", "complaints", "dashboard", "discipline", "documents", "education",
  "events", "examinations", "finance", "forgot-password", "hostel", "idcards", "inventory", "library",
  "live-sessions", "login", "logout", "media", "medical", "meetings", "notifications", "parents",
  "permissions", "platform", "procurement", "quizzes", "records", "reports", "reset-password", "roles",
  "salary", "settings", "static", "staff", "students", "subjects", "timetable", "transcript", "transport",
  "two-factor", "verify-card", "verify-email", "accept-invitation", "find-school", "platform-admin", "sw.js", "manifest.webmanifest",
  "favicon.ico", "robots.txt", "my-attendance", "my-discipline", "my-documents", "my-graduation-status",
  "my-id-card", "my-lessons", "my-live-sessions", "my-medical", "my-meetings", "my-quizzes", "my-results",
  "my-staff-attendance", "my-fees", "my-salary", "my-subjects", "my-timetable", "my-transport", "health", "www", "app", "nts",
]);

/** A Platform Admin access key: the 32 letters-and-digits first segment of every Platform Admin address
 * (`/<key>/platform-admin/login`, `/<key>/platform/...`). Issued by the server (apps.platform_admin.access_keys);
 * no school may have an address of this shape. */
const PLATFORM_KEY_PATTERN = /^[A-Za-z0-9]{32}$/;

/** The Platform Admin access key a URL path starts with, or null. */
export function platformKeyFromPath(pathname: string): string | null {
  const first = pathname.split("/").filter(Boolean)[0];
  return first && PLATFORM_KEY_PATTERN.test(first) ? first : null;
}

/** The access key of the page currently open, read from the address each time (it is never copied into app
 * state or storage): the API client sends it back on every request from a Platform Admin page. */
export function currentPlatformKey(): string | null {
  return platformKeyFromPath(window.location.pathname);
}

/** A full address inside the current Platform Admin area (`/platform` -> `/<key>/platform`). */
export function platformPath(path: string): string {
  const key = currentPlatformKey();
  return key ? `/${key}${path}` : path;
}

/** The school slug a URL path belongs to, or null for the platform / generic / public pages. */
export function schoolSlugFromPath(pathname: string): string | null {
  const first = pathname.split("/").filter(Boolean)[0];
  if (!first || RESERVED_PATHS.has(first.toLowerCase()) || PLATFORM_KEY_PATTERN.test(first)) return null;
  return first;
}

/** The platform administrators' sign-in page, relative to the router — which is mounted at `/<key>` on a Platform
 * Admin address. It exists only there: without a valid key there is no platform sign-in page at all. */
export const PLATFORM_LOGIN_PATH = "/platform-admin/login";

/** Where "sign in" is for whoever is on this page: their school's own sign-in page or, on a Platform Admin
 * address, the platform one (both router-relative). Elsewhere "/login" leads back to the website. */
export function signInPath(): string {
  return currentPlatformKey() ? PLATFORM_LOGIN_PATH : "/login";
}

/** Sends a visitor who isn't signed in, outside any school and Platform Admin address, to the public website,
 * which the production server serves at "/". The local dev server has no website (its "/" is this app), so there
 * it goes to the website's own preview server instead of reloading in a loop. */
export function leaveToWebsite(): void {
  const devWebsite = (import.meta.env.VITE_WEBSITE_DEV_URL as string | undefined) ?? "http://localhost:4181/";
  goTo(import.meta.env.DEV ? devWebsite : "/", { replace: true });
}

/** The school this page is being viewed under (null for the platform console and generic pages). */
export const SchoolSlugContext = createContext<string | null>(null);

export function useSchoolSlug(): string | null {
  return useContext(SchoolSlugContext);
}

/** The full path of a page inside a school. */
export function schoolPath(slug: string, path = "/"): string {
  return `/${slug}${path.startsWith("/") ? path : `/${path}`}`;
}

/** Leaves the router for another part of the site (a different school, or the platform console). The app's
 * router is mounted under one school's address, so crossing between them needs a real page load. */
export function goTo(path: string, options: { replace?: boolean } = {}): void {
  if (options.replace) window.location.replace(path);
  else window.location.assign(path);
}
