"use client";

import { AlertTriangle, Bell, BellRing, CheckCircle2, Info, X, XCircle } from "lucide-react";
import { useRouter } from "next/navigation";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";

export interface AppNotification { id: string; kind: string; title: string; body: string | null; href: string | null; tone: string; createdAt: string; read: boolean }
interface Ctx {
  items: AppNotification[];
  unread: number;
  open: boolean;
  setOpen: (v: boolean) => void;
  markRead: (ids: string[] | "all") => Promise<void>;
  go: (n: AppNotification) => void;
  permission: NotificationPermission | "unsupported";
  askPermission: () => Promise<void>;
}
const NotificationContext = createContext<Ctx | null>(null);
export const useNotifications = (): Ctx => {
  const c = useContext(NotificationContext);
  if (!c) throw new Error("useNotifications needs <NotificationProvider>");
  return c;
};

const TOASTED_KEY = "xs:notif:toasted";
const readToasted = (): string[] => { try { return JSON.parse(window.localStorage.getItem(TOASTED_KEY) ?? "[]") as string[]; } catch { return []; } };
const writeToasted = (ids: string[]) => { try { window.localStorage.setItem(TOASTED_KEY, JSON.stringify(ids.slice(-200))); } catch { /* private mode */ } };
const FRESH_MS = 15 * 60_000;
const TONE = {
  ok: { ring: "border-emerald-200 bg-emerald-50", icon: CheckCircle2, color: "text-emerald-600" },
  info: { ring: "border-indigo-200 bg-white", icon: Info, color: "text-indigo-600" },
  warn: { ring: "border-amber-200 bg-amber-50", icon: AlertTriangle, color: "text-amber-600" },
  error: { ring: "border-rose-200 bg-rose-50", icon: XCircle, color: "text-rose-600" },
} as const;
const toneOf = (t: string) => TONE[(t in TONE ? t : "info") as keyof typeof TONE];
export const ago = (iso: string): string => {
  const s = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 1000));
  return s < 60 ? "just now" : s < 3600 ? `${Math.round(s / 60)} min ago` : s < 86400 ? `${Math.round(s / 3600)} h ago` : `${Math.round(s / 86400)} d ago`;
};

/**
 * Platform-wide notifications for the signed-in HR. Every page polls the server (faster while the tab is visible), so sourcing / analysis that
 * finishes while the HR is anywhere in the platform shows up as a pop-up, in the bell, and, when the tab is in the background, as a desktop
 * notification plus a flashing tab title. Nothing here is page-specific.
 */
