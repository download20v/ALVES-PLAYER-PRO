import express from "express";
import crypto from "node:crypto";
import dns from "node:dns/promises";
import net from "node:net";
import ipaddr from "ipaddr.js";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const app = express();
const PORT = process.env.PORT || 10000;
const ROOT = path.dirname(fileURLToPath(import.meta.url));
const ALLOWED_ORIGINS = new Set(["https://alves-pro-preview.onrender.com"]);
app.use((req,res,next)=>{
  const origin=req.headers.origin;
  if(origin && ALLOWED_ORIGINS.has(origin)){
    res.setHeader('Access-Control-Allow-Origin',origin);
    res.setHeader('Vary','Origin');
    res.setHeader('Access-Control-Allow-Methods','GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers','Content-Type, Authorization, Range');
    res.setHeader('Access-Control-Expose-Headers','Accept-Ranges, Content-Length, Content-Range, Content-Type');
  }
  if(req.method==='OPTIONS') return res.sendStatus(origin && ALLOWED_ORIGINS.has(origin)?204:403);
  next();
});
app.disable("x-powered-by");
app.use((req,res,next)=>{
  res.setHeader("X-Content-Type-Options","nosniff");
  res.setHeader("Referrer-Policy","strict-origin-when-cross-origin");
  res.setHeader("Permissions-Policy","camera=(), microphone=(), geolocation=()");
  res.setHeader("Cross-Origin-Opener-Policy","same-origin");
  // Report-only first: the legacy single-file UI still uses inline scripts and vetted HTTPS CDNs.
  res.setHeader("Content-Security-Policy-Report-Only","default-src 'self' https: data: blob:; script-src 'self' 'unsafe-inline' https:; style-src 'self' 'unsafe-inline' https:; img-src 'self' https: data: blob:; media-src 'self' https: blob:; connect-src 'self' https:; object-src 'none'; base-uri 'self'; frame-ancestors 'none'");
  next();
});
app.use(express.json({limit:"8kb"}));

const hits = new Map();
function rateLimit(req,res,next){
  const key = req.ip || "unknown";
  const now = Date.now();
  const entry = hits.get(key) || {start:now,count:0};
  if(now-entry.start > 60000){entry.start=now;entry.count=0;}
  entry.count++;
  hits.set(key,entry);
  if(entry.count > 180) return res.status(429).json({error:"Muitas solicitações. Aguarde um minuto."});
  next();
}
app.use("/api",rateLimit);

function isPublicAddress(value){
  try {
    const addr = ipaddr.process(value);
    return addr.range() === "unicast";
  } catch { return false; }
}
async function validateTarget(raw){
  let u;
  try { u = new URL(String(raw || "")); } catch { throw new Error("URL inválida."); }
  if(!["http:","https:"].includes(u.protocol)) throw new Error("Use um endereço HTTP ou HTTPS.");
  if(u.username || u.password) { /* credenciais em URL são permitidas para provedores IPTV */ }
  if(!u.hostname || u.hostname==="localhost" || u.hostname.endsWith(".local")) throw new Error("Endereço de servidor não permitido.");
  const host = u.hostname.replace(/^\[|\]$/g,"");
  let addresses;
  if(net.isIP(host)) addresses=[{address:host}];
  else addresses=await dns.lookup(host,{all:true,verbatim:true});
  if(!addresses.length || addresses.some(x=>!isPublicAddress(x.address))) throw new Error("O endereço do servidor não é público ou não pode ser acessado.");
  return u;
}
async function safeFetch(raw, options={}, redirects=0){
  const u = await validateTarget(raw);
  const response = await fetch(u,{...options,redirect:"manual",...(options.timeout===0?{}:{signal:AbortSignal.timeout(options.timeout || 30000)})});
  if([301,302,303,307,308].includes(response.status)){
    if(redirects>=4) throw new Error("O servidor redirecionou muitas vezes.");
    const loc=response.headers.get("location");
    if(!loc) throw new Error("Redirecionamento inválido.");
    const next=new URL(loc,u).toString();
    return safeFetch(next,options,redirects+1);
  }
  return response;
}
app.get("/api/health",(req,res)=>res.json({ok:true,service:"ALVES PRO API",version:"1.1.0"}));

