import { adminClient, corsHeaders, emailButton, emailShell, json, requireAdmin } from "../_shared/jmb.ts";
import { escapeHtml as e, messageText, retrySeconds, SITE, UUID } from "../_shared/order-logic.ts";
import { businessEmail } from "../_shared/order-notifications.ts";
type DB = ReturnType<typeof adminClient>;
const validEmail = /^[^\s<>@,;]+@[^\s<>@,;]+\.[^\s<>@,;]+$/;

async function drain(client: DB, chatId: string | null = null) {
  const { data, error } = await client.rpc("jmb_site_chat_claim", { p_chat: chatId });
  if (error) throw new Error("Chat notification queue unavailable.");
  for (const job of data ?? []) {
    let permanent = false;
    try {
      let payload = job.payload;
      if (!payload) {
        const [chat, message] = await Promise.all([
          client.from("jmb_site_chats").select("id,name,email").eq("id", job.chat_id).single(),
          client.from("jmb_site_chat_messages").select("body").eq("id", job.message_id).single(),
        ]);
        if (chat.error || message.error) throw new Error("Chat unavailable.");
        const c = chat.data;
        const toAdmin = job.kind.endsWith("_admin");
        const confirmation = job.kind === "confirmation";
        const subject = job.kind === "new_admin" ? "New website chat | JMB" : confirmation ? "We received your message | JMB" : toAdmin ? "New customer chat message | JMB" : "New reply from JMB";
        const recipient = toAdmin ? await businessEmail(client) : c.email;
        if (!validEmail.test(recipient)) throw new Error("Invalid notification recipient.");
        let link = SITE + "/admin?chat=" + c.id;
        if (!toAdmin) {
          const token = await client.rpc("jmb_site_chat_email_token", { p_chat: c.id });
          if (token.error || !token.data) throw new Error("Private chat link unavailable.");
          link = SITE + "/#jmb-chat=" + c.id + "." + token.data;
        }
        const intro = confirmation ? "Thanks for contacting JMB 2 Creations! Your message was received. We'll reply as soon as we can." : toAdmin ? c.name + " sent a website chat message." : "JMB 2 Creations sent you a reply.";
        const preview = confirmation ? "" : message.data.body;
        const from = Deno.env.get("JMB_FROM_EMAIL");
        if (!from) throw new Error("Sender not configured.");
        payload = { from, to: [recipient], subject, text: intro + (preview ? "\n\n" + preview : "") + "\n\n" + link,
          html: emailShell(e(subject), "<p>" + e(intro) + "</p>" + (preview ? '<div style="white-space:pre-wrap;overflow-wrap:anywhere;background:#f5effb;padding:20px;border-radius:16px">' + e(preview) + "</div>" : "") + emailButton("Open Chat & Reply", e(link))) };
      }
      const key = Deno.env.get("RESEND_API_KEY");
      if (!key) throw new Error("Email service not configured.");
      const frozen = await client.from("jmb_site_chat_outbox").update({ payload, first_attempt_at: job.first_attempt_at || new Date().toISOString() }).eq("id",job.id).eq("lease_id",job.lease_id).select("id").single();
      if (frozen.error) throw new Error("Could not reserve notification.");
      const response = await fetch("https://api.resend.com/emails", { method:"POST", headers:{Authorization:"Bearer "+key,"Content-Type":"application/json","Idempotency-Key":"jmb-site-chat-"+job.id},body:JSON.stringify(payload),signal:AbortSignal.timeout(10000) });
      if (!response.ok) { permanent = response.status >= 400 && response.status < 500 && ![408,409,429].includes(response.status); throw new Error("Resend HTTP "+response.status); }
      const result = await response.json();
      if (!result.id) throw new Error("Missing provider receipt.");
      const saved = await client.from("jmb_site_chat_outbox").update({state:"sent",provider_id:result.id,sent_at:new Date().toISOString(),lease_until:null,last_error:null}).eq("id",job.id).eq("lease_id",job.lease_id).select("id").single();
      if (saved.error) throw new Error("Notification acknowledgement unavailable.");
    } catch (err) {
      await client.from("jmb_site_chat_outbox").update({state:permanent?"needs_review":"pending",lease_until:null,last_error:err instanceof Error?err.message:"Delivery failed",next_attempt_at:new Date(Date.now()+retrySeconds(job.attempts)*1000).toISOString()}).eq("id",job.id).eq("lease_id",job.lease_id);
    }
  }
}
async function tryDrain(client: DB, id: string) { try { await drain(client,id); } catch { /* Durable queue retries via cron. */ } }
export async function handler(req: Request) {
  const cors = {...corsHeaders,"Access-Control-Allow-Headers":corsHeaders["Access-Control-Allow-Headers"]+", x-jmb-worker"};
  if(req.method==="OPTIONS")return new Response("ok",{headers:cors});
  if(req.method!=="POST")return json({error:"Method not allowed."},405);
  try {
    const raw=await req.text();
    if(raw.length>24000)return json({error:"Request too large."},413);
    let b;try{b=JSON.parse(raw);}catch{return json({error:"Invalid JSON."},400);}
    if(!b||typeof b!=="object"||Array.isArray(b))return json({error:"Invalid request."},400);
    const client=adminClient();
    if(b.action==="worker"){
      const a=await client.rpc("jmb_notification_worker_authorized",{p_key:req.headers.get("x-jmb-worker")||""});
      if(a.error||a.data!==true)return json({error:"Unauthorized."},401);
      await drain(client);return json({ok:true});
    }
    if(b.action==="create"){
      if(b.website || typeof b.chatId!=="string"||!UUID.test(b.chatId)||typeof b.token!=="string"||!/^[a-f0-9]{64}$/.test(b.token)||typeof b.email!=="string"||b.email.length>254||!validEmail.test(b.email.trim()))return json({error:"Enter your name, email and first message."},400);
      let name:string,body:string;try{name=messageText(b.name,100);body=messageText(b.message);}catch{return json({error:"Enter your name, email and first message."},400);}
      const result=await client.rpc("jmb_site_chat_create",{p_chat:b.chatId,p_token:b.token,p_name:name,p_email:b.email.trim().toLowerCase(),p_message:body});
      if(result.error)return json({error:result.error.message.includes("Too many")?"Too many requests. Try again later.":"Could not create chat. Please retry."},result.error.message.includes("Too many")?429:409);
      await tryDrain(client,b.chatId);return json({chatId:b.chatId,created:true});
    }
    let actor="customer";
    if(b.admin===true||b.action==="inbox"){try{await requireAdmin(req);actor="admin";}catch{return json({error:"Admin sign-in required."},403);}}
    if(b.action==="inbox"){
      const r=await client.rpc("jmb_site_chat_inbox");if(r.error)throw new Error("Inbox unavailable.");return json({chats:r.data});
    }
    if(typeof b.chatId!=="string"||!UUID.test(b.chatId))return json({error:"Invalid chat."},400);
    if(actor!=="admin"){
      if(typeof b.token!=="string"||!/^[a-f0-9]{64}$/.test(b.token))return json({error:"Access denied."},403);
      const r=await client.rpc("jmb_site_chat_authorized",{p_chat:b.chatId,p_token:b.token});if(r.error||r.data!==true)return json({error:"Access denied."},403);
    }
    const chat=await client.from("jmb_site_chats").select("id,name,email,admin_typing_until,customer_typing_until").eq("id",b.chatId).maybeSingle();
    if(chat.error||!chat.data)return json({error:"Chat unavailable."},404);
    if(b.action==="send"){
      if(typeof b.requestId!=="string"||!UUID.test(b.requestId))return json({error:"Invalid message ID."},400);
      let body:string;try{body=messageText(b.message);}catch{return json({error:"Enter a message (1–4000 characters)."},400);}
      const r=await client.rpc("jmb_site_chat_send",{p_chat:b.chatId,p_id:b.requestId,p_actor:actor,p_body:body});
      if(r.error)return json({error:r.error.message.includes("Too many")?"Too many messages. Try again shortly.":"Could not send. Please retry."},r.error.message.includes("Too many")?429:409);
      await tryDrain(client,b.chatId);return json({saved:true});
    }
    if(b.action==="seen"){
      if(!Array.isArray(b.ids)||b.ids.length>200||b.ids.some((id:unknown)=>typeof id!=="string"||!UUID.test(id)))return json({error:"Invalid message IDs."},400);
      if(b.ids.length){const r=await client.from("jmb_site_chat_messages").update({seen_at:new Date().toISOString()}).eq("chat_id",b.chatId).neq("sender",actor).is("seen_at",null).in("id",b.ids);if(r.error)throw new Error("Read status unavailable.");}
      return json({ok:true});
    }
    if(b.action==="list"){
      if(b.typing===true||b.typing===false){
        const column=actor==="admin"?"admin_typing_until":"customer_typing_until";
        const r=await client.from("jmb_site_chats").update({[column]:b.typing?new Date(Date.now()+5000).toISOString():null}).eq("id",b.chatId);
        if(r.error)throw new Error("Typing status unavailable.");
      }
      const offset=Number.isSafeInteger(b.offset)&&b.offset>=0&&b.offset<=100000?b.offset:0;
      const r=await client.from("jmb_site_chat_messages").select("id,sender,body,created_at,seen_at").eq("chat_id",b.chatId).order("created_at",{ascending:false}).order("id",{ascending:false}).range(offset,offset+199);
      if(r.error)throw new Error("Conversation unavailable.");
      const until=actor==="admin"?chat.data.customer_typing_until:chat.data.admin_typing_until;
      return json({messages:r.data.reverse(),typing:Boolean(until&&Date.parse(until)>Date.now()),name:chat.data.name});
    }
    return json({error:"Unknown action."},400);
  }catch{return json({error:"Chat service unavailable. Please retry."},503);}
}
Deno.serve(handler);
