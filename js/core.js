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
function starBtn(item){
 const b=E('button','star');
 const key=String(item.key||item.url||'').trim();
 const sync=()=>{
  const on=!!marks[key];
  b.classList.toggle('on',on);
  b.textContent=on?'★ Contains lyrics':'☆ Contains lyrics';
  b.closest('.card')?.classList.toggle('on',on);
 };
 b.onclick=()=>{
  if(!key)return;
  const wasSaved=!!marks[key],token=getGitHubSyncToken(),isShared=sharedContainsUrls.has(key);
  const previousMark=marks[key];
  if(wasSaved&&isShared&&!token){
   setGitHubSyncStatus('This link is already shared. Connect GitHub sync in this tab before removing it from the shared file.');
   return;
  }
  if(wasSaved)delete marks[key];
  else{
   const savedAlbum=item.album||item.albumName||activeSearch.albumNames?.find(a=>norm(typeof a==='string'?a:(a?.album||a?.title||''))===norm(item.title))||'';
   marks[key]={...item,key,savedArtist:activeSearch.artist,savedAlbum,queryTrack:activeSearch.track,queryArtist:activeSearch.artist,queryKey:norm(activeSearch.track)+'::'+norm(activeSearch.artist),at:new Date().toISOString()};
  }
  store.set('vbf_marks',marks);
  refreshMatchingSaved();
  document.querySelectorAll('.star').forEach(x=>x._sync&&x._sync());
  if(token){
   syncGitHubContainsLink(key,!wasSaved).then(success=>{
    if(!success&&wasSaved&&previousMark){
     marks[key]=previousMark;
     store.set('vbf_marks',marks);
     refreshMatchingSaved();
     document.querySelectorAll('.star').forEach(x=>x._sync&&x._sync());
    }
   });
  }else if(!wasSaved){
   setGitHubSyncStatus('Saved in this browser. Connect GitHub sync to add the image link to the shared GitHub file.');
  }
 };
 b._sync=sync;
 queueMicrotask(sync);
 return b;
}
function bookletCard(item,withStar=true){const c=E('div','card'+(marks[item.key]?' on':''));if(ok(item.thumb)){const a=A(ok(item.url)||item.thumb,'');const im=E('img');im.src=item.thumb;im.loading='lazy';im.alt=item.title||'Booklet scan';a.appendChild(im);c.appendChild(a)}c.appendChild(E('h3','',item.title||'Saved booklet'));c.appendChild(E('div','muted',item.sub||''));const acts=E('div','acts');if(ok(item.url))acts.appendChild(A(item.url,'Open image'));if(ok(item.page))acts.appendChild(A(item.page,'Source page'));if(withStar)acts.appendChild(starBtn(item));c.appendChild(acts);return c}



const SHARED_CONTAINS_FILE='data/contains-lyrics.txt';
const SHARED_CONTAINS_API='https://api.github.com/repos/Vuze33/lyrics/contents/data/contains-lyrics.txt';
const SHARED_CONTAINS_TOKEN_KEY='vbf_github_sync_token';
let activeGithubSyncToken='';
const sharedContainsUrls=new Set();
let githubContainsWriteQueue=Promise.resolve();
let sharedContainsLoadPromise=null;

