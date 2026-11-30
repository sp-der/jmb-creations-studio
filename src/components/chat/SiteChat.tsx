import { useEffect, useRef, useState, type FormEvent } from "react";
import { MessageCircleMore, X, Send, Loader2, ChevronLeft } from "lucide-react";
import { useRouterState } from "@tanstack/react-router";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { newGuestChat, siteChat, validGuest, type GuestChat, type SiteChat, type SiteChatMessage } from "@/lib/site-chat";
const storageKey = "jmb-site-chat-private";
const dateLabel = (value: string) => new Date(value).toLocaleString([], {month:"short",day:"numeric",hour:"numeric",minute:"2-digit"});

function Thread({ id, token = "", admin = false, onRead }: { id:string;token?:string;admin?:boolean;onRead?:()=>void }) {
  const [messages,setMessages]=useState<SiteChatMessage[]>([]);
  const [draft,setDraft]=useState("");
  const [typing,setTyping]=useState(false);
  const [loading,setLoading]=useState(true);
  const [sending,setSending]=useState(false);
  const [error,setError]=useState("");
  const [older,setOlder]=useState<SiteChatMessage[]>([]);
  const [hasOlder,setHasOlder]=useState(false);
  const [loadingOlder,setLoadingOlder]=useState(false);
  const editTime=useRef(0), posted=useRef(false), request=useRef<{id:string;body:string}|null>(null);
  const scroll=useRef<HTMLDivElement>(null), alive=useRef(true), refresh=useRef<()=>void>(()=>{}), read=useRef(onRead);
  read.current=onRead;
  const actor=admin?"admin":"customer";
  useEffect(()=>{
    alive.current=true; let busy=false; let active=true;
    const poll=async()=>{
      if(!active||busy||document.hidden)return;busy=true;
      const nowTyping=editTime.current>0&&Date.now()-editTime.current<3000;
      try {
        const r=await siteChat<{messages:SiteChatMessage[];typing:boolean}>("list",{chatId:id,token,typing:nowTyping?true:posted.current?false:null},admin);
        if(!active)return;
        posted.current=nowTyping;setMessages(r.messages);setTyping(r.typing);setHasOlder(r.messages.length===200);setError("");setLoading(false);
        const unseen=r.messages.filter(m=>m.sender!==actor&&!m.seen_at).map(m=>m.id);
        if(unseen.length){await siteChat("seen",{chatId:id,token,ids:unseen},admin);if(active)read.current?.();}
      }catch(err){if(active){setTyping(false);setLoading(false);setError(err instanceof Error?err.message:"Could not load chat.");}}
      finally{busy=false;}
    };
    refresh.current=()=>void poll();void poll();
    const timer=window.setInterval(()=>void poll(),2000);
    const visibility=()=>{editTime.current=0;if(!document.hidden)void poll();else setTyping(false);};
    document.addEventListener("visibilitychange",visibility);
    return()=>{active=false;alive.current=false;window.clearInterval(timer);document.removeEventListener("visibilitychange",visibility);refresh.current=()=>{};};
  },[id,token,admin,actor]);
  useEffect(()=>{if(scroll.current)scroll.current.scrollTop=scroll.current.scrollHeight;},[messages[messages.length-1]?.id]);
  useEffect(()=>{const el=scroll.current;if(typing&&el&&el.scrollHeight-el.scrollTop-el.clientHeight<120)el.scrollTop=el.scrollHeight;},[typing]);
  function edit(value:string){setDraft(value);const was=editTime.current>0&&Date.now()-editTime.current<3000;editTime.current=value.trim()?Date.now():0;if(!was||!value.trim())refresh.current();}
  function stop(){editTime.current=0;refresh.current();}
  async function send(ev:FormEvent){ev.preventDefault();const body=draft.trim();if(!body||sending)return;stop();setSending(true);
    if(!request.current||request.current.body!==body)request.current={id:crypto.randomUUID(),body};
    try{await siteChat("send",{chatId:id,token,requestId:request.current.id,message:body},admin);if(alive.current){setDraft("");request.current=null;refresh.current();}}
    catch(err){if(alive.current)setError(err instanceof Error?err.message:"Could not send.");}
    finally{if(alive.current)setSending(false);}
  }
  async function loadOlder(){if(loadingOlder)return;setLoadingOlder(true);try{const r=await siteChat<{messages:SiteChatMessage[]}>("list",{chatId:id,token,offset:messages.length+older.length},admin);if(alive.current){setOlder(old=>[...r.messages,...old]);setHasOlder(r.messages.length===200);const ids=r.messages.filter(m=>m.sender!==actor&&!m.seen_at).map(m=>m.id);if(ids.length){await siteChat("seen",{chatId:id,token,ids},admin);if(alive.current)read.current?.();}}}catch(err){if(alive.current)setError(err instanceof Error?err.message:"Could not load history.");}finally{if(alive.current)setLoadingOlder(false);}}
  const combined=Array.from(new Map([...older,...messages].map(m=>[m.id,m])).values());
  return <div className="flex min-h-0 flex-1 flex-col">
    <div ref={scroll} className="min-h-[140px] flex-1 space-y-3 overflow-y-auto bg-secondary/10 p-4" aria-live="polite" aria-busy={loading}>
      {hasOlder&&<Button type="button" variant="ghost" size="sm" className="w-full" disabled={loadingOlder} onClick={()=>void loadOlder()}>Load earlier messages</Button>}
      {loading&&<p className="text-center text-sm text-muted-foreground">Loading conversation…</p>}
      {!loading&&!combined.length&&<p className="text-center text-sm text-muted-foreground">No messages yet.</p>}
      {combined.map(m=><div key={m.id} className={"flex "+(m.sender===actor?"justify-end":"justify-start")}><div className={"max-w-[88%] rounded-2xl px-4 py-3 text-sm "+(m.sender===actor?"bg-gradient-plum text-primary-foreground":"border border-border bg-card")}>
        <p className="whitespace-pre-wrap break-words [overflow-wrap:anywhere]">{m.body}</p><div className="mt-2 flex flex-wrap justify-between gap-2 text-[10px] opacity-75"><span>{dateLabel(m.created_at)}</span>{m.sender===actor&&<span>{m.seen_at?"✓✓ Seen":"✓ Sent"}</span>}</div>
      </div></div>)}
      {typing&&<div className="flex items-center gap-2 text-xs text-muted-foreground"><span aria-hidden="true" className="flex items-center gap-1 rounded-2xl border border-border bg-card px-4 py-3">{[0,150,300].map(d=><span key={d} className="size-2 rounded-full bg-primary/65 motion-safe:animate-bounce" style={{animationDelay:d+"ms"}}/>)}</span>{admin?"Customer is typing…":"JMB is typing…"}</div>}
    </div>
    {error&&<p role="alert" className="px-4 py-2 text-xs text-destructive">{error}</p>}
    <form onSubmit={send} className="flex items-end gap-2 border-t border-border bg-card p-3">
      <textarea aria-label="Message" className="min-h-12 max-h-28 min-w-0 flex-1 resize-y rounded-xl border border-input bg-background p-3 text-sm" rows={2} maxLength={4000} required value={draft} onChange={e=>edit(e.target.value)} onBlur={stop} disabled={sending} placeholder={admin?"Reply to customer…":"Message JMB…"}/>
      <Button type="submit" variant="hero" size="icon" disabled={sending||loading||!draft.trim()} aria-label="Send message">{sending?<Loader2 className="animate-spin"/>:<Send/>}</Button>
    </form>
  </div>;
}