export function NotificationProvider({ children }: { children: ReactNode }) {
  const router = useRouter();
  const [items, setItems] = useState<AppNotification[]>([]);
  const [unread, setUnread] = useState(0);
  const [open, setOpen] = useState(false);
  const [toasts, setToasts] = useState<AppNotification[]>([]);
  const [permission, setPermission] = useState<NotificationPermission | "unsupported">("unsupported");
  const toasted = useRef<Set<string>>(new Set());
  const baseTitle = useRef<string>("");
  const flash = useRef<ReturnType<typeof setInterval> | null>(null);
  const hiddenCount = useRef(0);
  const stopped = useRef(false);

  useEffect(() => {
    toasted.current = new Set(readToasted());
    baseTitle.current = document.title;
    setPermission(typeof Notification === "undefined" ? "unsupported" : Notification.permission);
  }, []);

  const stopFlash = useCallback(() => {
    if (flash.current) clearInterval(flash.current);
    flash.current = null;
    hiddenCount.current = 0;
    if (baseTitle.current) document.title = baseTitle.current;
  }, []);
  const startFlash = useCallback((label: string) => {
    hiddenCount.current += 1;
    if (flash.current) return;
    baseTitle.current = document.title.replace(/^\(\d+\) 🔔 /, "");
    let on = false;
    flash.current = setInterval(() => {
      on = !on;
      document.title = on ? `(${hiddenCount.current}) 🔔 ${label}` : baseTitle.current;
    }, 1200);
  }, []);
  useEffect(() => {
    const visible = () => { if (!document.hidden) stopFlash(); };
    document.addEventListener("visibilitychange", visible);
    window.addEventListener("focus", visible);
    return () => { document.removeEventListener("visibilitychange", visible); window.removeEventListener("focus", visible); };
  }, [stopFlash]);

  const go = useCallback((n: AppNotification) => {
    setToasts((t) => t.filter((x) => x.id !== n.id));
    void fetch("/api/notifications", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ids: [n.id] }) }).catch(() => {});
    setItems((list) => list.map((x) => (x.id === n.id ? { ...x, read: true } : x)));
    setUnread((u) => Math.max(0, u - (n.read ? 0 : 1)));
    setOpen(false);
    if (n.href) router.push(n.href);
  }, [router]);

  /** A notification the HR has not been shown yet: pop-up, and (tab in the background) desktop alert + flashing title. */
  const announce = useCallback((n: AppNotification) => {
    if (toasted.current.has(n.id) || n.read) return;
    toasted.current.add(n.id);
    writeToasted([...toasted.current]);
    setToasts((t) => [n, ...t.filter((x) => x.id !== n.id)].slice(0, 4));
    if (document.hidden) {
      startFlash(n.title);
      if (typeof Notification !== "undefined" && Notification.permission === "granted") {
        try {
          const d = new Notification(n.title, { body: n.body ?? undefined, tag: n.id });
          d.onclick = () => { window.focus(); if (n.href) router.push(n.href); d.close(); };
        } catch { /* some browsers only allow notifications from a service worker */ }
      }
    }
  }, [router, startFlash]);

  const apply = useCallback((data: { notifications: AppNotification[]; unread: number }) => {
    setItems(data.notifications);
    setUnread(data.unread);
    const now = Date.now();
    for (const n of [...data.notifications].reverse()) if (!n.read && now - new Date(n.createdAt).getTime() < FRESH_MS) announce(n);
  }, [announce]);

  const poll = useCallback(async () => {
    if (stopped.current) return;
    try {
      const r = await fetch("/api/notifications", { cache: "no-store" });
      if (r.status === 401) { stopped.current = true; return; }
      if (r.ok) apply((await r.json()) as { notifications: AppNotification[]; unread: number });
    } catch { /* offline: try again next time */ }
  }, [apply]);

  useEffect(() => {
    void poll();
    let timer: ReturnType<typeof setTimeout>;
    const tick = () => { void poll(); timer = setTimeout(tick, document.hidden ? 15_000 : 6_000); };
    timer = setTimeout(tick, 6_000);
    const wake = () => { if (!document.hidden) void poll(); };
    document.addEventListener("visibilitychange", wake);
    return () => { clearTimeout(timer); document.removeEventListener("visibilitychange", wake); };
  }, [poll]);

  // A notification that came back inside an API answer (for example the reminder after shortlisting) is shown at once, not at the next poll.
  useEffect(() => {
    const on = (e: Event) => {
      const n = (e as CustomEvent<AppNotification>).detail;
      if (!n?.id) return;
      setItems((l) => [n, ...l.filter((x) => x.id !== n.id)].slice(0, 30));
      setUnread((u) => u + 1);
      announce(n);
    };
    window.addEventListener("xs:notify", on);
    return () => window.removeEventListener("xs:notify", on);
  }, [announce]);

  // Pop-ups go away by themselves (reminders stay a little longer); the bell keeps them.
  useEffect(() => {
    if (!toasts.length) return;
    const t = setTimeout(() => setToasts((l) => l.slice(0, -1)), toasts[toasts.length - 1]?.kind === "status_reminder" ? 20_000 : 12_000);
    return () => clearTimeout(t);
  }, [toasts]);

  const markRead = useCallback(async (ids: string[] | "all") => {
    setItems((l) => l.map((x) => (ids === "all" || ids.includes(x.id) ? { ...x, read: true } : x)));
    setUnread((u) => (ids === "all" ? 0 : Math.max(0, u - ids.length)));
    await fetch("/api/notifications", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(ids === "all" ? { all: true } : { ids }) }).catch(() => {});
  }, []);

  const askPermission = useCallback(async () => {
    if (typeof Notification === "undefined") return;
    setPermission(await Notification.requestPermission());
  }, []);

  const value = useMemo<Ctx>(() => ({ items, unread, open, setOpen, markRead, go, permission, askPermission }), [items, unread, open, markRead, go, permission, askPermission]);
  return (
    <NotificationContext.Provider value={value}>
      {children}
      <div aria-live="polite" role="region" aria-label="Notifications" className="pointer-events-none fixed bottom-4 right-4 z-[80] flex w-[min(24rem,calc(100vw-2rem))] flex-col gap-2">
        {toasts.map((n) => {
          const t = toneOf(n.tone);
          const Icon = t.icon;
          return (
            <div key={n.id} role="status" className={`pointer-events-auto rounded-xl border p-3 shadow-lg ${t.ring}`}>
              <div className="flex items-start gap-2.5">
                <Icon className={`mt-0.5 size-4 shrink-0 ${t.color}`} aria-hidden="true" />
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-semibold text-zinc-950">{n.title}</p>
                  {n.body && <p className="mt-0.5 text-xs text-zinc-700">{n.body}</p>}
                  <div className="mt-2 flex gap-2">
                    {n.href && <button type="button" className="rounded-md bg-accent px-2.5 py-1 text-xs font-medium text-white hover:bg-accent-strong" onClick={() => go(n)}>{n.kind === "status_reminder" ? "Update status" : "Open"}</button>}
                    <button type="button" className="rounded-md px-2.5 py-1 text-xs font-medium text-zinc-600 hover:bg-black/5" onClick={() => { setToasts((l) => l.filter((x) => x.id !== n.id)); void markRead([n.id]); }}>{n.kind === "status_reminder" ? "Not now" : "Dismiss"}</button>
                  </div>
                </div>
                <button type="button" aria-label="Close" className="rounded p-0.5 text-zinc-500 hover:bg-black/5" onClick={() => setToasts((l) => l.filter((x) => x.id !== n.id))}><X className="size-3.5" aria-hidden="true" /></button>
              </div>
            </div>
          );
        })}
      </div>
    </NotificationContext.Provider>
  );
}

