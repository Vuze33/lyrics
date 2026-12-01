// Live check against the real network (run it on your own machine; Node 18+):
//   cd tests/paroles-musique && npm install && node diagnose.mjs "El Americano 4KT" "WELCOME"
//
// For every transport the app can use it reports status, size, bot-wall detection, how many lyric
// links the search page yields, and whether lyrics can be extracted. It finishes with the real
// parolesMusiqueSearch() result. Note: Node does not enforce CORS, so the report also prints the
// site's Access-Control-Allow-Origin header, which is what decides whether a *browser* may fetch directly.
import {loadApp} from './helpers.mjs';

const artist=process.argv[2]||'El Americano 4KT';
const track=process.argv[3]||'WELCOME';
const app=loadApp(null,{realFetch:true});
const w=app.window;
const transports=Array.from(w.eval('PM_TRANSPORTS'));
const blocked=w.eval('PM_BLOCKED');
const slug=v=>w.eval('parolesMusiqueSearchSlug')(v);
const searchUrl=`https://www.paroles-musique.com/recherche-${slug(artist)}-${slug(track)}-paroles,0`;

async function probe(transport,url){
  const req=transport.build(url);
  const t0=Date.now();
  try{
    const res=await fetch(req.url,{...req.opts,signal:AbortSignal.timeout(Math.max(transport.timeout,15000))});
    const body=await res.text();
    return{ok:res.ok,status:res.status,ms:Date.now()-t0,bytes:body.length,body,
      cors:res.headers.get('access-control-allow-origin'),type:res.headers.get('content-type')};
  }catch(e){return{ok:false,status:0,ms:Date.now()-t0,bytes:0,body:'',error:e.cause?.code||e.name+': '+e.message}}
}
const row=(label,v)=>console.log(`  ${label.padEnd(12)} ${v}`);

console.log(`\nSearch page: ${searchUrl}`);
let lyricsUrl='';
for(const t of transports){
  const r=await probe(t,searchUrl);
  console.log(`\n[${t.name}]`);
  row('HTTP',r.status?`${r.status} in ${r.ms}ms, ${r.bytes} bytes, ${r.type||'?'}`:`FAILED (${r.error})`);
  if(t.name==='direct'&&r.status)row('CORS header',r.cors??'(none) -> browsers cannot read this response directly');
  if(!r.body)continue;
  row('bot wall?',blocked.test(r.body)?'YES - body looks like a challenge/error page':'no');
  const list=Array.from(w.eval('parolesMusiqueCandidates')(r.body,searchUrl));
  row('lyric links',String(list.length));
  const ranked=list.map(c=>({...c,...w.eval('parolesMusiqueMatch')(c,track,artist)})).filter(c=>c.ok).sort((a,b)=>b.score-a.score);
  row('matches',ranked.length?ranked.map(c=>c.url).slice(0,3).join('\n'.padEnd(15)):'none');
  if(!lyricsUrl&&ranked.length)lyricsUrl=ranked[0].url;
}

if(lyricsUrl){
  console.log(`\nLyrics page: ${lyricsUrl}`);
  for(const t of transports){
    const r=await probe(t,lyricsUrl);
    console.log(`\n[${t.name}]`);
    row('HTTP',r.status?`${r.status} in ${r.ms}ms, ${r.bytes} bytes`:`FAILED (${r.error})`);
    if(!r.body)continue;
    row('bot wall?',blocked.test(r.body)?'YES':'no');
    const lyrics=w.eval('extractParolesMusiqueLyrics')(r.body,track,artist);
    row('lyrics',lyrics?`${lyrics.split('\n').filter(Boolean).length} lines extracted`:'NOT extracted');
    if(lyrics)row('preview',lyrics.split('\n').slice(0,3).join(' / '));
  }
}

console.log('\n--- parolesMusiqueSearch() end to end ---');
const result=await w.eval('parolesMusiqueSearch')(track,artist);
if(result){console.log('FOUND',result.url,'\n'+result.lyrics.split('\n').slice(0,6).join('\n')+'\n...')}
else console.log('No results found.');