export function SiteChatWidget(){
  const pathname=useRouterState({select:s=>s.location.pathname});
  const [open,setOpen]=useState(false),[chat,setChat]=useState<GuestChat|null>(null),[ready,setReady]=useState(false);
  const [name,setName]=useState(""),[email,setEmail]=useState(""),[message,setMessage]=useState(""),[website,setWebsite]=useState("");
  const [busy,setBusy]=useState(false),[error,setError]=useState("");
  const pending=useRef<GuestChat|null>(null);
  useEffect(()=>{
    function restore(){
      const hash=window.location.hash;
      if(hash.startsWith("#jmb-chat=")){
        const [id,token]=hash.slice(10).split(".");const v={id,token};
        if(validGuest(v)){setChat(v);setOpen(true);try{sessionStorage.setItem(storageKey,JSON.stringify(v));}catch{}window.history.replaceState(window.history.state,"",window.location.pathname+window.location.search);}
      }else{try{const v=JSON.parse(sessionStorage.getItem(storageKey)||"null");if(validGuest(v))setChat(v);}catch{}}
      setReady(true);
    }
    restore();window.addEventListener("hashchange",restore);return()=>window.removeEventListener("hashchange",restore);
  },[]);
  async function submit(ev:FormEvent){ev.preventDefault();if(busy)return;setError("");setBusy(true);
    if(!pending.current)pending.current=newGuestChat();const v=pending.current;
    try{await siteChat("create",{chatId:v.id,token:v.token,name:name.trim(),email:email.trim(),message:message.trim(),website});setChat(v);try{sessionStorage.setItem(storageKey,JSON.stringify(v));}catch{}pending.current=null;setName("");setEmail("");setMessage("");}
    catch(err){setError(err instanceof Error?err.message:"Could not send. Please retry.");}
    finally{setBusy(false);}
  }
  function startNew(){setChat(null);pending.current=null;setError("");try{sessionStorage.removeItem(storageKey);}catch{}}
  if(!ready||pathname.startsWith("/admin")||pathname.startsWith("/guest/")||pathname.startsWith("/presentation"))return null;
  return <div className="fixed bottom-[max(1rem,env(safe-area-inset-bottom))] right-4 z-[70] flex flex-col items-end gap-3">
    {open&&<section aria-label="Chat with JMB" className="flex h-[min(570px,calc(100dvh-100px))] w-[min(390px,calc(100vw-2rem))] flex-col overflow-hidden rounded-[1.75rem] border border-border bg-card shadow-2xl">
      <header className="flex items-center gap-3 bg-gradient-plum px-5 py-4 text-primary-foreground"><img src="/logo.png" alt="" className="size-11 rounded-full bg-white object-contain p-1"/><div className="min-w-0 flex-1"><h2 className="font-display text-lg font-bold">Chat with JMB</h2><p className="text-xs opacity-90">Questions? We're here to help.</p></div><button type="button" aria-label="Close chat" onClick={()=>setOpen(false)} className="rounded-full p-2 hover:bg-white/15"><X className="size-5"/></button></header>
      {chat?<><div className="flex items-center justify-between gap-2 border-b border-border px-4 py-2"><span className="text-xs text-muted-foreground">Private conversation</span><Button variant="ghost" size="sm" onClick={startNew}><ChevronLeft className="size-3"/> New chat</Button></div><Thread key={chat.id} id={chat.id} token={chat.token}/></>:<form onSubmit={submit} className="min-h-0 flex-1 space-y-4 overflow-y-auto p-5"><p className="text-sm leading-relaxed text-muted-foreground">Send us a message. We'll email you a private link and notify you when we reply.</p>
        <label className="block text-sm font-bold">Name <span className="text-primary">*</span><Input className="mt-1" required maxLength={100} autoComplete="name" value={name} onChange={e=>setName(e.target.value)} disabled={busy}/></label>
        <label className="block text-sm font-bold">Email <span className="text-primary">*</span><Input className="mt-1" required type="email" maxLength={254} autoComplete="email" value={email} onChange={e=>setEmail(e.target.value)} disabled={busy}/></label>
        <label className="block text-sm font-bold">Your message <span className="text-primary">*</span><textarea className="mt-1 w-full rounded-xl border border-input bg-background p-3 text-sm" required maxLength={4000} rows={4} value={message} onChange={e=>setMessage(e.target.value)} disabled={busy} placeholder="How can we help?"/></label>
        <div className="hidden" aria-hidden="true"><input tabIndex={-1} autoComplete="off" name="website" value={website} onChange={e=>setWebsite(e.target.value)}/></div>
        {error&&<p role="alert" className="text-sm text-destructive">{error}</p>}
        <Button variant="hero" type="submit" className="w-full" disabled={busy||!name.trim()||!email.trim()||!message.trim()}>{busy?<Loader2 className="animate-spin"/>:<Send/>}{busy?"Sending…":"Start Chat"}</Button>
        <p className="text-center text-xs text-muted-foreground">All three fields are required.</p>
      </form>}
    </section>}
    <button type="button" aria-label={open?"Close website chat":"Chat with JMB"} aria-expanded={open} onClick={()=>setOpen(v=>!v)} className="grid size-14 place-items-center rounded-full bg-gradient-plum text-primary-foreground shadow-xl transition-transform hover:scale-105 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary">{open?<X className="size-6"/>:<MessageCircleMore className="size-7"/>}</button>
  </div>;
}