const XTREAM_ACTIONS=new Set([
  "get_live_categories","get_live_streams",
  "get_vod_categories","get_vod_streams","get_vod_info",
  "get_series_categories","get_series","get_series_info"
]);
app.post("/api/xtream",async(req,res)=>{
  try{
    const base=String(req.body?.base||"").trim();
    const username=String(req.body?.username||"");
    const password=String(req.body?.password||"");
    const action=String(req.body?.action||"");
    const params=req.body?.params&&typeof req.body.params==="object"&&!Array.isArray(req.body.params)?req.body.params:{};
    if(!username||!password) return res.status(400).json({error:"Informe usuário e senha do provedor."});
    if(username.length>256||password.length>512) return res.status(400).json({error:"Credenciais com tamanho inválido."});
    const target=await validateTarget(base);
    target.pathname=target.pathname.replace(/\/+$/,"")+"/player_api.php";
    target.search="";
    target.searchParams.set("username",username);
    target.searchParams.set("password",password);
    if(action){
      if(!XTREAM_ACTIONS.has(action)) return res.status(400).json({error:"Ação Xtream não permitida."});
      target.searchParams.set("action",action);
    }
    for(const [key,value] of Object.entries(params)){
      if(!["category_id","vod_id","series_id","episode_id"].includes(key)) continue;
      target.searchParams.set(key,String(value));
    }
    const upstream=await safeFetch(target.toString(),{
      method:"GET",
      headers:{accept:"application/json, text/plain, */*","user-agent":"ALVES-PRO/1.1"},
      timeout:45000
    });
    if(!upstream.ok){await upstream.body?.cancel();return res.status(502).json({error:"O provedor respondeu com HTTP "+upstream.status+"."});}
    const raw=await upstream.text();
    if(!raw.trim()) return res.status(502).json({error:"O provedor retornou uma resposta vazia. Confira servidor, usuário e senha."});
    let data;
    try{data=JSON.parse(raw)}catch{return res.status(502).json({error:"Resposta inválida do provedor. Confira se o endereço é o servidor Xtream correto."});}
    if(data?.user_info&&Number(data.user_info.auth)===0) return res.status(401).json({error:"Usuário ou senha não reconhecidos pelo provedor."});
    res.set("Cache-Control","no-store").json(data);
  }catch(e){res.status(502).json({error:e.message||"Falha ao consultar o provedor Xtream."});}
});

app.post("/api/text",async(req,res)=>{
  try{
    const target=await validateTarget(req.body?.url);
    const upstream=await safeFetch(target.toString(),{
      method:"GET",
      headers:{accept:"application/vnd.apple.mpegurl, application/x-mpegURL, text/plain, application/json, */*","user-agent":"ALVES-PRO/1.0"},
      timeout:90000
    });
    if(!upstream.ok){await upstream.body?.cancel();return res.status(502).json({error:"O servidor da lista respondeu com HTTP "+upstream.status+"."});}
    const type=upstream.headers.get("content-type")||"text/plain; charset=utf-8";
    const maxBytes=150*1024*1024;
    const declared=Number(upstream.headers.get("content-length")||0);
    if(declared>maxBytes){await upstream.body?.cancel();return res.status(413).json({error:"A lista excede o limite de 150 MB."});}
    const chunks=[];let total=0;
    if(upstream.body){
      for await (const chunk of upstream.body){
        total+=chunk.byteLength;
        if(total>maxBytes){await upstream.body.cancel().catch(()=>{});return res.status(413).json({error:"A lista excede o limite de 150 MB."});}
        chunks.push(Buffer.from(chunk));
      }
    }
    const body=Buffer.concat(chunks,total).toString("utf8");
    if(!body.trim()) return res.status(502).json({error:"O provedor respondeu sem conteúdo."});
    res.set("Content-Type",type).set("Cache-Control","no-store").send(body);
  }catch(e){const timed=/timed out|timeout|abort/i.test(String(e.message||""));res.status(timed?504:502).json({error:timed?"O servidor da lista não respondeu dentro de 90 segundos. Verifique o link com o provedor.":(e.message||"Falha ao consultar o servidor da lista.")});}
});