function validSharedContainsUrl(value){
 const candidate=ok(value);
 if(!candidate)return'';
 try{
  const parsed=new URL(candidate);
  return parsed.protocol==='https:'?parsed.href:'';
 }catch(_){return''}
}
function getGitHubSyncToken(){
 if(activeGithubSyncToken)return activeGithubSyncToken;
 try{return sessionStorage.getItem(SHARED_CONTAINS_TOKEN_KEY)||''}catch(_){return''}
}
function setGitHubSyncStatus(message){
 const el=$('#githubSyncStatus');
 if(el)el.textContent=String(message||'');
}
function parseSharedContainsLinks(content){
 return[...new Set(String(content||'').split(/\r?\n/).map(line=>validSharedContainsUrl(line.trim())).filter(Boolean))];
}
function addSharedContainsMark(url){
 const key=validSharedContainsUrl(url);
 if(!key)return;
 sharedContainsUrls.add(key);
 if(!marks[key]){
  marks[key]={key,url:key,thumb:key,title:'Saved booklet',sub:'Contains lyrics · shared GitHub list',booklet:true,shared:true};
 }else{
  marks[key].shared=true;
 }
}
async function loadSharedContainsLyrics(){
 if(sharedContainsLoadPromise)return sharedContainsLoadPromise;
 sharedContainsLoadPromise=(async()=>{
  try{
   const url='https://raw.githubusercontent.com/Vuze33/lyrics/main/'+SHARED_CONTAINS_FILE+'?v='+Date.now();
   const response=await fetch(url,{cache:'no-store'});
   if(!response.ok)throw new Error('HTTP '+response.status);
   const links=parseSharedContainsLinks(await response.text());
   const incoming=new Set(links);
   for(const previous of sharedContainsUrls){
    if(!incoming.has(previous)&&marks[previous]?.shared)delete marks[previous];
   }
   sharedContainsUrls.clear();
   links.forEach(addSharedContainsMark);
   store.set('vbf_marks',marks);
   document.querySelectorAll('.star').forEach(button=>button._sync&&button._sync());
   setGitHubSyncStatus(links.length
    ?'Loaded '+links.length+' shared Contains lyrics link(s) from GitHub. Connect to add or remove links.'
    :'Shared GitHub link file is ready. Connect GitHub sync to save Contains lyrics links.');
   return links;
  }catch(error){
   setGitHubSyncStatus('Shared GitHub links could not be loaded: '+(error.message||'request failed'));
   return[];
  }finally{
   sharedContainsLoadPromise=null;
  }
 })();
 return sharedContainsLoadPromise;
}
async function readGitHubContainsFile(token){
 const response=await fetch(SHARED_CONTAINS_API+'?ref=main',{
  headers:{
   Accept:'application/vnd.github+json',
   Authorization:'Bearer '+token,
   'X-GitHub-Api-Version':'2022-11-28'
  },
  cache:'no-store'
 });
 const payload=await response.json().catch(()=>({}));
 if(!response.ok)throw new Error(payload.message||('GitHub returned HTTP '+response.status));
 const binary=atob(String(payload.content||'').replace(/\s/g,''));
 const bytes=Uint8Array.from(binary,char=>char.charCodeAt(0));
 const content=new TextDecoder().decode(bytes);
 return{sha:payload.sha,links:parseSharedContainsLinks(content)};
}
function encodeGitHubText(content){
 const bytes=new TextEncoder().encode(content);
 let binary='';
 for(let offset=0;offset<bytes.length;offset+=0x8000){
  binary+=String.fromCharCode(...bytes.subarray(offset,Math.min(offset+0x8000,bytes.length)));
 }
 return btoa(binary);
}
async function writeGitHubContainsFile(token,add=[],remove=[]){
 for(let attempt=0;attempt<4;attempt++){
  const current=await readGitHubContainsFile(token);
  const next=new Set(current.links);
  add.map(validSharedContainsUrl).filter(Boolean).forEach(url=>next.add(url));
  remove.map(validSharedContainsUrl).filter(Boolean).forEach(url=>next.delete(url));
  const links=[...next].sort();
  if(links.length===current.links.length&&links.every((url,index)=>url===current.links[index])){
   sharedContainsUrls.clear();
   links.forEach(url=>{sharedContainsUrls.add(url);addSharedContainsMark(url)});
   return links.length;
  }
  const content=links.length?links.join('\n')+'\n':'';
  const response=await fetch(SHARED_CONTAINS_API,{
   method:'PUT',
   headers:{
    Accept:'application/vnd.github+json',
    Authorization:'Bearer '+token,
    'X-GitHub-Api-Version':'2022-11-28',
    'Content-Type':'application/json'
   },
   body:JSON.stringify({
    message:'Update Contains lyrics image links',
    content:encodeGitHubText(content),
    sha:current.sha,
    branch:'main'
   })
  });
  const payload=await response.json().catch(()=>({}));
  if(response.ok){
   sharedContainsUrls.clear();
   links.forEach(url=>{sharedContainsUrls.add(url);addSharedContainsMark(url)});
   store.set('vbf_marks',marks);
   return links.length;
  }
  if(response.status===409||response.status===422)continue;
  throw new Error(payload.message||('GitHub returned HTTP '+response.status));
 }
 throw new Error('The shared file changed repeatedly. Please try the GitHub sync again.');
}
function syncGitHubContainsLink(url,include){
 const token=getGitHubSyncToken();
 if(!token)return Promise.resolve(false);
 githubContainsWriteQueue=githubContainsWriteQueue.then(async()=>{
  const count=await writeGitHubContainsFile(token,include?[url]:[],include?[]:[url]);
  setGitHubSyncStatus('GitHub shared file updated · '+count+' image link(s).');
  return true;
 }).catch(error=>{
  setGitHubSyncStatus('GitHub sync failed: '+(error.message||'request failed')+'. Your previous shared state was kept.');
  return false;
 });
 return githubContainsWriteQueue;
}
function mountGitHubSyncControls(){
 const toggle=$('#githubSyncToggle'),panel=$('#githubSyncPanel'),input=$('#githubSyncToken');
 const connect=$('#githubSyncConnect'),disconnect=$('#githubSyncDisconnect');
 if(!toggle||!panel||!input||!connect||!disconnect)return;
 toggle.addEventListener('click',()=>{panel.hidden=!panel.hidden});
 connect.addEventListener('click',async()=>{
  const token=input.value.trim();
  if(!token){setGitHubSyncStatus('Paste a fine-grained token to connect.');return}
  connect.disabled=true;
  setGitHubSyncStatus('Connecting to GitHub and syncing saved links…');
  try{
   const existing=await readGitHubContainsFile(token);
   existing.links.forEach(addSharedContainsMark);
   store.set('vbf_marks',marks);
   const localLinks=Object.keys(marks).map(validSharedContainsUrl).filter(Boolean);
   const count=await writeGitHubContainsFile(token,localLinks,[]);
   activeGithubSyncToken=token;
   try{sessionStorage.setItem(SHARED_CONTAINS_TOKEN_KEY,token)}catch(_){}
   input.value='';
   document.querySelectorAll('.star').forEach(button=>button._sync&&button._sync());
   setGitHubSyncStatus('Connected for this tab. GitHub now contains '+count+' Contains lyrics image link(s).');
  }catch(error){
   activeGithubSyncToken='';
   try{sessionStorage.removeItem(SHARED_CONTAINS_TOKEN_KEY)}catch(_){}
   setGitHubSyncStatus('GitHub connection failed: '+(error.message||'request failed'));
  }finally{connect.disabled=false}
 });
 disconnect.addEventListener('click',()=>{
  activeGithubSyncToken='';
  try{sessionStorage.removeItem(SHARED_CONTAINS_TOKEN_KEY)}catch(_){}
  input.value='';
  setGitHubSyncStatus('Disconnected. Shared links remain saved in GitHub and will still load read-only.');
 });
 if(getGitHubSyncToken())setGitHubSyncStatus('GitHub sync is connected for this browser tab.');
 else setGitHubSyncStatus('Shared links load from GitHub. Connect to save new Contains lyrics links.');
}
mountGitHubSyncControls();
void loadSharedContainsLyrics();