/** The bell in the sidebar: unread count and the list. */
export function NotificationBell() {
  const { items, unread, open, setOpen, markRead, go, permission, askPermission } = useNotifications();
  const Icon = unread > 0 ? BellRing : Bell;
  return (
    <div className="relative px-2">
      <button type="button" onClick={() => setOpen(!open)} aria-haspopup="dialog" aria-expanded={open} title="Notifications" className="relative flex h-9 w-full items-center gap-2.5 rounded-lg px-2.5 text-sm text-zinc-600 hover:bg-zinc-100 hover:text-zinc-950">
        <span className="relative"><Icon className={`size-4 shrink-0 ${unread > 0 ? "text-accent" : ""}`} aria-hidden="true" />{unread > 0 && <span className="absolute -right-1.5 -top-1.5 grid min-w-4 place-items-center rounded-full bg-rose-600 px-1 text-[10px] font-semibold leading-4 text-white" aria-label={`${unread} unread`}>{unread > 9 ? "9+" : unread}</span>}</span>
        <span className="hidden md:block">Notifications</span>
      </button>
      {open && (
        <div role="dialog" aria-label="Notifications" className="fixed left-16 top-14 z-[70] w-[min(24rem,calc(100vw-5rem))] rounded-xl border border-zinc-200 bg-white shadow-xl md:left-60">
          <div className="flex items-center justify-between border-b border-zinc-100 px-3 py-2">
            <b className="text-sm text-zinc-950">Notifications</b>
            <span className="flex items-center gap-3">
              {unread > 0 && <button type="button" className="text-xs font-medium text-accent hover:underline" onClick={() => void markRead("all")}>Mark all read</button>}
              <button type="button" aria-label="Close" className="text-zinc-500 hover:text-zinc-900" onClick={() => setOpen(false)}><X className="size-4" aria-hidden="true" /></button>
            </span>
          </div>
          {permission === "default" && (
            <div className="border-b border-zinc-100 bg-indigo-50 px-3 py-2 text-xs text-indigo-900">
              Get an alert even when this tab is in the background.{" "}
              <button type="button" className="font-semibold underline" onClick={() => void askPermission()}>Turn on desktop alerts</button>
            </div>
          )}
          {permission === "denied" && <p className="border-b border-zinc-100 bg-amber-50 px-3 py-2 text-xs text-amber-900">Desktop alerts are blocked in this browser. You still get pop-ups and a flashing tab title.</p>}
          <ul className="max-h-[60vh] overflow-y-auto">
            {items.length === 0 && <li className="px-3 py-6 text-center text-sm text-zinc-500">Nothing yet. You are told here when sourcing or analysis finishes.</li>}
            {items.map((n) => {
              const t = toneOf(n.tone);
              const I = t.icon;
              return (
                <li key={n.id}>
                  <button type="button" onClick={() => go(n)} className={`flex w-full items-start gap-2.5 px-3 py-2.5 text-left hover:bg-zinc-50 ${n.read ? "" : "bg-indigo-50/40"}`}>
                    <I className={`mt-0.5 size-4 shrink-0 ${t.color}`} aria-hidden="true" />
                    <span className="min-w-0 flex-1">
                      <span className={`block text-sm ${n.read ? "text-zinc-700" : "font-semibold text-zinc-950"}`}>{n.title}</span>
                      {n.body && <span className="block text-xs text-zinc-600">{n.body}</span>}
                      <span className="block text-[11px] text-zinc-400">{ago(n.createdAt)}</span>
                    </span>
                    {!n.read && <span className="mt-1.5 size-2 shrink-0 rounded-full bg-accent" aria-hidden="true" />}
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </div>
  );
}