app.get("/api/stream",async(req,res)=>{
  let upstream;
  try{
    const raw=req.query.u;
    if(typeof raw!=="string" || !raw) return res.status(400).json({error:"URL de transmissão ausente."});
    const headers={"user-agent":"ALVES-PRO/1.0","accept":"*/*"};
    if(req.headers.range) headers.range=req.headers.range;
    // Sem timeout de duração: transmissões longas não podem abortar após 60 segundos.
    upstream=await safeFetch(raw,{method:"GET",headers,timeout:0});
    if(!upstream.ok && upstream.status!==206){await upstream.body?.cancel();return res.status(502).json({error:"Falha no fluxo do provedor: HTTP "+upstream.status});}
    const type=upstream.headers.get("content-type")||"application/octet-stream";
    const isManifest=/mpegurl/i.test(type)||/\.m3u8(?:$|\?)/i.test(raw);
    if(isManifest){
      const text=await upstream.text();
      if(text.length>10*1024*1024) return res.status(502).json({error:"Manifesto HLS muito grande."});
      const manifestUrl=upstream.url||raw;
      const proxy=(uri)=>"/api/stream?u="+encodeURIComponent(new URL(uri,manifestUrl).toString());
      const rewritten=text.split(/\r?\n/).map(line=>{
        const t=line.trim();
        if(!t) return line;
        if(t.startsWith("#")){
          return line.replace(/URI="([^"]+)"/g,(_m,uri)=>'URI="'+proxy(uri)+'"');
        }
        return proxy(t);
      }).join("\n");
      return res.status(upstream.status).set("Content-Type","application/vnd.apple.mpegurl").set("Cache-Control","no-store").send(rewritten);
    }
    for(const h of ["content-type","content-length","content-range","accept-ranges","last-modified","etag"]) {
      const v=upstream.headers.get(h); if(v) res.set(h,v);
    }
    res.status(upstream.status).set("Cache-Control","no-store");
    if(!upstream.body) return res.end();
    await pipeline(Readable.fromWeb(upstream.body),res);
  }catch(e){
    if(upstream?.body) await upstream.body.cancel().catch(()=>{});
    if(!res.headersSent) res.status(502).json({error:e.message||"Falha ao abrir transmissão."});
    else if(!res.destroyed) res.destroy();
  }
});


