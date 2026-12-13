'use strict';
const $=s=>document.querySelector(s);
const E=(t,c,x)=>{const n=document.createElement(t);if(c)n.className=c;if(x!==undefined)n.textContent=x;return n};
function renderCacheVersion(){
 const badge=$('#cacheVersion');
 if(!badge)return;
 const assets=[...document.querySelectorAll('link[rel="stylesheet"][href],script[src]')]
  .map(element=>{
   const attribute=element.tagName==='LINK'?'href':'src';
   try{return new URL(element.getAttribute(attribute),document.baseURI)}catch{return null}
  })
  .filter(url=>url&&(url.pathname.endsWith('.css')||url.pathname.endsWith('.js')));
 const versions=assets.map(url=>url.searchParams.get('v')||'(missing)');
 const unique=[...new Set(versions)];
 const version=unique.length===1&&unique[0]!=='(missing)'?unique[0]:
  unique.every(value=>value==='(missing)')?'unversioned':'mismatch';
 badge.dataset.cacheVersion=version;
 badge.textContent='cache '+version;
 badge.setAttribute('aria-label','Asset cache version: '+version+'. Click to copy.');
 badge.title='Click to copy '+(version==='mismatch'?unique.join(', '):version);
 badge.addEventListener('click',async()=>{
  const value=badge.dataset.cacheVersion||'';
  const copyValue=value==='mismatch'?unique.join(', '):value;
  if(!copyValue)return;
  try{
   if(navigator.clipboard&&navigator.clipboard.writeText){
    await navigator.clipboard.writeText(copyValue);
   }else{
    const field=document.createElement('textarea');
    field.value=copyValue;
    field.setAttribute('readonly','');
    field.style.position='fixed';
    field.style.opacity='0';
    document.body.appendChild(field);
    field.select();
    const copied=document.execCommand('copy');
    field.remove();
    if(!copied)throw new Error('Clipboard copy was unavailable');
   }
   badge.textContent='copied '+copyValue;
   badge.setAttribute('aria-label','Copied cache version '+copyValue);
   setTimeout(()=>{
    badge.textContent='cache '+(badge.dataset.cacheVersion||'');
    badge.setAttribute('aria-label','Asset cache version: '+(badge.dataset.cacheVersion||'')+'. Click to copy.');
   },1000);
  }catch(error){
   badge.title='Could not copy automatically. Select the cache text to copy it.';
  }
 });
}
renderCacheVersion();
const A=(h,x)=>{const a=E('a','',x),url=ok(h);if(url){a.href=url;a.target='_blank';a.rel='noopener noreferrer'}return a};
let runningSearch=null;
const sleep=ms=>new Promise((resolve,reject)=>{
 const signal=runningSearch?.controller?.signal;
 if(!signal){setTimeout(resolve,ms);return}
 if(signal.aborted){const error=new Error('Search stopped');error.name='AbortError';reject(error);return}
 const timer=setTimeout(done,ms);
 function done(){signal.removeEventListener('abort',aborted);resolve()}
 function aborted(){clearTimeout(timer);signal.removeEventListener('abort',aborted);const error=new Error('Search stopped');error.name='AbortError';reject(error)}
 signal.addEventListener('abort',aborted,{once:true});
});
const store={get(k,d){try{const v=localStorage.getItem(k);return v==null?d:JSON.parse(v)}catch(e){return d}},set(k,v){try{localStorage.setItem(k,JSON.stringify(v))}catch(e){status('Browser storage is full; export saved marks and clear some space.')}}};
const languageSelect=$('#language');
const savedLanguage=store.get('vbf_language','en');
if([...languageSelect.options].some(option=>option.value===savedLanguage))languageSelect.value=savedLanguage;
languageSelect.addEventListener('change',()=>store.set('vbf_language',languageSelect.value));
const ok=u=>/^https?:\/\//i.test(u||'')?u:'';
const norm=s=>(s||'').toString().normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase().replace(/[^\p{L}\p{N}]+/gu,' ').trim();
const searchFold=s=>String(s??'').normalize('NFKC').toLowerCase().replace(/\u0307/g,'').replace(/\s+/g,' ').trim();
let marks=store.get('vbf_marks',{}),activeSearch={track:'',artist:'',albums:[],albumNames:[]},mbLast=0;
const status=t=>{if(runningSearch?.stopped)return;$('#status').textContent=t};
function secondaryProgress(t){if(runningSearch?.stopped)return;const el=$('#secondaryStatus');if(el)el.textContent=t;else status(t)}
function assertSearchActive(session){
 if(!session||session.stopped||runningSearch!==session){const error=new Error('Search stopped');error.name='AbortError';throw error}
}
async function fetchText(url,opts={},timeout=12000){
 const ctl=typeof AbortController!=='undefined'?new AbortController():null;
 const parentSignal=opts.signal||runningSearch?.controller?.signal||null;
 let timedOut=false,onParentAbort=null,timer=null;
 if(ctl){
  timer=setTimeout(()=>{timedOut=true;ctl.abort()},timeout);
  if(parentSignal){
   if(parentSignal.aborted)ctl.abort();
   else{onParentAbort=()=>ctl.abort();parentSignal.addEventListener('abort',onParentAbort,{once:true})}
  }
 }
 try{
  const signal=ctl?ctl.signal:parentSignal;
  const r=await fetch(url,{...opts,...(signal?{signal}:{})});
  if(!r.ok){
   const error=new Error('HTTP '+r.status);
   error.status=Number(r.status)||0;
   error.retryAfter=String(r.headers?.get?.('Retry-After')||'').trim();
   throw error;
  }
  return await r.text();
 }catch(error){
  if(parentSignal?.aborted){const stopped=new Error('Search stopped');stopped.name='AbortError';throw stopped}
  if(timedOut){const seconds=Math.max(1,Math.round(timeout/1000));const timeoutError=new Error('The source did not respond within '+seconds+' seconds.');timeoutError.name='TimeoutError';throw timeoutError}
  throw error;
 }finally{
  if(timer)clearTimeout(timer);
  if(onParentAbort)parentSignal.removeEventListener('abort',onParentAbort);
 }
}
async function fetchJSON(url,opts={},timeout=12000){const raw=await fetchText(url,opts,timeout);try{return JSON.parse(raw)}catch(e){throw new Error('The source returned a non-JSON response.')}}
function savedForSearch(artist,albumNames){
 const artistKey=norm(artist),trackKey=norm(activeSearch.track||'');
 const queryKey=trackKey&&artistKey?trackKey+'::'+artistKey:'';
 const wanted=new Set((albumNames||[]).map(x=>norm(typeof x==='string'?x:(x?.album||x?.title||''))).filter(Boolean));
 if(!artistKey)return[];
 return Object.values(marks).filter(m=>{
  const savedArtist=m.savedArtist||m.queryArtist||m.artist||m.artistName||'';
  const savedAlbum=norm(m.savedAlbum||m.album||m.albumName||'');
  const sameQuery=!!queryKey&&m.queryKey===queryKey;
  const sameAlbum=!!wanted.size&&!!savedAlbum&&wanted.has(savedAlbum);
  return sameQuery||(artistNameMatchScore(savedArtist,artist)>=82&&sameAlbum);
 });
}
function savedExport(){const a=document.createElement('a');const u=URL.createObjectURL(new Blob([JSON.stringify(Object.values(marks),null,2)],{type:'application/json'}));a.href=u;a.download='marked_lyrics_booklets.json';a.click();setTimeout(()=>URL.revokeObjectURL(u),1000)}
function renderMatchingSaved(){
 const items=savedForSearch(activeSearch.artist,activeSearch.albumNames||[]);
 if(!items.length)return null;
 const box=E('section');box.id='matchingSaved';box.appendChild(H2(`Previously saved for this artist + album (${items.length})`));
 const grid=E('div','grid');items.sort((a,b)=>(b.at||'').localeCompare(a.at||'')).forEach(item=>grid.appendChild(bookletCard(item,true)));box.appendChild(grid);
 const tools=E('div','subrow');const exp=E('button','','Export saved');exp.onclick=savedExport;const imp=E('button','','Import saved');const file=E('input');file.type='file';file.accept='.json';file.hidden=true;imp.onclick=()=>file.click();file.onchange=async e=>{try{const f=e.target.files?.[0];if(!f)return;const list=JSON.parse(await f.text());if(!Array.isArray(list))throw new Error('bad');list.forEach(i=>{if(i&&ok(i.key))marks[i.key]=i});store.set('vbf_marks',marks);refreshMatchingSaved()}catch(err){alert('Not a valid saved-booklet export.')}finally{e.target.value=''}};tools.append(exp,imp,file);box.appendChild(tools);return box;
}
function refreshMatchingSaved(){const out=$('#out'),target=$('#bookletResultsSlot')||out,old=$('#matchingSaved');if(!out||!target)return;const box=renderMatchingSaved();if(old)old.remove();if(box)target.prepend(box)}
function starBtn(item){const b=E('button','star');const sync=()=>{const on=!!marks[item.key];b.classList.toggle('on',on);b.textContent=on?'★ Contains lyrics':'☆ Contains lyrics';b.closest('.card')?.classList.toggle('on',on)};b.onclick=()=>{if(marks[item.key])delete marks[item.key];else{const savedAlbum=item.album||item.albumName||activeSearch.albumNames?.find(a=>norm(typeof a==='string'?a:(a?.album||a?.title||''))===norm(item.title))||'';marks[item.key]={...item,savedArtist:activeSearch.artist,savedAlbum,queryTrack:activeSearch.track,queryArtist:activeSearch.artist,queryKey:norm(activeSearch.track)+'::'+norm(activeSearch.artist),at:new Date().toISOString()}}store.set('vbf_marks',marks);refreshMatchingSaved();document.querySelectorAll('.star').forEach(x=>x._sync&&x._sync())};b._sync=sync;queueMicrotask(sync);return b}
function bookletCard(item,withStar=true){const c=E('div','card'+(marks[item.key]?' on':''));if(ok(item.thumb)){const a=A(ok(item.url)||item.thumb,'');const im=E('img');im.src=item.thumb;im.loading='lazy';im.alt=item.title||'Booklet scan';a.appendChild(im);c.appendChild(a)}c.appendChild(E('h3','',item.title||'Saved booklet'));c.appendChild(E('div','muted',item.sub||''));const acts=E('div','acts');if(ok(item.url))acts.appendChild(A(item.url,'Open image'));if(ok(item.page))acts.appendChild(A(item.page,'Source page'));if(withStar)acts.appendChild(starBtn(item));c.appendChild(acts);return c}

