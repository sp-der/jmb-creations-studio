import { corsHeaders, json } from "../_shared/jmb.ts";
import { orderAccess } from "../_shared/order-access.ts";
import { UUID } from "../_shared/order-logic.ts";

export async function handler(req: Request): Promise<Response> {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "Method not allowed." }, 405);
  try {
    const raw = await req.text();
    if (raw.length > 2048) return json({ error: "Request too large." }, 413);
    let body;
    try { body = JSON.parse(raw); } catch { return json({ error: "Invalid JSON." }, 400); }
    if (!body || typeof body.orderId !== "string" || !UUID.test(body.orderId) ||
        typeof body.sessionId !== "string" || !UUID.test(body.sessionId) ||
        (body.typing !== null && typeof body.typing !== "boolean"))
      return json({ error: "Invalid presence request." }, 400);
    const access = await orderAccess(req, body.orderId, body.token, true, true);
    if (!access) return json({ error: "Access denied." }, 403);
    if (access.order.deleted_at) return json({ error: "Order removed." }, 410);
    const result = await access.client.rpc("jmb_order_presence_tick", {
      p_order_id: access.order.id,
      p_actor: access.admin ? "admin" : "customer",
      p_session: body.sessionId,
      p_typing: body.typing,
    });
    if (result.error) return json({ error: "Presence unavailable." }, 503);
    return json(result.data);
  } catch {
    return json({ error: "Presence unavailable." }, 503);
  }
}
Deno.serve(handler);