// ALVES PRO — commercial plans, Mercado Pago checkout/webhooks and admin API.
// Private credentials are read only from Render environment variables.
const SUPABASE_URL = (process.env.SUPABASE_URL || "https://becjnlcjrodcznucnaeg.supabase.co").replace(/\/+$/,"");
const SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || "";
const SUPABASE_PUBLIC_KEY = process.env.SUPABASE_PUBLISHABLE_KEY || process.env.SUPABASE_ANON_KEY || "";
const MP_ACCESS_TOKEN = process.env.MP_ACCESS_TOKEN || "";
const MP_WEBHOOK_SECRET = process.env.MP_WEBHOOK_SECRET || "";
const ADMIN_EMAIL = String(process.env.ADMIN_EMAIL || "").trim().toLowerCase();
const APP_URL = "https://alves-pro-preview.onrender.com";
const PLAN_CATALOG = {
  monthly: {label:"Mensal", months:1, amount:14.90},
  quarterly: {label:"Trimestral", months:3, amount:44.70},
  semiannual: {label:"Semestral", months:6, amount:89.40},
  annual: {label:"Anual", months:12, amount:178.80}
};
async function sbRequest(path, options={}) {
  if(!SUPABASE_SERVICE_ROLE_KEY) throw new Error("O banco seguro ainda não foi configurado no servidor.");
  const response=await fetch(SUPABASE_URL+"/rest/v1/"+path,{
    ...options,
    headers:{
      apikey:SUPABASE_SERVICE_ROLE_KEY,
      Authorization:"Bearer "+SUPABASE_SERVICE_ROLE_KEY,
      "Content-Type":"application/json",
      Prefer:"return=representation",
      ...(options.headers||{})
    },
    signal:AbortSignal.timeout(20000)
  });
  const raw=await response.text(); let data=null;
  try{data=raw?JSON.parse(raw):null}catch{data=raw}
  if(!response.ok) throw new Error(data?.message||data?.error_description||"Falha ao consultar o banco seguro.");
  return data;
}
async function verifyCustomer(req,res,next){
  try{
    const token=String(req.headers.authorization||"").replace(/^Bearer\s+/i,"");
    if(!token)return res.status(401).json({error:"Entre na sua conta ALVES PRO."});
    const key=SUPABASE_PUBLIC_KEY||SUPABASE_SERVICE_ROLE_KEY;
    if(!key)return res.status(503).json({error:"O serviço de contas ainda não foi configurado no servidor."});
    const response=await fetch(SUPABASE_URL+"/auth/v1/user",{headers:{apikey:key,Authorization:"Bearer "+token},signal:AbortSignal.timeout(12000)});
    if(!response.ok)return res.status(401).json({error:"Sua sessão expirou. Entre novamente."});
    const user=await response.json();
    if(!user?.id||!user?.email)return res.status(401).json({error:"Não foi possível validar sua conta."});
    req.customer={id:user.id,email:user.email,emailConfirmed:!!(user.email_confirmed_at||user.confirmed_at)};
    req.isAdmin=!!ADMIN_EMAIL&&user.email.toLowerCase()===ADMIN_EMAIL;
    next();
  }catch(e){res.status(503).json({error:e.message||"Não foi possível validar sua conta."});}
}
function mpHeaders(){
  if(!MP_ACCESS_TOKEN)throw new Error("Pagamentos ainda não ativados. O administrador precisa configurar o Mercado Pago no servidor.");
  return {Authorization:"Bearer "+MP_ACCESS_TOKEN,"Content-Type":"application/json"};
}
async function mpRequest(path,body){
  const response=await fetch("https://api.mercadopago.com"+path,{method:"POST",headers:mpHeaders(),body:JSON.stringify(body),signal:AbortSignal.timeout(20000)});
  const data=await response.json().catch(()=>({}));
  if(!response.ok)throw new Error(data.message||data.error||"O Mercado Pago não aceitou a solicitação.");
  return data;
}
async function mpGet(path){
  const response=await fetch("https://api.mercadopago.com"+path,{headers:mpHeaders(),signal:AbortSignal.timeout(20000)});
  const data=await response.json().catch(()=>({}));
  if(!response.ok)throw new Error(data.message||data.error||"Não foi possível consultar o pagamento no Mercado Pago.");
  return data;
}
function addMonths(date,months){const d=new Date(date),day=d.getDate();d.setMonth(d.getMonth()+months);if(d.getDate()<day)d.setDate(0);return d;}
async function saveSubscription(userId,plan,status,mpId=null){
  const p=PLAN_CATALOG[plan]||{months:1};
  const now=new Date();
  const current=await sbRequest("alves_subscriptions?select=expires_at&user_id=eq."+encodeURIComponent(userId)+"&status=eq.active&order=expires_at.desc&limit=1");
  const base=current?.[0]?.expires_at&&new Date(current[0].expires_at)>now?new Date(current[0].expires_at):now;
  const expires=addMonths(base,p.months);
  return sbRequest("alves_subscriptions?on_conflict=user_id",{method:"POST",headers:{"Prefer":"resolution=merge-duplicates,return=representation"},body:JSON.stringify({user_id:userId,plan,status,starts_at:now.toISOString(),expires_at:expires.toISOString(),mp_preapproval_id:mpId,updated_at:now.toISOString()})});
}
app.get("/api/billing/plans",(req,res)=>res.json({
  trialDays:0,currency:"BRL",
  plans:Object.entries(PLAN_CATALOG).map(([id,p])=>({id,label:p.label,months:p.months,amount:p.amount,formatted:"R$ "+p.amount.toFixed(2).replace(".",",")})),
  recurring:{id:"monthly_recurring",label:"Mensal recorrente",amount:14.90,formatted:"R$ 14,90/mês",paymentMethod:"cartão"}
}));
app.get("/api/billing/status",verifyCustomer,async(req,res)=>{
  try{
    const rows=await sbRequest("alves_subscriptions?select=plan,status,starts_at,expires_at,mp_preapproval_id,updated_at&user_id=eq."+encodeURIComponent(req.customer.id)+"&order=updated_at.desc&limit=1");
    const sub=rows?.[0]||null,active=!!sub&&sub.status==="active"&&(!sub.expires_at||new Date(sub.expires_at)>new Date());
    res.json({email:req.customer.email,admin:req.isAdmin,subscription:sub,active});
  }catch(e){res.status(503).json({error:e.message});}
});
app.post("/api/billing/checkout",verifyCustomer,async(req,res)=>{
  try{
    if(!req.customer.emailConfirmed)return res.status(403).json({error:"Confirme seu e-mail antes de contratar um plano."});
    const planId=String(req.body?.plan||"");
    if(planId==="monthly_recurring"){
      const data=await mpRequest("/preapproval",{
        reason:"ALVES PRO — assinatura mensal",
        payer_email:req.customer.email,
        external_reference:req.customer.id+":monthly_recurring",
        back_url:APP_URL+"/#settings",
        auto_recurring:{frequency:1,frequency_type:"months",transaction_amount:14.90,currency_id:"BRL"},
        status:"pending"
      });
      await sbRequest("alves_subscriptions?on_conflict=user_id",{method:"POST",headers:{"Prefer":"resolution=merge-duplicates,return=representation"},body:JSON.stringify({user_id:req.customer.id,plan:"monthly_recurring",status:"pending",mp_preapproval_id:data.id,updated_at:new Date().toISOString()})});
      return res.json({url:data.init_point,method:"card",message:"Conclua a autorização da assinatura no Mercado Pago."});
    }
    const plan=PLAN_CATALOG[planId];
    if(!plan)return res.status(400).json({error:"Plano inválido."});
    const preference=await mpRequest("/checkout/preferences",{
      items:[{id:"alves-pro-"+planId,title:"ALVES PRO — "+plan.label,description:"Licença de acesso por "+plan.months+" mês(es).",quantity:1,currency_id:"BRL",unit_price:plan.amount}],
      payer:{email:req.customer.email},
      external_reference:req.customer.id+":"+planId,
      notification_url:"https://alves-pro-api.onrender.com/api/webhooks/mercadopago",
      back_urls:{success:APP_URL+"/#settings",pending:APP_URL+"/#settings",failure:APP_URL+"/#settings"},
      auto_return:"approved",statement_descriptor:"ALVES PRO",
      metadata:{user_id:req.customer.id,plan:planId}
    });
    await sbRequest("alves_payments",{method:"POST",body:JSON.stringify({user_id:req.customer.id,plan:planId,amount:plan.amount,currency:"BRL",status:"pending",mp_preference_id:preference.id,created_at:new Date().toISOString()})});
    res.json({url:preference.init_point,method:"pix_card",message:"Escolha Pix ou cartão no checkout seguro do Mercado Pago."});
  }catch(e){res.status(502).json({error:e.message||"Não foi possível iniciar o pagamento."});}
});
function validMpSignature(req){
  if(!MP_WEBHOOK_SECRET)return false;
  const signature=String(req.headers["x-signature"]||""),requestId=String(req.headers["x-request-id"]||"");
  const dataId=String(req.query["data.id"]||req.body?.data?.id||"").toLowerCase();
  const ts=signature.match(/(?:^|,)ts=([^,]+)/)?.[1],v1=signature.match(/(?:^|,)v1=([^,]+)/)?.[1];
  if(!ts||!v1||!requestId||!dataId)return false;
  const manifest="id:"+dataId+";request-id:"+requestId+";ts:"+ts+";";
  const expected=crypto.createHmac("sha256",MP_WEBHOOK_SECRET).update(manifest).digest("hex");
  try{return crypto.timingSafeEqual(Buffer.from(expected),Buffer.from(v1));}catch{return false;}
}
app.post("/api/webhooks/mercadopago",async(req,res)=>{
  try{
    if(!validMpSignature(req))return res.status(401).json({error:"Assinatura do webhook inválida."});
    const type=String(req.body?.type||req.query.topic||req.query.type||"");
    const id=String(req.body?.data?.id||req.query["data.id"]||req.query.id||"");
    if(!id)return res.status(400).json({error:"Evento sem identificador."});
    if(type==="payment"||type===""){
      const payment=await mpGet("/v1/payments/"+encodeURIComponent(id));
      if(payment.status!=="approved")return res.status(200).json({received:true,activated:false});
      const [userId,planId]=String(payment.external_reference||"").split(":");
      if(!userId||(!PLAN_CATALOG[planId]&&planId!=="monthly_recurring"))return res.status(200).json({received:true,activated:false});
      const paymentId=String(payment.id);
      const existing=await sbRequest("alves_payments?select=id&mp_payment_id=eq."+encodeURIComponent(paymentId));
      if(existing?.length){
        await sbRequest("alves_payments?id=eq."+encodeURIComponent(existing[0].id),{method:"PATCH",body:JSON.stringify({status:"approved",updated_at:new Date().toISOString()})});
      }else{
        const pending=await sbRequest("alves_payments?select=id&user_id=eq."+encodeURIComponent(userId)+"&plan=eq."+encodeURIComponent(planId)+"&status=eq.pending&order=created_at.desc&limit=1");
        if(pending?.length) await sbRequest("alves_payments?id=eq."+encodeURIComponent(pending[0].id),{method:"PATCH",body:JSON.stringify({status:"approved",mp_payment_id:paymentId,updated_at:new Date().toISOString()})});
        else await sbRequest("alves_payments",{method:"POST",body:JSON.stringify({user_id:userId,plan:planId,amount:payment.transaction_amount,currency:"BRL",status:"approved",mp_payment_id:paymentId,created_at:new Date().toISOString()})});
      }
      if(planId==="monthly_recurring"){
        const now=new Date(),expires=addMonths(now,1);
        await sbRequest("alves_subscriptions?on_conflict=user_id",{method:"POST",headers:{"Prefer":"resolution=merge-duplicates,return=representation"},body:JSON.stringify({user_id:userId,plan:planId,status:"active",starts_at:now.toISOString(),expires_at:expires.toISOString(),updated_at:now.toISOString()})});
      }else await saveSubscription(userId,planId,"active");
      return res.json({received:true,activated:true});
    }
    if(type==="subscription_preapproval"||type==="subscription_authorized_payment"){
      const sub=await mpGet("/preapproval/"+encodeURIComponent(id));
      const [userId]=String(sub.external_reference||"").split(":");
      if(!userId)return res.status(200).json({received:true,activated:false});
      const status=sub.status==="authorized"?"active":(sub.status==="cancelled"?"cancelled":(sub.status==="paused"?"blocked":"pending"));
      const now=new Date(),expires=addMonths(now,1);
      await sbRequest("alves_subscriptions?on_conflict=user_id",{method:"POST",headers:{"Prefer":"resolution=merge-duplicates,return=representation"},body:JSON.stringify({user_id:userId,plan:"monthly_recurring",status,starts_at:now.toISOString(),expires_at:status==="active"?expires.toISOString():null,mp_preapproval_id:String(sub.id),updated_at:now.toISOString()})});
      return res.json({received:true,activated:status==="active"});
    }
    res.json({received:true,ignored:true});
  }catch(e){res.status(500).json({error:e.message||"Falha ao processar notificação de pagamento."});}
});
app.get("/api/admin/overview",verifyCustomer,async(req,res)=>{
  try{
    if(!req.isAdmin)return res.status(403).json({error:"Acesso restrito ao administrador."});
    const [subs,payments]=await Promise.all([
      sbRequest("alves_subscriptions?select=user_id,plan,status,starts_at,expires_at,updated_at&order=updated_at.desc"),
      sbRequest("alves_payments?select=user_id,plan,amount,status,created_at,mp_payment_id&order=created_at.desc&limit=200")
    ]);
    const usersResponse=await fetch(SUPABASE_URL+"/auth/v1/admin/users?page=1&per_page=1000",{headers:{apikey:SUPABASE_SERVICE_ROLE_KEY,Authorization:"Bearer "+SUPABASE_SERVICE_ROLE_KEY},signal:AbortSignal.timeout(20000)});
    const usersData=usersResponse.ok?await usersResponse.json():{users:[]};
    const users=new Map((usersData.users||[]).map(u=>[u.id,{email:u.email,created_at:u.created_at}]));
    res.json({subscriptions:(subs||[]).map(x=>({...x,email:users.get(x.user_id)?.email||"Conta não localizada"})),payments:(payments||[]).map(x=>({...x,email:users.get(x.user_id)?.email||"Conta não localizada"})),counts:{customers:users.size,subscriptions:(subs||[]).length,active:(subs||[]).filter(x=>x.status==="active"&&(!x.expires_at||new Date(x.expires_at)>new Date())).length,approvedPayments:(payments||[]).filter(x=>x.status==="approved").length}});
  }catch(e){res.status(503).json({error:e.message||"Não foi possível carregar o painel administrativo."});}
});
app.post("/api/admin/subscriptions/:userId",verifyCustomer,async(req,res)=>{
  try{
    if(!req.isAdmin)return res.status(403).json({error:"Acesso restrito ao administrador."});
    const userId=String(req.params.userId||"");
    if(!/^[0-9a-f-]{36}$/i.test(userId))return res.status(400).json({error:"Identificador de cliente inválido."});
    const status=String(req.body?.status||"");
    if(!["active","blocked","cancelled"].includes(status))return res.status(400).json({error:"Situação inválida."});
    const rows=await sbRequest("alves_subscriptions?user_id=eq."+encodeURIComponent(userId),{method:"PATCH",body:JSON.stringify({status,updated_at:new Date().toISOString()})});
    if(!rows?.length)return res.status(404).json({error:"Assinatura não encontrada."});
    res.json({updated:true,subscription:rows[0]});
  }catch(e){res.status(503).json({error:e.message||"Não foi possível atualizar a assinatura."});}
});

app.use(express.static(ROOT,{index:"index.html",fallthrough:true}));
app.get("*",(req,res)=>res.sendFile(path.join(ROOT,"index.html")));
app.listen(PORT,"0.0.0.0",()=>console.log("ALVES PRO API ouvindo na porta "+PORT));
