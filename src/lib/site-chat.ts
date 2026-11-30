import { getSupabaseAnonKey, getSupabaseUrl } from "@/lib/customer-auth";
import { getAdminAuthHeaders } from "@/lib/live-catalog";
export type SiteChat = { id: string; name: string; email: string; created_at: string; updated_at: string; unread: number; preview: string; email_errors: number };
export type SiteChatMessage = { id: string; sender: "admin" | "customer"; body: string; created_at: string; seen_at: string | null };
export type GuestChat = { id: string; token: string };
export async function siteChat<T>(action: string, input: Record<string, unknown> = {}, admin = false): Promise<T> {
  const url = getSupabaseUrl(), key = getSupabaseAnonKey();
  if (!url || !key) throw new Error("Chat is unavailable. Please contact JMB.");
  const response = await fetch(url + "/functions/v1/jmb-site-chat", {
    method: "POST", headers: { ...(admin ? getAdminAuthHeaders() : {}), apikey: key, "Content-Type": "application/json" },
    body: JSON.stringify({ ...input, action, admin }), signal: AbortSignal.timeout(action === "create" || action === "send" ? 55000 : 10000),
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || "Chat unavailable. Please retry.");
  return data as T;
}
export function newGuestChat(): GuestChat {
  return { id: crypto.randomUUID(), token: Array.from(crypto.getRandomValues(new Uint8Array(32)), x => x.toString(16).padStart(2,"0")).join("") };
}
export const validGuest = (value: unknown): value is GuestChat => {
  if (!value || typeof value !== "object") return false;
  const v=value as GuestChat;
  return typeof v.id==="string" && /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(v.id) && typeof v.token==="string" && /^[a-f0-9]{64}$/.test(v.token);
};
