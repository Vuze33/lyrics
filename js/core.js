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
const store={get(k,d){try{const v=localStorage.getItem(k);return v==null?d:JSON.parse(v)}catch(e){return d}},set(k,v){try{localStorage.setItem(k,JSON.stringify(v))}catch(e){status('Browser storage is full; saved settings could not be updated.')}}};
try{localStorage.removeItem('vbf_marks')}catch(e){}
const languageSelect=$('#language');
const savedLanguage=store.get('vbf_language','en');
if([...languageSelect.options].some(option=>option.value===savedLanguage))languageSelect.value=savedLanguage;
languageSelect.addEventListener('change',()=>store.set('vbf_language',languageSelect.value));
const ok=u=>/^https?:\/\//i.test(u||'')?u:'';
const norm=s=>(s||'').toString().normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase().replace(/[^\p{L}\p{N}]+/gu,' ').trim();
const searchFold=s=>String(s??'').normalize('NFKC').toLowerCase().replace(/\u0307/g,'').replace(/\s+/g,' ').trim();
function titleIdentityParts(value){
 const normalized=searchFold(value).replace(/[‘’′ʼ]/g,"'").replace(/[“”]/g,'"').replace(/[–—]/g,'-').replace(/\s+/g,' ').trim();
 if(!normalized)return{base:'',qualifier:''};
 const stripQuotes=text=>text.length>=2&&['"','“','”'].includes(text[0])&&['"','“','”'].includes(text[text.length-1])?text.slice(1,-1).trim():text;
 const bracket=normalized.match(/^(.+?)\s*(?:\(([^()\[\]]+)\)|\[([^\[\]()]+)\])$/);
 if(bracket){const base=norm(stripQuotes(bracket[1]));const qualifier=norm(bracket[2]||bracket[3]||'');if(base&&qualifier)return{base,qualifier}}
 const dash=normalized.lastIndexOf(' - ');
 if(dash>0){const base=norm(stripQuotes(normalized.slice(0,dash).trim()));const qualifier=norm(normalized.slice(dash+3).trim());if(base&&qualifier)return{base,qualifier}}
 return{base:norm(stripQuotes(normalized)),qualifier:''};
}
function titleEquivalent(left,right){const a=titleIdentityParts(left),b=titleIdentityParts(right);return !!a.base&&a.base===b.base&&a.qualifier===b.qualifier}
let activeSearch={track:'',artist:'',albums:[],albumNames:[]},activeLrclibSyncedLyrics='',mbLast=0;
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
function bookletCard(item){const c=E('div','card');if(ok(item.thumb)){const a=A(ok(item.url)||item.thumb,'');const im=E('img');if(item.source==='Discogs')im.referrerPolicy='no-referrer';im.src=item.thumb;im.loading='lazy';im.alt=item.title||(item.artType?item.artType+' scan':'Cover art scan');a.appendChild(im);c.appendChild(a)}c.appendChild(E('h3','',item.title||'Saved booklet'));c.appendChild(E('div','muted',item.sub||''));const acts=E('div','acts');if(ok(item.url))acts.appendChild(A(item.url,'Open image'));if(ok(item.page))acts.appendChild(A(item.page,'Source page'));c.appendChild(acts);return c}
