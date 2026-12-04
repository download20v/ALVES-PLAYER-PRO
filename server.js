import express from "express";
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
    res.setHeader('Access-Control-Allow-Headers','Content-Type, Range');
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

app.use(express.static(ROOT,{index:"index.html",fallthrough:true}));
app.get("*",(req,res)=>res.sendFile(path.join(ROOT,"index.html")));
app.listen(PORT,"0.0.0.0",()=>console.log("ALVES PRO API ouvindo na porta "+PORT));
