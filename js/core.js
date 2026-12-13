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
const store={get(k,d){try{const v=localStorage.getItem(k);return v==null?d:JSON.parse(v)}catch(e){return d}},set(k,v){try{localStorage.setItem(k,JSON.stringify(v))}catch(e){status('Browser storage is full; remove some saved marks.')}}};
const languageSelect=$('#language');
const savedLanguage=store.get('vbf_language','en');
if([...languageSelect.options].some(option=>option.value===savedLanguage))languageSelect.value=savedLanguage;
languageSelect.addEventListener('change',()=>store.set('vbf_language',languageSelect.value));
const ok=u=>/^https?:\/\//i.test(u||'')?u:'';
const norm=s=>(s||'').toString().normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase().replace(/[^\p{L}\p{N}]+/gu,' ').trim();
const searchFold=s=>String(s??'').normalize('NFKC').toLowerCase().replace(/\u0307/g,'').replace(/\s+/g,' ').trim();
let marks=store.get('vbf_marks',{}),activeSearch={track:'',artist:'',albums:[],albumNames:[]},mbLast=0;
const CONTAINS_API_URL=''; // Set the deployed Worker endpoint plus /links here.
let sharedMarkKeys=new Set(),sharedContainsLoaded=false,sharedContainsLoading=null;
function activeMarkQueryKey(){return norm(activeSearch.track)+'::'+norm(activeSearch.artist)}
function markStorageKey(key,queryKey=activeMarkQueryKey()){return JSON.stringify([queryKey,String(key||'').trim()])}
function getSavedMark(key){
 const value=String(key||'').trim();
 if(!value)return null;
 const scoped=marks[markStorageKey(value)];
 if(scoped)return scoped;
 const legacy=marks[value];
 return legacy&&String(legacy.queryKey||'')===activeMarkQueryKey()?legacy:null;
}
function hasSavedMark(key){
 if(CONTAINS_API_URL&&sharedContainsLoaded)return sharedMarkKeys.has(markStorageKey(key));
 return sharedMarkKeys.has(markStorageKey(key))||!!getSavedMark(key);
 }
function replaceSharedMarkKeys(records){
 const next=new Set();
 (Array.isArray(records)?records:[]).forEach(record=>{
  const queryKey=String(record?.queryKey||'').trim();
  const url=ok(record?.url||'');
  if(queryKey&&url)next.add(markStorageKey(url,queryKey));
 });
 sharedMarkKeys=next;
}
function refreshContainsButtons(){
 document.querySelectorAll('.star').forEach(button=>button._sync&&button._sync());
}
async function loadSharedContainsMarks(force=false){
 if(!CONTAINS_API_URL)return false;
 if(sharedContainsLoaded&&!force)return true;
 if(sharedContainsLoading)return sharedContainsLoading;
 sharedContainsLoading=(async()=>{
  const response=await fetch(CONTAINS_API_URL,{headers:{Accept:'application/json'},cache:'no-store'});
  const payload=await response.json().catch(()=>({}));
  if(!response.ok||payload?.ok!==true||!Array.isArray(payload.records)){
   throw new Error(payload?.error||'The shared Contains list could not be loaded.');
  }
  replaceSharedMarkKeys(payload.records);
  sharedContainsLoaded=true;
  refreshContainsButtons();
  return true;
 })();
 try{return await sharedContainsLoading}
 finally{sharedContainsLoading=null}
}
async function toggleSharedContainsMark(item,key){
 await loadSharedContainsMarks();
 if(!sharedContainsLoaded)throw new Error('The shared Contains list is not configured.');
 const queryKey=activeMarkQueryKey();
 const storageKey=markStorageKey(key,queryKey);
 const removing=sharedMarkKeys.has(storageKey);
 const previous=new Set(sharedMarkKeys);
 if(removing)sharedMarkKeys.delete(storageKey);
 else sharedMarkKeys.add(storageKey);
 refreshContainsButtons();
 try{
  const response=await fetch(CONTAINS_API_URL,{
   method:'POST',
   headers:{'Content-Type':'application/json',Accept:'application/json'},
   body:JSON.stringify({action:removing?'remove':'add',queryKey,url:key})
  });
  const payload=await response.json().catch(()=>({}));
  if(!response.ok||payload?.ok!==true||!Array.isArray(payload.records)){
   throw new Error(payload?.error||'The shared Contains list could not be updated.');
  }
  replaceSharedMarkKeys(payload.records);
  delete marks[storageKey];
  if(marks[key]&&String(marks[key].queryKey||'')===queryKey)delete marks[key];
  store.set('vbf_marks',marks);
  refreshContainsButtons();
 }catch(error){
  sharedMarkKeys=previous;
  sharedContainsLoaded=false;
  if(removing){
   delete marks[storageKey];
   if(marks[key]&&String(marks[key].queryKey||'')===queryKey)delete marks[key];
  }else{
   const savedAlbum=item.album||item.albumName||activeSearch.albumNames?.find(a=>norm(typeof a==='string'?a:(a?.album||a?.title||''))===norm(item.title))||'';
   marks[storageKey]={...item,key,savedArtist:activeSearch.artist,savedAlbum,queryTrack:activeSearch.track,queryArtist:activeSearch.artist,queryKey,at:new Date().toISOString()};
  }
  store.set('vbf_marks',marks);
  refreshContainsButtons();
  throw error;
 }
}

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
function starBtn(item){
 const b=E('button','star');
 const key=String(item.key||item.url||'').trim();
 const sync=()=>{
  const on=hasSavedMark(key);
  b.classList.toggle('on',on);
  b.textContent=on?'★ Contains lyrics':'☆ Contains lyrics';
  b.closest('.card')?.classList.toggle('on',on);
 };
 b.onclick=async()=>{
  if(!key)return;
  if(CONTAINS_API_URL){
   try{await toggleSharedContainsMark(item,key)}
   catch(error){status('Shared Contains update failed: '+(error?.message||'request failed'))}
   return;
  }
  const storageKey=markStorageKey(key);
  if(hasSavedMark(key)){
   delete marks[storageKey];
   if(marks[key]&&String(marks[key].queryKey||'')===activeMarkQueryKey())delete marks[key];
  }else{
   const savedAlbum=item.album||item.albumName||activeSearch.albumNames?.find(a=>norm(typeof a==='string'?a:(a?.album||a?.title||''))===norm(item.title))||'';
   marks[storageKey]={...item,key,savedArtist:activeSearch.artist,savedAlbum,queryTrack:activeSearch.track,queryArtist:activeSearch.artist,queryKey:activeMarkQueryKey(),at:new Date().toISOString()};
  }
  store.set('vbf_marks',marks);
  document.querySelectorAll('.star').forEach(x=>x._sync&&x._sync());
 };
 b._sync=sync;
 queueMicrotask(sync);
 return b;
}
function bookletCard(item,withStar=true){const c=E('div','card'+(hasSavedMark(item.key)?' on':''));if(ok(item.thumb)){const a=A(ok(item.url)||item.thumb,'');const im=E('img');im.src=item.thumb;im.loading='lazy';im.alt=item.title||'Booklet scan';a.appendChild(im);c.appendChild(a)}c.appendChild(E('h3','',item.title||'Saved booklet'));c.appendChild(E('div','muted',item.sub||''));const acts=E('div','acts');if(ok(item.url))acts.appendChild(A(item.url,'Open image'));if(ok(item.page))acts.appendChild(A(item.page,'Source page'));if(withStar)acts.appendChild(starBtn(item));c.appendChild(acts);return c}