export function SiteChatsManager({ initialId, onRead }: { initialId?:string|null; onRead?:()=>void }){
  const [rows,setRows]=useState<SiteChat[]>([]),[selected,setSelected]=useState<string|null>(initialId||null),[search,setSearch]=useState(""),[error,setError]=useState(""),[loading,setLoading]=useState(true);
  const refresh=useRef<()=>void>(()=>{});
  useEffect(()=>{let active=true,busy=false;async function load(){if(busy||document.hidden)return;busy=true;try{const r=await siteChat<{chats:SiteChat[]}>("inbox",{},true);if(active){setRows(r.chats);setSelected(v=>v||r.chats[0]?.id||null);setError("");setLoading(false);}}catch(err){if(active){setError(err instanceof Error?err.message:"Could not load chats.");setLoading(false);}}finally{busy=false;}}refresh.current=()=>void load();void load();const timer=window.setInterval(()=>void load(),5000);return()=>{active=false;window.clearInterval(timer);refresh.current=()=>{};};},[]);
  const current=rows.find(r=>r.id===selected);
  const filtered=rows.filter(r=>(r.name+" "+r.email+" "+(r.preview||"")).toLowerCase().includes(search.toLowerCase()));
  return <div className="space-y-5"><header><p className="text-xs font-bold uppercase tracking-widest text-primary">Website inbox</p><h1 className="mt-1 text-3xl font-bold">Chats</h1><p className="mt-2 text-sm text-muted-foreground">Questions from the floating chat on your storefront. Order conversations remain in Customer Inbox.</p></header>
    {error&&<p role="alert" className="text-sm text-destructive">{error}</p>}
    <div className="grid min-w-0 items-start gap-5 lg:grid-cols-[320px_minmax(0,1fr)]">
      <aside className="min-w-0 rounded-[1.75rem] border border-border bg-card p-4 shadow-soft"><Input placeholder="Search name or email" aria-label="Search chats" value={search} onChange={e=>setSearch(e.target.value)}/><div className="mt-3 max-h-[560px] space-y-2 overflow-y-auto">
      {loading?<p className="p-3 text-sm text-muted-foreground">Loading chats…</p>:filtered.length===0?<p className="p-3 text-sm text-muted-foreground">{search?"No matching chats.":"No chat requests yet."}</p>:filtered.map(c=><button type="button" key={c.id} onClick={()=>setSelected(c.id)} className={"w-full rounded-xl border p-3 text-left "+(selected===c.id?"border-primary bg-secondary/35":"border-border")}><div className="flex items-center justify-between gap-2"><strong className="truncate text-sm">{c.name}</strong>{c.unread>0&&<span className="shrink-0 rounded-full bg-primary px-2 py-0.5 text-xs text-primary-foreground">{c.unread}</span>}</div><p className="truncate text-xs text-muted-foreground">{c.email}</p><p className="mt-2 truncate text-sm">{c.preview}</p><p className="mt-1 text-[10px] text-muted-foreground">{dateLabel(c.updated_at)}{c.email_errors>0?" · Email needs review":""}</p></button>)}
      </div></aside>
      <section className="flex h-[min(680px,75dvh)] min-h-[420px] min-w-0 flex-col overflow-hidden rounded-[1.75rem] border border-border bg-card shadow-soft">{selected?<><header className="border-b border-border bg-secondary/30 p-5"><h2 className="break-words text-lg font-bold">{current?.name||"Customer conversation"}</h2>{current&&<a className="break-all text-sm text-primary" href={"mailto:"+current.email}>{current.email}</a>}</header><Thread key={selected} id={selected} admin onRead={()=>{refresh.current();onRead?.();}}/></>:<div className="grid flex-1 place-items-center text-sm text-muted-foreground">Select a chat to reply.</div>}</section>
    </div>
  </div>;
}
