'use strict';
const lyricDiagnostics=Object.create(null);
function lyricDiag(provider,stage,error){
 const key=String(provider||'Lyrics').trim()||'Lyrics';
 const detail=error instanceof Error?(error.message||error.name):
  error&&typeof error==='object'?String(error.message||error.statusText||error.status||''):
  String(error||'');
 lyricDiagnostics[key]={stage:String(stage||'Search completed'),error:detail};
}
function parseLetrasSubtitle(sub){
 if(!sub)return'';
 let parsed=sub;
 if(typeof parsed==='string'){try{parsed=JSON.parse(parsed)}catch(_){return''}}
 const entries=Array.isArray(parsed)?parsed:(Array.isArray(parsed?.subtitle)?parsed.subtitle:[]);
 if(!entries.length)return'';
 return entries.filter(x=>Array.isArray(x)&&x.length>=3).map(x=>{
  const ms=Math.max(0,Math.round(Number(x[1]||0)*1000));
  const min=Math.floor(ms/60000),sec=(ms-min*60000)/1000;
  return`[${String(min).padStart(2,'0')}:${sec.toFixed(2).padStart(5,'0')}] ${String(x[0]||'').trim()}`;
 }).filter(x=>!x.endsWith('] ')).join('\n').trim();
}
function letrasMusSlugResult(doc){
 if(!doc?.dns||!doc?.url)return'';
 return`https://www.letras.mus.br/${String(doc.dns).replace(/^\/+|\/+$/g,'')}/${String(doc.url).replace(/^\/+|\/+$/g,'')}/`;
}

function letrasMusSlug(value){
 return norm(value).replace(/[^a-z0-9]+/g,'-').replace(/^-+|-+$/g,'');
}
function parseLetrasMusSolrResponse(raw){
 const source=String(raw||''),start=source.indexOf('{'),end=source.lastIndexOf('}');
 if(start<0||end<=start)throw new Error('Solr proxy did not return a JSON object');
 return JSON.parse(source.slice(start,end+1));
}
async function letrasMusDirectSlugSearch(track,artist){
 const url='https://www.letras.mus.br/'+letrasMusSlug(artist)+'/'+letrasMusSlug(track)+'/';
 lyricDiag('Letras.mus.br','Trying direct artist/title page');
 const page=await fetchLetrasMusPage(url);
 const doc=new DOMParser().parseFromString(page,'text/html');
 const heading=providerTextClean(doc.querySelector('h1')?.textContent||doc.querySelector('title')?.textContent||'');
 const parts=heading.split(/\s+-\s+(?:Letra|Lyrics?)\s+-\s+/i);
 const title=parts[0]?.trim()||track;
 const pageArtist=parts.length>1?parts.slice(1).join(' - ').replace(/\s+-\s+Letras\.mus\.br.*$/i,'').trim():artist;
 const lyrics=extractLyricsFromHtml(page)||extractLyricsFromReaderText(page,title)||extractLyricsFromReaderText(page,track);
 if(!lyrics||lyrics.length<60)throw new Error('Direct artist/title page contained no lyric text');
 if(matchScore(title,pageArtist,track,artist)<120)throw new Error('Direct page title/artist did not match the requested song');
 return{provider:'Letras.mus.br',title,artist:pageArtist,url,lyrics,synced:false};
}
async function letrasMusIndexedSearch(track,artist){
 const queries=[
  'site:letras.mus.br "'+track+'" "'+artist+'"',
  'site:letras.mus.br "'+track+'"'
 ];
 let lastError=null;
 for(const query of queries){
  const urls=await indexedLyricPageUrls(query,'letras.mus.br',url=>url.pathname.split('/').filter(Boolean).length===2,8,target=>fetchText('https://r.jina.ai/'+target,{headers:{Accept:'text/plain','X-Timeout':'15'}},18000));
  for(const url of urls){
   lyricDiag('Letras.mus.br','Checking indexed artist/title page');
   try{
    const page=await fetchLetrasMusPage(url.href);
    const doc=new DOMParser().parseFromString(page,'text/html');
    const heading=providerTextClean(doc.querySelector('h1')?.textContent||doc.querySelector('title')?.textContent||'');
    const parts=heading.split(/\s+-\s+(?:Letra|Lyrics?)\s+-\s+/i);
    const urlParts=url.pathname.split('/').filter(Boolean);
    const pageTitle=parts[0]?.trim()||decodeURIComponent(urlParts[1]||'').replace(/-/g,' ');
    const pageArtist=parts.length>1?parts.slice(1).join(' - ').replace(/\s+-\s+Letras\.mus\.br.*$/i,'').trim():decodeURIComponent(urlParts[0]||'').replace(/-/g,' ');
    if(matchScore(pageTitle,pageArtist,track,artist)<120)continue;
    const lyrics=extractLyricsFromHtml(page)||extractLyricsFromReaderText(page,pageTitle)||extractLyricsFromReaderText(page,track);
    if(lyrics&&lyrics.length>=60)return{provider:'Letras.mus.br',title:pageTitle,artist:pageArtist,url:url.href,lyrics,synced:false};
   }catch(error){lastError=error}
  }
 }
 if(lastError)throw lastError;
 return null;
}
async function letrasMusSearchForArtist(track,artist,searchArtist){
 const q=String(track+' '+searchArtist).replace(/[+\-!(){}\[\]^"~*?:\\/]/g,' ').replace(/\s+/g,' ').trim();
 if(!q)return null;
 const solrUrl='https://solr.sscdn.co/letras/m1/?'+new URLSearchParams({q,wt:'json'});
 let data=null,lastError=null;
 lyricDiag('Letras.mus.br','Solr JSON search started');
 try{data=await fetchJSON(solrUrl,{headers:{Accept:'application/json'}},6500)}
 catch(jsonError){
  lastError=jsonError;
  lyricDiag('Letras.mus.br','Direct JSON request failed; trying indexed fallback',jsonError);
  try{
   const raw=await fetchText('https://r.jina.ai/'+solrUrl,{headers:{Accept:'application/json'}},14000);
   data=parseLetrasMusSolrResponse(raw);
  }catch(readerError){
   lastError=readerError;
   lyricDiag('Letras.mus.br','Reader lookup failed; trying the alternate public endpoint',readerError);
   try{
    const raw=await fetchText('https://proxy.cors.dev/'+solrUrl,{headers:{Accept:'application/json'}},13000);
    data=parseLetrasMusSolrResponse(raw);
   }catch(proxyError){
    lastError=proxyError;
    lyricDiag('Letras.mus.br','Direct and alternate JSON requests failed',proxyError);
   }
  }
 }
 if(data){
  lyricDiag('Letras.mus.br','Solr response received');
  const docs=(data?.response?.docs||[]).filter(x=>String(x.t)==='2'&&x.dns&&x.url);
  const ranked=docs.map(x=>({...x,_score:matchScore(x.txt,x.art,track,artist)})).sort((a,b)=>b._score-a._score).slice(0,5);
  for(const doc of ranked){
   if(doc._score<120)continue;
   lyricDiag('Letras.mus.br','Fetching lyric page');
   const url=letrasMusSlugResult(doc);if(!url)continue;
   try{
    const page=await fetchLetrasMusPage(url);
    const omqMatch=page.match(/_omq\.push\(\s*\[\s*['"]ui\/lyric['"]\s*,\s*({[\s\S]*?})\s*,/i);
    if(omqMatch?.[1]){
     try{
      const omq=JSON.parse(omqMatch[1]);
      if(omq?.ID&&omq?.YoutubeID){
       const apiUrl='https://www.letras.mus.br/api/v2/subtitle/'+encodeURIComponent(omq.ID)+'/'+encodeURIComponent(omq.YoutubeID)+'/';
       try{
        const api=await fetchJSON(apiUrl,{headers:{Accept:'application/json',Referer:url,'X-Requested-With':'XMLHttpRequest'}},10000);
        const synced=parseLetrasSubtitle(api?.Original?.Subtitle);
        if(synced)return{provider:'Letras.mus.br',title:doc.txt,artist:doc.art,url,lyrics:synced,synced:true};
       }catch(_){}
      }
     }catch(_){}
    }
    const lyrics=extractLyricsFromHtml(page)||extractLyricsFromReaderText(page,doc.txt)||extractLyricsFromReaderText(page,track);
    if(lyrics)return{provider:'Letras.mus.br',title:doc.txt,artist:doc.art,url,lyrics,synced:false};
   }catch(error){lyricDiag('Letras.mus.br','Lyric page or parser failed',error)}
  }
  if(!ranked.length)lyricDiag('Letras.mus.br','Solr returned no song candidates','No matching song documents were returned');
 }
 try{return await letrasMusDirectSlugSearch(track,searchArtist)}
 catch(error){lyricDiag('Letras.mus.br','Direct artist/title fallback failed',error||lastError)}
 try{return await letrasMusIndexedSearch(track,searchArtist)}
 catch(error){lyricDiag('Letras.mus.br','Indexed artist/title fallback failed',error||lastError)}
 return null;
}

async function letrasMusSearch(track,artist){
 const names=artistSearchNames(artist).slice(0,4);
 for(const searchArtist of names){
  const result=await letrasMusSearchForArtist(track,artist,searchArtist);
  if(result)return result;
 }
 return null;
}

function matchScore(candidateTitle,candidateArtist,track,artist){
 const t=norm(candidateTitle),qt=norm(track);
 let score=0;
 if(t&&qt){
  if(t===qt)score+=100;
  else if(t.includes(qt)||qt.includes(t))score+=55;
  else{
   const tokens=qt.split(' ').filter(token=>token.length>1);
   const hits=tokens.filter(token=>t.includes(token)).length;
   score+=tokens.length?Math.round(45*hits/tokens.length):0;
  }
 }
 if(candidateArtist){
  const aliasScore=artistNameMatchScore(candidateArtist,artist);
  if(aliasScore>=95)score+=100;
  else if(aliasScore>=82)score+=88;
  else if(aliasScore>=70)score+=72;
  else{
   const a=norm(candidateArtist),qa=norm(artist);
   if(a&&qa){
    if(a===qa)score+=100;
    else if(a.includes(qa)||qa.includes(a))score+=65;
    else{
     const tokens=qa.split(' ').filter(token=>token.length>1);
     const hits=tokens.filter(token=>a.includes(token)).length;
     score+=tokens.length?Math.round(55*hits/tokens.length):0;
    }
   }
  }
 }
 return score;
}
function lyricsSlug(value){
 return norm(value).replace(/\s+/g,'-').replace(/^-+|-+$/g,'');
}
function lyricsArtistSearchNameVariants(value){
 const original=String(value||'').replace(/\s+/g,' ').trim();
 if(!original)return[];
 const variants=[],seen=new Set();
 const add=name=>{
  const clean=String(name||'').replace(/\s+/g,' ').trim();
  const key=norm(clean);
  if(clean&&key&&!seen.has(key)){seen.add(key);variants.push(clean)}
 };
 add(original);
 if(/[&+]|\b(?:and|y)\b/i.test(original)){
  add(original.replace(/\s*(?:&|\+)\s*|\s+\b(?:and|y)\b\s+/gi,' and '));
  add(original.replace(/\s*(?:&|\+)\s*|\s+\b(?:and|y)\b\s+/gi,' & '));
 }
 return variants.slice(0,3);
}
function H2(t){return E('h2','',t)}

function hasHangulText(value){return /[\u1100-\u11ff\u3130-\u318f\uac00-\uD7AF]/u.test(String(value||''))}
async function lrclibSearch(track,artist){
 const names=artistSearchNames(artist).slice(0,4);
 const found=new Map(),errors=[];
 for(const artistName of names){
  const u=new URL('https://lrclib.net/api/search');
  u.searchParams.set('track_name',track);u.searchParams.set('artist_name',artistName);
  try{
   const data=await fetchJSON(u.toString(),{headers:{'Lrclib-Client':'Lyrics/2.2'}});
   if(Array.isArray(data))data.forEach(row=>{
    if(!row?.syncedLyrics&&!row?.plainLyrics)return;
    const key=String(row.id||norm((row.trackName||row.name)+' '+row.artistName));
    if(!found.has(key))found.set(key,row);
   });
   const good=[...found.values()].some(row=>titleEquivalent(track,row.trackName||row.name||'')&&artistCreditMatchScore(row.artistName,artist,true)>=95);
   if(good)break;
  }catch(error){errors.push(error)}
 }
 if(!found.size&&errors.length)throw errors[0];
 const liveTerms=/\b(live|concert|unplugged|acoustic session|demo|bootleg|karaoke|rehearsal|soundcheck)\b/i;
 const alternateTerms=/\b(remix|radio edit|edit version|sped up|slowed|reverb|nightcore|instrumental|cover version)\b/i;
 const ranked=[...found.values()].map(x=>{
  const trackName=String(x.trackName||x.name||''),tn=norm(trackName),album=String(x.albumName||'');
  const exactTrack=tn===norm(track),trackMatch=titleEquivalent(track,trackName);
  const versionText=(trackName+' '+album);
  const isLive=liveTerms.test(versionText),isAlternate=alternateTerms.test(versionText);
  const normalAlbum=isUsableAlbumTitle(album,'',false)&&!isLive&&!isAlternate;
  const studioAlbumSynced=normalAlbum&&!!x.syncedLyrics;
  const koreanLyrics=hasHangulText([x.trackName,x.plainLyrics,x.syncedLyrics].filter(Boolean).join(' '));
  const wordSynced=x.hasWordSync===true||x.hasWordSync===1||String(x.hasWordSync).toLowerCase()==='true';
  const aliasScore=artistCreditMatchScore(x.artistName,artist,true);
  let score=0;
  if(exactTrack)score+=160;else if(trackMatch)score+=130;
  if(aliasScore>=95)score+=120;
  if(x.syncedLyrics)score+=180;
  if(wordSynced)score+=35;
  if(x.plainLyrics)score+=12;
  if(normalAlbum)score+=140;
  if(studioAlbumSynced)score+=300;
  if(koreanLyrics)score+=650;
  if(koreanLyrics&&wordSynced)score+=1800;
  if(isLive)score-=650;
  if(isAlternate)score-=360;
  if(x.instrumental)score-=180;
  return{...x,_score:score,_exactTrack:exactTrack,_exactArtist:aliasScore>=95,_trackMatch:trackMatch,_artistMatch:aliasScore>=95,_artistMatchScore:aliasScore,_hasAlbum:isUsableAlbumTitle(album,'',false),_isLive:isLive,_isAlternate:isAlternate,_studioAlbumSynced:studioAlbumSynced,_isKoreanLyrics:koreanLyrics,_wordSynced:wordSynced};
 });
 const accepted=ranked.filter(x=>x._trackMatch&&x._artistMatch);
 const koreanWordSynced=accepted.filter(x=>x._isKoreanLyrics&&x._wordSynced&&!x._isLive&&!x._isAlternate&&!x.instrumental);
 const koreanAlbumWordSynced=koreanWordSynced.filter(x=>x._hasAlbum);
 const koreanSynced=accepted.filter(x=>x._isKoreanLyrics&&x.syncedLyrics&&!x._isLive&&!x._isAlternate&&!x.instrumental);
 const koreanAlbumSynced=koreanSynced.filter(x=>x._hasAlbum);
 const studioSynced=accepted.filter(x=>x._studioAlbumSynced);
 const regularSynced=accepted.filter(x=>x.syncedLyrics&&!x._isLive&&!x._isAlternate);
 const preferred=koreanAlbumWordSynced.length?koreanAlbumWordSynced:koreanWordSynced.length?koreanWordSynced:koreanAlbumSynced.length?koreanAlbumSynced:koreanSynced.length?koreanSynced:studioSynced.length?studioSynced:regularSynced.length?regularSynced:accepted;
 return preferred.sort((a,b)=>b._score-a._score||Number(!!b._wordSynced)-Number(!!a._wordSynced)||Number(!!b.syncedLyrics)-Number(!!a.syncedLyrics)||Number(!!b.albumName)-Number(!!a.albumName));
}
function bestLrclib(rows){return Array.isArray(rows)&&rows.length?rows[0]:null}
function renderLyrics(rows,track,artist){
 const box=E('div');box.appendChild(H2('Lyrics · LRCLIB'));
 const r=bestLrclib(rows);
 if(!r)return{box:null,found:false,selected:null};
 const d=E('div','details');
 const title=`${r.trackName||r.name||'Unknown track'} — ${r.artistName||'Unknown artist'}`;d.appendChild(E('strong','',title));
 const meta=E('div','muted',[isUsableAlbumTitle(r.albumName,'',false)?cleanAlbumTitle(r.albumName):'',r.duration?`${Math.round(r.duration)} sec`:'',r.instrumental?'Instrumental':''].filter(Boolean).join(' · '));d.appendChild(meta);
 const tags=E('div');if(r.syncedLyrics)tags.appendChild(pill('Synced lyrics','good'));if(r.plainLyrics)tags.appendChild(pill('Plain lyrics'));if(r.hasWordSync)tags.appendChild(pill('Word Synced','good'));d.appendChild(tags);
 const current=E('pre');current.textContent=normalizeCopyText(r.syncedLyrics||r.plainLyrics||'');d.appendChild(current);
 const acts=E('div','acts');
 if(r.syncedLyrics&&r.plainLyrics){let showingSynced=true;const toggle=E('button','','Show plain lyrics');toggle.onclick=()=>{showingSynced=!showingSynced;current.textContent=normalizeCopyText(showingSynced?r.syncedLyrics:r.plainLyrics);toggle.textContent=showingSynced?'Show plain lyrics':'Show synced lyrics'};acts.appendChild(toggle)}
 const cp=E('button','','Copy lyrics');if(r.plainLyrics){cp.onclick=()=>copyText(normalizeCopyText(r.plainLyrics),cp)}else{cp.disabled=true;cp.title='This LRCLIB record has no plainLyrics field';cp.textContent='Plain lyrics unavailable'}acts.appendChild(cp);
 acts.appendChild(A('https://lrclib.net/tracks/'+encodeURIComponent(String(r.id)),'LRCLIB record'));d.appendChild(acts);box.appendChild(d);
 if(r.syncedLyrics){const all='https://lrclib.net/search/'+encodeURIComponent(`${track||r.trackName||''} ${artist||r.artistName||''}`.trim());const row=E('div','subrow');row.appendChild(A(all,'All LRCLIB releases'));box.appendChild(row)}
 return{box,found:true,selected:r};
}
function pill(t,type=''){const p=E('span','pill'+(type?' '+type:''),t);return p}
const copyFeedbackTimers=new WeakMap();
async function copyText(t,b){
 const defaultLabel=b.dataset.copyLabel||(b.textContent||'Copy lyrics');
 b.dataset.copyLabel=defaultLabel;
 let copied=false;
 try{await navigator.clipboard.writeText(t);copied=true}
 catch(e){
  const ta=E('textarea');ta.value=t;ta.setAttribute('readonly','');ta.style.position='fixed';ta.style.opacity='0';document.body.appendChild(ta);ta.select();
  try{copied=document.execCommand('copy')}catch(_){}
  ta.remove();
 }
 const previous=copyFeedbackTimers.get(b);if(previous)clearTimeout(previous);
 b.textContent=copied?'Copied':'Copy unavailable';
 const timer=setTimeout(()=>{b.textContent=defaultLabel;copyFeedbackTimers.delete(b)},2000);
 copyFeedbackTimers.set(b,timer);
}

function providerTextClean(value){
 return String(value||'').replace(/\r\n?/g,'\n').replace(/[\u200e\u200f\u200b\ufeff]/g,'')
  .split('\n').map(x=>x.replace(/\u00a0/g,' ').trim()).filter(Boolean).join('\n').trim();
}
function hasHindiText(value){return /[\u0900-\u097F]/u.test(String(value||''))}
function textFromLyricsNode(node){
 const clone=node.cloneNode(true);
 clone.querySelectorAll('script,style,noscript,button,form,nav,aside,iframe,svg').forEach(x=>x.remove());
 clone.querySelectorAll('br').forEach(x=>x.replaceWith(document.createTextNode('\n')));
 clone.querySelectorAll('address,article,dd,div,dl,dt,footer,header,li,main,p,section,table,tbody,td,th,tr,ul,ol').forEach(x=>{
  x.before(document.createTextNode('\n'));
  x.after(document.createTextNode('\n'));
 });
 return providerTextClean(clone.textContent||'');
}
function extractLyricsFromHtml(html){
 if(!html||typeof DOMParser==='undefined')return'';
 try{
  const doc=new DOMParser().parseFromString(String(html),'text/html');
  const selectors=['div.lyric-original','div.cnt-letra','div.lyric','[data-testid="lyrics"]','article .lyrics'];
  const candidates=[];
  for(const selector of selectors){
   doc.querySelectorAll(selector).forEach(node=>{
    const text=textFromLyricsNode(node);
    if(text.length>=60&&text.split('\n').filter(Boolean).length>=4)candidates.push(text);
   });
   if(candidates.length)break;
  }
  candidates.sort((a,b)=>b.length-a.length);return candidates[0]||'';
 }catch(_){return''}
}

function extractLetrasComLyrics(html){
 if(!html||typeof DOMParser==='undefined')return'';
 try{
  const doc=new DOMParser().parseFromString(String(html),'text/html');
  const selectors=[
   'div.lyric-original',
   'div.cnt-letra',
   'div[class*="lyric-original"]',
   '[data-testid="lyrics"]',
   'article .lyrics',
   'article',
   'main article'
  ];
  const candidates=[],seen=new Set();
  for(const selector of selectors){
   doc.querySelectorAll(selector).forEach(node=>{
    if(seen.has(node))return;
    seen.add(node);
    const clone=node.cloneNode(true);
    clone.querySelectorAll('script,style,noscript,button,form,nav,aside,header,footer,iframe,svg,[class*="share"],[class*="toolbar"],[class*="actions"],[class*="related"],[class*="comments"],[class*="player"],[class*="advert"],[class*="banner"],[id*="share"],[id*="comments"]').forEach(x=>x.remove());
    clone.querySelectorAll('br').forEach(x=>x.replaceWith(document.createTextNode('\n')));
    clone.querySelectorAll('p,div,li,section').forEach(x=>x.appendChild(document.createTextNode('\n')));
    const text=providerTextClean(clone.textContent||'');
    const lineCount=text.split('\n').filter(Boolean).length;
    if(text.length>=60&&lineCount>=4)candidates.push({text,score:Math.min(lineCount,80)*4+Math.min(text.length,5000)/100});
   });
   if(candidates.length&&selector!=='article'&&selector!=='main article')break;
  }
  if(candidates.length)return candidates.sort((a,b)=>b.score-a.score)[0].text;
  const readLyrics=value=>{
   if(!value)return'';
   if(Array.isArray(value)){for(const item of value){const found=readLyrics(item);if(found)return found}return''}
   if(typeof value==='object'){
    if(typeof value.lyrics==='string'){
     const text=providerTextClean(value.lyrics);
     if(text.length>=60&&text.split('\n').filter(Boolean).length>=4)return text;
    }
    for(const item of Object.values(value)){const found=readLyrics(item);if(found)return found}
   }
   return'';
  };
  for(const script of doc.querySelectorAll('script[type="application/ld+json"]')){
   try{const found=readLyrics(JSON.parse(script.textContent||''));if(found)return found}catch(_){}
  }
  return'';
 }catch(_){return''}
}
function extractLyricsFromReaderText(raw,track=''){
 const source=descriptionToText(raw);if(!source)return'';
 const lines=source.split(/\r?\n/).map(x=>x.replace(/^\s*(?:[-*]\s*)?/,'').trim());
 const titleKey=norm(track);
 const header=/^(?:lyrics?|letra(?:\s+da\s+m[uú]sica)?|letras?|letra original|letra completa)\s*[:：-]?$/i;
 let start=lines.findIndex(x=>header.test(x));
 if(start<0&&titleKey)start=lines.findIndex(x=>norm(x)===titleKey);
 if(start<0)return'';
 const out=[];
 for(let i=start+1;i<lines.length;i++){
  const line=lines[i];
  if(!line){if(out.length&&out[out.length-1])out.push('');continue}
  if(/^#{1,3}\s/.test(line)||/^(?:also see|you might also like|related songs|comments|about the song|more lyrics|lyrics translations|source:|share|subscribe|advertisement|listen on|play on|official video)$/i.test(line))break;
  if(/^(?:https?:\/\/|www\.)/i.test(line))continue;
  if(/^\[[^\]]+\]\(https?:\/\//.test(line))continue;
  out.push(line);
 }
 const text=providerTextClean(out.join('\n'));
 return text.length>=60&&text.split('\n').filter(Boolean).length>=4?text:'';
}
async function fetchLyricsSourcePage(url){
 const attempts=[
  {url,opts:{headers:{Accept:'text/html,application/xhtml+xml'}},timeout:7000}
 ];
 let mobileBugsUrl='';
 try{
  const parsed=new URL(url);
  if(/(^|\.)bugs\.co\.kr$/i.test(parsed.hostname)&&/^\/(?:track|album)\/\d+\/?$/i.test(parsed.pathname)){
   mobileBugsUrl='https://m.bugs.co.kr'+parsed.pathname;
   attempts.push({url:mobileBugsUrl,opts:{headers:{Accept:'text/html,application/xhtml+xml'}},timeout:8000});
   attempts.push({url:'https://r.jina.ai/'+url,opts:{headers:{Accept:'text/plain','X-Timeout':'15'}},timeout:18000});
   attempts.push({url:'https://r.jina.ai/'+mobileBugsUrl,opts:{headers:{Accept:'text/plain','X-Timeout':'15'}},timeout:18000});
  }
 }catch(_){}
 attempts.push({url:'https://proxy.cors.dev/'+url,opts:{headers:{Accept:'text/html,application/xhtml+xml'}},timeout:12000});
 if(mobileBugsUrl)attempts.push({url:'https://proxy.cors.dev/'+mobileBugsUrl,opts:{headers:{Accept:'text/html,application/xhtml+xml'}},timeout:12000});
 let last='';
 for(const attempt of attempts){
  try{
   const body=await fetchText(attempt.url,attempt.opts,attempt.timeout);
   if(body&&body.trim().length>100)return body;
   last='Empty response';
  }catch(error){last=error?.message||String(error)}
 }
 throw new Error(last||'Lyrics page was not readable.');
}
async function fetchLetrasMusPage(url){
 const attempts=[
  {name:'direct',url,opts:{headers:{Accept:'text/html,application/xhtml+xml'}},timeout:7000},
  {name:'Jina Reader lyric HTML',url:'https://r.jina.ai/'+url,opts:{headers:{Accept:'text/html','X-Respond-With':'html','X-Target-Selector':'div.lyric-original','X-Timeout':'15'}},timeout:18000},
  {name:'Jina Reader full HTML',url:'https://r.jina.ai/'+url,opts:{headers:{Accept:'text/html','X-Respond-With':'html','X-Timeout':'15'}},timeout:18000},
  {name:'Jina Reader Markdown',url:'https://r.jina.ai/'+url,opts:{headers:{Accept:'text/plain','X-Respond-With':'markdown','X-Timeout':'15'}},timeout:18000},
  {name:'CORS proxy',url:'https://proxy.cors.dev/'+url,opts:{headers:{Accept:'text/html,application/xhtml+xml'}},timeout:12000}
 ];
 const failures=[];
 for(const attempt of attempts){
  try{
   const body=await fetchText(attempt.url,attempt.opts,attempt.timeout);
   if(body&&body.trim().length>100)return body;
   failures.push(attempt.name+': empty response');
  }catch(error){failures.push(attempt.name+': '+(error?.message||String(error)))}
 }
 throw new Error(failures.join(' | ').slice(0,240)||'Letras.mus.br page was not readable.');
}

async function fetchFirstSuccessfulText(attempts,minLength=80,failureLabel='Source page was not readable.'){
 const controller=new AbortController();
 const searchSignal=runningSearch?.controller?.signal||null;
 const abortSearch=()=>controller.abort();
 if(searchSignal){
  if(searchSignal.aborted)controller.abort();
  else searchSignal.addEventListener('abort',abortSearch,{once:true});
 }
 const failures=[];
 try{
  const tasks=attempts.map(async attempt=>{
   try{
    const body=await fetchText(attempt.url,{...(attempt.opts||{}),signal:controller.signal},attempt.timeout);
    if(body&&body.trim().length>minLength)return body;
    throw new Error('empty response');
   }catch(error){
    if(error?.name!=='AbortError'&&error?.message!=='Search stopped'){
     failures.push((attempt.name||'Request')+': '+(error?.message||String(error)));
    }
    throw error;
   }
  });
  return await Promise.any(tasks);
 }catch(error){
  throw new Error(failures.join(' | ').slice(0,260)||failureLabel);
 }finally{
  controller.abort();
  if(searchSignal)searchSignal.removeEventListener('abort',abortSearch);
 }
}
async function fetchMusicaComReaderPage(url){
 const attempts=[
  {name:'Jina Reader HTML',url:'https://r.jina.ai/'+url,opts:{headers:{Accept:'text/html','X-Respond-With':'html','X-Timeout':'15'}},timeout:18000},
  {name:'Jina Reader Markdown',url:'https://r.jina.ai/'+url,opts:{headers:{Accept:'text/plain','X-Respond-With':'markdown','X-Timeout':'15'}},timeout:18000}
 ];
 return fetchFirstSuccessfulText(attempts,80,'Musica.com Reader request failed.');
}

async function fetchLetrasComPage(url,track=''){
 const attempts=[
  {name:'direct',url,opts:{headers:{Accept:'text/html,application/xhtml+xml'}},timeout:7000},
  {name:'Jina Reader HTML',url:'https://r.jina.ai/'+url,opts:{headers:{Accept:'text/html','X-Respond-With':'html','X-Timeout':'15'}},timeout:18000},
  {name:'Jina Reader Markdown',url:'https://r.jina.ai/'+url,opts:{headers:{Accept:'text/plain','X-Respond-With':'markdown','X-Timeout':'15'}},timeout:18000},
  {name:'CORS proxy',url:'https://proxy.cors.dev/'+url,opts:{headers:{Accept:'text/html,application/xhtml+xml'}},timeout:12000}
 ];
 const controller=new AbortController();
 const searchSignal=runningSearch?.controller?.signal||null;
 const abortSearch=()=>controller.abort();
 if(searchSignal){
  if(searchSignal.aborted)controller.abort();
  else searchSignal.addEventListener('abort',abortSearch,{once:true});
 }
 const failures=[];
 let remaining=attempts.length,completed=false,best=null,resolveWinner;
 const winnerPromise=new Promise(resolve=>{resolveWinner=resolve});
 const tasks=attempts.map(async attempt=>{
  try{
   const body=await fetchText(attempt.url,{...(attempt.opts||{}),signal:controller.signal},attempt.timeout);
   if(!body||body.trim().length<=100)throw new Error('empty response');
   const extracted=extractLetrasComLyrics(body)||extractLyricsFromHtml(body)||extractLyricsFromReaderText(body,track);
   const lineCount=String(extracted||'').split(/\r?\n/).filter(Boolean).length;
   const hasLyrics=String(extracted||'').length>=60&&lineCount>=4;
   const markerScore=/cnt-letra|lyric-original|itemprop=["']lyrics|data-testid=["']lyrics/i.test(body)?1000:0;
   const score=(hasLyrics?10000:markerScore)+Math.min(body.length,100000)/100000+Math.min(lineCount,100)*10+Math.min(String(extracted||'').length,10000)/1000;
   const candidate={body,score,hasLyrics,source:attempt.name};
   if(!best||candidate.score>best.score)best=candidate;
   if(hasLyrics&&!completed){
    completed=true;
    resolveWinner(candidate);
   }
  }catch(error){
   if(error?.name!=='AbortError'&&error?.message!=='Search stopped'){
    failures.push(attempt.name+': '+(error?.message||String(error)));
   }
  }finally{
   remaining--;
   if(remaining===0&&!completed){
    completed=true;
    resolveWinner(best);
   }
  }
 });
 try{
  const winner=await winnerPromise;
  if(searchSignal?.aborted){const stopped=new Error('Search stopped');stopped.name='AbortError';throw stopped}
  controller.abort();
  await Promise.allSettled(tasks);
  if(!winner)throw new Error(failures.join(' | ').slice(0,260)||'Letras.com page was not readable.');
  return winner.body;
 }finally{
  controller.abort();
  if(searchSignal)searchSignal.removeEventListener('abort',abortSearch);
 }
}
async function indexedLyricPageUrls(query,domain,pathCheck,limit=8,fetchSearchPage=null,options={}){
 const found=new Map();
 let lastSearchError=null;
 const add=value=>{
  let candidate=String(value||'').replace(/&amp;/gi,'&').trim();
  if(!candidate)return;
  try{
   let url=new URL(candidate);
   for(let depth=0;depth<3;depth++){
    const host=url.hostname.toLowerCase().replace(/^www\./,'');
    if(host==='google.com'||host.endsWith('.google.com')||host==='bing.com'||host.endsWith('.bing.com')){
     const redirected=url.searchParams.get('q')||url.searchParams.get('url')||url.searchParams.get('uddg');
     if(!redirected)return;
     url=new URL(redirected,url.href);
     continue;
    }
    if(host==='proxy.cors.dev'||host==='r.jina.ai'){
     let path=url.pathname.replace(/^\/+/,'');
     try{path=decodeURIComponent(path)}catch(_){}
     if(!/^https?:\/\//i.test(path))return;
     url=new URL(path);
     continue;
    }
    break;
   }
   const host=url.hostname.toLowerCase().replace(/^www\./,'');
   if(host!==domain||!pathCheck(url))return;
   url.hash='';
   if(!found.has(url.href))found.set(url.href,url);
  }catch(_){}
 };
 const engines=Array.isArray(options.engines)&&options.engines.length
  ?options.engines
  :[
   'https://www.google.com/search?q=',
   'https://www.bing.com/search?q=',
   'https://www.bing.com/search?format=rss&q='
  ];
 for(const engine of engines){
  const target=engine+encodeURIComponent(query);
  try{
   const html=fetchSearchPage
    ?await fetchSearchPage(target)
    :await fetchText('https://proxy.cors.dev/'+target,{headers:{Accept:'text/html,application/xhtml+xml'}},14000);
   const doc=new DOMParser().parseFromString(html,'text/html');
   doc.querySelectorAll('a[href]').forEach(anchor=>add(anchor.getAttribute('href')));
   for(const match of html.matchAll(/https?:\/\/[^\s"'<>]+/g))add(match[0].replace(/[.,;]+$/,'').replace(/[)\]]+$/,''));
  }catch(error){
   lastSearchError=error;
   if(options.stopOnFetchError||(options.stopOnRateLimit&&Number(error?.status)===429))break;
  }
  if(found.size>=limit)break;
 }
 if(!found.size&&fetchSearchPage&&lastSearchError)throw lastSearchError;
 return [...found.values()].slice(0,limit);
}
async function letrasComIndexedSearch(track,artist){
 const searchArtists=[...new Set(artistSearchNames(artist).flatMap(lyricsArtistSearchNameVariants))].slice(0,6);
 const urls=new Map();
 for(const searchArtist of searchArtists){
  const query='site:letras.com "'+track+'" "'+searchArtist+'"';
  const found=await indexedLyricPageUrls(query,'letras.com',url=>url.pathname.split('/').filter(Boolean).length===2,8).catch(()=>[]);
  found.forEach(url=>urls.set(url.href,url));
  if(urls.size>=8)break;
 }
 const results=new Map();let lastError=null;
 for(const url of [...urls.values()]){
  try{
   const page=await fetchLetrasComPage(url.href,track);
   const doc=new DOMParser().parseFromString(page,'text/html');
   const heading=providerTextClean(doc.querySelector('div.cnt-head_title h1')?.textContent||doc.querySelector('h1')?.textContent||doc.querySelector('meta[property="og:title"]')?.content||doc.querySelector('title')?.textContent||track);
   const parts=heading.split(/\s+[-–—|]\s+(?:Letra|Lyrics?)\s+[-–—|]\s+/i);
   const pageTitle=parts[0]?.trim()||track;
   const pageArtist=parts.length>1?parts.slice(1).join(' - ').trim():artist;
   const titleScore=matchScore(pageTitle,'',track,artist);
   const artistScore=artistNameMatchScore(pageArtist,artist);
   if(titleScore<55||artistScore<70)continue;
   const text=extractLetrasComLyrics(page)||extractLyricsFromHtml(page)||extractLyricsFromReaderText(page,pageTitle)||extractLyricsFromReaderText(page,track);
   if(text)results.set(url.href,{provider:'Letras.com',title:pageTitle,artist:pageArtist,url:url.href,lyrics:text,synced:false});
  }catch(error){lastError=error}
 }
 if(lastError)lyricDiag('Letras.com','Indexed search fallback could not read a matching page',lastError);
 return [...results.values()];
}
async function letrasComSearch(track,artist){
 delete lyricDiagnostics['Letras.com'];
 const results=new Map();let directFailure='';
 const searchArtists=[...new Set(artistSearchNames(artist).flatMap(lyricsArtistSearchNameVariants))].slice(0,6);
 for(const searchArtist of searchArtists){
  const url='https://www.letras.com/'+lyricsSlug(searchArtist)+'/'+lyricsSlug(track)+'/';
  lyricDiag('Letras.com','Fetching lyric page for '+searchArtist);
  try{
   const page=await fetchLetrasComPage(url,track);
   const doc=new DOMParser().parseFromString(page,'text/html');
   const heading=providerTextClean(doc.querySelector('div.cnt-head_title h1')?.textContent||doc.querySelector('h1')?.textContent||doc.querySelector('meta[property="og:title"]')?.content||doc.querySelector('title')?.textContent||track);
   const parts=heading.split(/\s+[-–—|]\s+(?:Letra|Lyrics?)\s+[-–—|]\s+/i);
   const pageTitle=parts[0]?.trim()||track;
   const pageArtist=parts.length>1?parts.slice(1).join(' - ').trim():artist;
   const text=extractLetrasComLyrics(page)||extractLyricsFromHtml(page)||extractLyricsFromReaderText(page,pageTitle)||extractLyricsFromReaderText(page,track);
   const titleScore=matchScore(pageTitle,'',track,artist);
   const artistScore=artistNameMatchScore(pageArtist,artist);
   if(text&&titleScore>=55&&artistScore>=70)results.set(url,{provider:'Letras.com',title:pageTitle,artist:pageArtist,url,lyrics:text,synced:false});
   else directFailure='Direct URL was readable, but no usable lyric block matched. Page heading: '+(heading||'(empty)').slice(0,90);
  }catch(error){directFailure=error?.message||String(error)}
 }
 lyricDiag('Letras.com','Trying indexed song-page search',directFailure||'Direct artist/title URLs returned no usable lyrics');
 const indexed=await letrasComIndexedSearch(track,artist).catch(error=>{lyricDiag('Letras.com','Indexed search failed',error);return[]});
 (indexed||[]).forEach(item=>{if(item?.url&&!results.has(item.url))results.set(item.url,item)});
 if(results.size)delete lyricDiagnostics['Letras.com'];
 else lyricDiagnostics['Letras.com'] ||= {stage:'Direct and indexed search completed',error:'No matching lyric text found'};
 return [...results.values()];
}
function extractMusicaComLyrics(html){
 if(!html||typeof DOMParser==='undefined')return'';
 try{
  const doc=new DOMParser().parseFromString(String(html),'text/html');
  const primary=doc.querySelector('#letra');
  if(primary){
   const clone=primary.cloneNode(true);
   clone.querySelectorAll('h1,h2,h3,.vincontent,[data-fuse],script,style,noscript,iframe,button,form,nav,aside,svg').forEach(x=>x.remove());
   const paragraphs=[...clone.children].filter(node=>node.tagName==='P').map(paragraph=>{
    const part=paragraph.cloneNode(true);
    part.querySelectorAll('script,style,noscript,.vincontent,[data-fuse],iframe,button,form').forEach(x=>x.remove());
    part.querySelectorAll('br').forEach(x=>x.replaceWith(document.createTextNode('\n')));
    return String(part.textContent||'')
     .replace(/\u00a0/g,' ')
     .replace(/[\u200e\u200f\u200b\ufeff]/g,'')
     .replace(/\r\n?/g,'\n')
     .split('\n')
     .map(line=>line.trim())
     .filter(Boolean)
     .join('\n');
   }).filter(Boolean);
   const paragraphText=paragraphs.join('\n\n').trim();
   if(paragraphText.length>=60&&paragraphText.split('\n').filter(Boolean).length>=4)return paragraphText;
   const text=textFromLyricsNode(clone);
   if(text.length>=60)return text;
  }
  const candidates=[],seen=new Set();
  const add=node=>{
   if(!node||seen.has(node))return;
   seen.add(node);
   const clone=node.cloneNode(true);
   clone.querySelectorAll('h1,h2,h3,h4,.vincontent,[data-fuse],script,style,noscript,iframe,button,form,nav,aside,footer,header,svg,[class*="related"],[class*="comment"],[class*="share"],[class*="rating"],[class*="social"]').forEach(x=>x.remove());
   const text=textFromLyricsNode(clone);
   const lines=text.split('\n').filter(Boolean).length;
   if(text.length>=60&&lines>=4)candidates.push({text,score:Math.min(lines,80)*5+Math.min(text.length,5000)/100});
  };
  doc.querySelectorAll('[itemprop="lyrics"],.lyrics,.letra,.letras,[class*="lyrics"],[class*="letra"]').forEach(add);
  if(candidates.length)return candidates.sort((a,b)=>b.score-a.score)[0].text;
  const headings=[...doc.querySelectorAll('h1,h2,h3,h4,strong,b')].filter(node=>norm(node.textContent)==='letra');
  for(const heading of headings){
   let node=heading.nextElementSibling,steps=0;
   const parts=[];
   while(node&&steps++<12&&!/^H[1-4]$/.test(node.tagName)){
    const clone=node.cloneNode(true);
    clone.querySelectorAll('script,style,noscript,button,form,nav,aside,footer,header,iframe,svg,[class*="share"],[class*="comment"],[class*="related"]').forEach(x=>x.remove());
    const text=textFromLyricsNode(clone);
    if(text)parts.push(text);
    node=node.nextElementSibling;
   }
   const combined=parts.join('\n\n').trim();
   if(combined.length>=60&&combined.split('\n').filter(Boolean).length>=4)return combined;
  }
  return'';
 }catch(_){return''}
}
async function musicaComFetchVariants(url,timeout=12000){
 const pages=[],seen=new Set();
 const add=(body,source)=>{
  const text=String(body||'');
  if(text.length<80)return;
  const key=text.slice(0,800);
  if(seen.has(key))return;
  seen.add(key);
  pages.push({body:text,source,url});
 };
 const settled=await Promise.allSettled([
  fetchText(url,{headers:{Accept:'text/html,application/xhtml+xml'}},8000),
  fetchMusicaComReaderPage(url),
  fetchText('https://proxy.cors.dev/'+url,{headers:{Accept:'text/html,application/xhtml+xml'}},timeout)
 ]);
 const labels=['direct','Jina Reader HTML/Markdown','CORS proxy HTML'];
 settled.forEach((result,index)=>{
  if(result.status==='fulfilled')add(result.value,labels[index]);
  else if(result.reason?.name!=='AbortError')lyricDiag('Musica.com',labels[index]+' request failed',result.reason);
 });
 return pages;
}
function musicaComExtractLinks(raw,baseUrl){
 const links=[],seen=new Set(),source=String(raw||'').replace(/&amp;/gi,'&').replace(/&#38;/gi,'&');
 const resolveMusicaUrl=value=>{
  let candidate=String(value||'').trim().replace(/^['"]|['"]$/g,'').replace(/\\u0026/gi,'&').replace(/\\\//g,'/');
  if(!candidate)return null;
  try{
   let url=new URL(candidate,baseUrl);
   if(['proxy.cors.dev','r.jina.ai'].includes(url.hostname.toLowerCase())){
    let path=url.pathname.replace(/^\/+/,'');
    try{path=decodeURIComponent(path)}catch(_){}
    if(/^https?:\/\//i.test(path))url=new URL(path);
    else if(/^(?:www\.)?musica\.com\//i.test(path))url=new URL('https://'+path);
   }
   if(!/(^|\.)musica\.com$/i.test(url.hostname)||!/\/letras\.asp$/i.test(url.pathname))return null;
   const song=url.searchParams.get('letra'),artist=url.searchParams.get('letras');
   if(!song&&!artist)return null;
   return url;
  }catch(_){return null}
 };
 const add=(href,label)=>{
  const url=resolveMusicaUrl(href);
  if(!url)return;
  const key=url.toString();
  if(seen.has(key))return;
  seen.add(key);
  links.push({
   url:key,
   text:providerTextClean(descriptionToText(label||'')),
   id:url.searchParams.get('letra')||url.searchParams.get('letras'),
   kind:url.searchParams.has('letra')?'song':'artist'
  });
 };
 try{
  const doc=new DOMParser().parseFromString(source,'text/html');
  doc.querySelectorAll('a[href], [data-href], [data-url]').forEach(node=>{
   add(node.getAttribute('href')||node.getAttribute('data-href')||node.getAttribute('data-url'),node.textContent?.trim()||node.parentElement?.textContent||'');
  });
 }catch(_){}
 const anchorRe=/<a\b[^>]*\bhref\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>]+))[^>]*>([\s\S]*?)<\/a>/gi;
 let match;
 while((match=anchorRe.exec(source)))add(match[1]||match[2]||match[3],match[4]||'');
 const markdownRe=/\[([^\]]{1,500})\]\(([^)\s]+)\)/gi;
 while((match=markdownRe.exec(source)))if(/musica\.com|proxy\.cors\.dev|r\.jina\.ai/i.test(match[2]))add(match[2],match[1]);
 const plainRe=/(?:https?:\/\/(?:www\.)?musica\.com)?\/?letras\.asp\?[^"'<> \n)]*(?:letra|letras)=\d+[^"'<> \n)]*/gi;
 while((match=plainRe.exec(source)))add(match[0],'');
 return links;
}
function musicaComSearchFormRequests(raw,pageUrl,track){
 const requests=[];
 try{
  const doc=new DOMParser().parseFromString(String(raw||''),'text/html');
  doc.querySelectorAll('form').forEach(form=>{
   const controls=[...form.querySelectorAll('input[name],select[name],textarea[name]')].filter(x=>!x.disabled);
   if(!controls.length)return;
   const searchField=controls.find(x=>{
    const meta=[x.type,x.name,x.id,x.placeholder,x.getAttribute('aria-label')].join(' ').toLowerCase();
    return /search|buscar|cancion|canción|letra|query|(^|\\s)q($|\\s)/i.test(meta)&&!/(hidden|submit|button|checkbox|radio)/i.test(x.type||'');
   })||controls.find(x=>/^(text|search)$/i.test(x.type||'text'));
   if(!searchField)return;
   const params=new URLSearchParams();
   controls.forEach(control=>{
    if(!control.name||/^(submit|button|reset|file)$/i.test(control.type||''))return;
    if((control.type==='checkbox'||control.type==='radio')&&!control.checked)return;
    if(control.tagName==='SELECT'&&control.multiple){
     [...control.selectedOptions].forEach(option=>params.append(control.name,option.value));
    }else params.append(control.name,control.value||'');
   });
   params.set(searchField.name,String(track||'').trim());
   const action=new URL(form.getAttribute('action')||pageUrl,pageUrl);
   const method=String(form.getAttribute('method')||'get').toLowerCase();
   if(method==='get'){
    params.forEach((value,key)=>action.searchParams.set(key,value));
    requests.push({url:action.toString(),opts:{method:'GET'}});
   }else if(method==='post'){
    requests.push({url:action.toString(),opts:{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded','Accept':'text/html,application/xhtml+xml'},body:params.toString()}});
   }
  });
 }catch(_){}
 return [...new Map(requests.map(x=>[x.url+'|'+(x.opts.method||'GET'),x])).values()].slice(0,4);
}
async function musicaComFetchRequestVariants(request,timeout=14000){
 const pages=[],seen=new Set();
 const add=(body,source)=>{
  const text=String(body||'');
  if(text.length<80)return;
  const key=text.slice(0,700);
  if(seen.has(key))return;
  seen.add(key);
  pages.push({body:text,source,url:request.url});
 };
 const tasks=[
  fetchText(request.url,request.opts||{},8000)
 ];
 const labels=['native form request'];
 if((request.opts?.method||'GET').toUpperCase()==='GET'){
  tasks.push(fetchMusicaComReaderPage(request.url));
  labels.push('Jina Reader HTML/Markdown form request');
  tasks.push(fetchText('https://proxy.cors.dev/'+request.url,{headers:{Accept:'text/html,application/xhtml+xml'}},timeout));
  labels.push('CORS proxy HTML form request');
 }
 const settled=await Promise.allSettled(tasks);
 settled.forEach((result,index)=>{
  if(result.status==='fulfilled')add(result.value,labels[index]);
  else if(result.reason?.name!=='AbortError')lyricDiag('Musica.com',labels[index]+' failed',result.reason);
 });
 return pages;
}
function musicaComCandidateList(raw,baseUrl,track,artist){
 const candidates=[];
 for(const link of musicaComExtractLinks(raw,baseUrl)){
  if(link.kind!=='song')continue;
  const label=link.text;
  const parts=label.split(/\s+-\s+(?:Letra|Lyrics?)\s+-\s+/i);
  const title=(parts[0]||'').replace(/^\s*(?:LETRA|LYRICS?)\s*[:'“”"]*\s*/i,'').replace(/^Letras? de\s+/i,'').trim();
  if(!title)continue;
  const resultArtist=parts.length>1?parts.slice(1).join(' - ').replace(/\s+-\s+Musica\.com.*$/i,'').trim():artist;
  const titleScore=matchScore(title,'',track,artist);
  if(titleScore<80)continue;
  const score=matchScore(title,resultArtist,track,artist);
  candidates.push({url:link.url,title,artist:resultArtist,score:Math.max(score,titleScore),titleScore});
 }
 return [...new Map(candidates.sort((a,b)=>b.score-a.score||b.titleScore-a.titleScore).map(x=>[x.url,x])).values()].slice(0,12);
}
function musicaComArtistPageCandidates(raw,baseUrl,artist){
 return musicaComExtractLinks(raw,baseUrl).filter(x=>x.kind==='artist').map(link=>{
  const name=link.text.replace(/^Letras? de\s+/i,'').trim();
  return{url:link.url,name:name||artist,score:matchScore('',name||artist,'',artist)};
 }).filter(x=>x.score>=60).sort((a,b)=>b.score-a.score).slice(0,6);
}
function musicaComArtistSongCandidates(raw,baseUrl,track,artist){
 return musicaComCandidateList(raw,baseUrl,track,artist);
}
function musicaComPageTitleAndArtist(page,fallbackTitle,fallbackArtist){
 const doc=new DOMParser().parseFromString(page,'text/html');
 const heading=providerTextClean(doc.querySelector('h1')?.textContent||doc.querySelector('title')?.textContent||'');
 const parts=heading.split(/\s+-\s+(?:Letra|Lyrics?)\s+-\s+/i);
 const title=(parts[0]||'').replace(/^Letras? de\s+/i,'').trim()||fallbackTitle;
 let artist=parts.length>1?parts.slice(1).join(' - ').replace(/\s+-\s+Musica\.com.*$/i,'').trim():'';
 if(!artist){
  const artistLink=doc.querySelector('a[href*="letras.asp?letras="],a[href*="letras.asp%3Fletras%3D"]');
  artist=providerTextClean(artistLink?.textContent||'')||fallbackArtist;
 }
 return{title,artist};
}


async function musicaComIndexedSearch(track,artist){
 const queries=[
  'site:musica.com/letras.asp "'+track+'" "'+artist+'"',
  'site:musica.com "'+track+'" "'+artist+'"'
 ];
 let lastError=null;
 for(const query of queries){
  const urls=await indexedLyricPageUrls(query,'musica.com',url=>/\/letras\.asp$/i.test(url.pathname)&&!!url.searchParams.get('letra'),8);
  for(const url of urls){
   try{
    const pages=await musicaComFetchVariants(url.href,14000);
    for(const page of pages){
     const meta=musicaComPageTitleAndArtist(page.body,track,artist);
     if(matchScore(meta.title,meta.artist||artist,track,artist)<145)continue;
     const lyrics=normalizeCopyText(extractMusicaComLyrics(page.body)||extractLyricsFromReaderText(page.body,meta.title)||extractLyricsFromReaderText(page.body,track));
     if(lyrics&&lyrics.length>=60)return{provider:'Musica.com',title:meta.title||track,artist:meta.artist||artist,url:url.href,lyrics,synced:false};
    }
   }catch(error){lastError=error}
  }
 }
 if(lastError)lyricDiag('Musica.com','Indexed search fallback could not read a matching page',lastError);
 return null;
}

async function musicaComSearch(track,artist){
 const query=String(track+' '+artist).trim();
 if(!query)return null;
 const searchNames=artistSearchNames(artist).slice(0,3);
 const searchModes=[
  ...searchNames.map(name=>({q:track+' '+name,label:'song + artist',formQuery:track+' '+name})),
  ...searchNames.map(name=>({q:name,label:'artist',formQuery:track})),
  {q:track,label:'song title',formQuery:track}
 ];
 const songCandidates=new Map(),artistCandidates=new Map(),pagesSeen=new Set();
 const pageVariantCache=new Map(),formVariantCache=new Map();
 let searchPageCount=0,formRequestCount=0,artistPageCount=0,lyricPageCount=0,lyricContainerCount=0;
 lyricDiag('Musica.com','Searching Musica.com native HTML');
 const stableUrl=(value)=>{
  try{const url=new URL(value);url.hash='';url.searchParams.sort();return url.href}
  catch(_){return String(value||'')}
 };
 const cachedLoad=async(cache,key,loader)=>{
  if(cache.has(key))return cache.get(key);
  const pending=Promise.resolve().then(loader).catch(error=>{cache.delete(key);throw error});
  cache.set(key,pending);
  return pending;
 };
 const fetchPageVariants=(url,timeout=14000)=>
  cachedLoad(pageVariantCache,stableUrl(url),()=>musicaComFetchVariants(url,timeout));
 const fetchFormVariants=(request,timeout=14000)=>{
  const method=String(request.opts?.method||'GET').toUpperCase();
  const url=stableUrl(request.url);
  let body=String(request.opts?.body||'');
  if(body){
   const params=new URLSearchParams(body);params.sort();body=params.toString();
  }
  const key=method+'|'+url+'|'+body;
  return cachedLoad(formVariantCache,key,()=>{
   formRequestCount++;
   return musicaComFetchRequestVariants(request,timeout);
  });
 };
 const collect=(pages)=>{
  for(const page of pages){
   const pageKey=page.url+'|'+page.body.slice(0,500);
   if(pagesSeen.has(pageKey))continue;
   pagesSeen.add(pageKey);searchPageCount++;
   musicaComCandidateList(page.body,page.url,track,artist).forEach(x=>songCandidates.set(x.url,x));
   musicaComArtistPageCandidates(page.body,page.url,artist).forEach(x=>artistCandidates.set(x.url,x));
  }
 };
 const collectFormResults=async(pages,formQuery)=>{
  for(const page of pages){
   const requests=musicaComSearchFormRequests(page.body,page.url,formQuery);
   for(const request of requests)collect(await fetchFormVariants(request,14000));
  }
 };
 const searchUrl=q=>'https://www.musica.com/letras.asp?q='+encodeURIComponent(q)+'&ref=si';
 for(const mode of searchModes){
  const url=searchUrl(mode.q);
  const pages=await fetchPageVariants(url,14000);
  collect(pages);
  await collectFormResults(pages,mode.formQuery||query);
  if(songCandidates.size)break;
  if(artistCandidates.size&&mode.label==='artist')break;
 }
 const getArtistPages=async()=>{
  for(const item of [...artistCandidates.values()].sort((a,b)=>b.score-a.score).slice(0,6)){
   const variants=await fetchPageVariants(item.url,14000);
   artistPageCount+=variants.length;
   for(const page of variants){
    const meta=musicaComPageTitleAndArtist(page.body,'',item.name||artist);
    const confirmedArtist=meta.artist||meta.title||item.name||artist;
    if(matchScore('',confirmedArtist,'',artist)<60&&matchScore('',item.name||artist,'',artist)<60)continue;
    musicaComArtistSongCandidates(page.body,page.url,track,confirmedArtist).forEach(x=>songCandidates.set(x.url,x));
   }
   await collectFormResults(variants,track);
  }
 };
 if(artistCandidates.size)await getArtistPages();

 const candidates=[...songCandidates.values()].sort((a,b)=>b.score-a.score).slice(0,16);
 for(const item of candidates){
  const variants=await fetchPageVariants(item.url,14000);
  for(const page of variants){
   lyricPageCount++;
   const meta=musicaComPageTitleAndArtist(page.body,item.title,item.artist||artist);
   const verifiedTitleScore=matchScore(meta.title,'',track,artist);
   const candidateTitleScore=matchScore(item.title,'',track,artist);
   if(Math.max(verifiedTitleScore,candidateTitleScore)<80)continue;
   const pageArtistScore=meta.artist?artistNameMatchScore(meta.artist,artist):artistNameMatchScore(item.artist||artist,artist);
   if(pageArtistScore<60)continue;
   const lyrics=normalizeCopyText(extractMusicaComLyrics(page.body)||extractLyricsFromReaderText(page.body,meta.title)||extractLyricsFromReaderText(page.body,item.title));
   if(lyrics&&lyrics.length>=60){
    lyricContainerCount++;
    return{provider:'Musica.com',title:meta.title||item.title,artist:meta.artist||item.artist||artist,url:item.url,lyrics,synced:false};
   }
   if(/id=["']letra["']/i.test(page.body))lyricContainerCount++;
  }
 }
 const detail='HTML pages '+searchPageCount+', form searches '+formRequestCount+', artist pages '+artistPageCount+', song links '+songCandidates.size+', lyric pages '+lyricPageCount+', lyric containers '+lyricContainerCount;
 lyricDiag('Musica.com','Native HTML search completed',detail+'; trying indexed song-page fallback');
 const indexed=await musicaComIndexedSearch(track,artist).catch(error=>{lyricDiag('Musica.com','Indexed search failed',error);return null});
 if(indexed){delete lyricDiagnostics['Musica.com'];return indexed}
 lyricDiag('Musica.com','Native and indexed searches completed',detail+'; no matching song-page links or usable lyric containers were found.');
 return null;
}
function geniusIsNonStandardLyricsVariant(...values){
 const combined=values.filter(Boolean).join(' ');
 return /\b(?:isolated[\s_-]+vocals?|vocal[\s_-]+isolation|vocals?[\s_-]+only|vocal[\s_-]+stems?|remix(?:es|ed)?|re[\s_-]?mix(?:es|ed)?|club[\s_-]+mix|demo(?:[\s_-]+version)?|rough[\s_-]+mix|alternate[\s_-]+take|live[\s_-]+version|karaoke|instrumental)\b/i.test(combined);
}

function geniusIsExactRequestedSong(title,primaryArtist,track,artist){
 const songTitle=String(title||'').trim();
 const mainArtist=String(primaryArtist||'').trim();
 return !!songTitle&&norm(songTitle)===norm(track)&&!!mainArtist&&artistSameNameScore(mainArtist,artist)>=95;
}

async function geniusPublicMetadataSearch(track,artist){
 const results=new Map();
 const queries=[artist+' '+track,track+' '+artist].filter(Boolean);
 for(const query of [...new Set(queries)]){
  const endpoint='https://genius.com/api/search/multi?'+new URLSearchParams({per_page:'5',q:query});
  let data=null;
  try{data=await fetchJsonWithCors(endpoint,12000)}
  catch(error){lyricDiag('Genius','Genius public search fallback failed for '+query,error);continue}
  const sections=Array.isArray(data?.response?.sections)?data.response.sections:[];
  const songSection=sections.find(section=>section?.type==='song');
  const hits=Array.isArray(songSection?.hits)?songSection.hits:[];
  hits.forEach(hit=>{
   const song=hit?.result||{};
   const title=String(song.title||song.title_with_featured||'').trim();
   const primary=String(song.primary_artist?.name||song.primaryArtist?.name||'').trim();
   const artists=String(song.artist_names||primary||'').trim();
   const url=String(song.url||'').trim();
   if(!url||!title)return;
   if(!geniusIsExactRequestedSong(title,primary,track,artist))return;
   if(geniusIsNonStandardLyricsVariant(title,song.full_title||song.title_with_featured,url))return;
   const score=matchScore(title,primary||artists,track,artist);
   const meta={
    title,
    fullTitle:song.full_title||song.title_with_featured||title,
    artists:artists||primary||artist,
    primaryArtist:{name:primary||artists||artist},
    album:song.album?.name?{name:song.album.name}:null
   };
   if(!results.has(url)||results.get(url)._score<score)results.set(url,{url,meta,_score:score});
  });
  if(results.size>=1)break;
 }
 return [...results.values()].sort((a,b)=>b._score-a._score).slice(0,1);
}

async function geniusMetadataSearch(track,artist){
 const results=new Map(),names=artistSearchNames(artist).slice(0,4);
 let metadataEndpointFailure='';
 for(const searchArtist of names){
  const endpoint='https://api.sv443.net/geniurl/search?'+new URLSearchParams({q:searchArtist+' '+track,threshold:'0.65'});
  let data;
  lyricDiag('Genius','Requesting metadata for '+searchArtist);
  try{data=await fetchJSON(endpoint,{},10000)}
  catch(error){
   const status=Number(error?.status)||0;
   if(status>=400&&status<500&&status!==429){
    metadataEndpointFailure='HTTP '+status;
    continue;
   }
   lyricDiag('Genius','Direct metadata request failed; trying proxy',error);
   try{data=await fetchJSON('https://proxy.cors.dev/'+endpoint,{headers:{Accept:'application/json'}},14000)}
   catch(proxyError){
    metadataEndpointFailure=proxyError?.message||String(proxyError);
    continue;
   }
  }
  const rows=Array.isArray(data?.all)&&data.all.length?data.all:(data?.top?[data.top]:[]);
  rows.map(x=>({...x,_score:matchScore(x.meta?.title,x.meta?.primaryArtist?.name||x.meta?.artists,track,artist)}))
   .filter(x=>x.url&&geniusIsExactRequestedSong(x.meta?.title,x.meta?.primaryArtist?.name,track,artist)&&
    !geniusIsNonStandardLyricsVariant(x.meta?.title,x.meta?.fullTitle,x.url))
   .forEach(item=>results.set(item.url,{...results.get(item.url),...item,_score:Math.max(item._score,results.get(item.url)?._score||0)}));
  if(results.size>=1)break;
 }
 if(!results.size){
  const fallback=await geniusPublicMetadataSearch(track,artist).catch(error=>{
   lyricDiag('Genius','Both Genius metadata searches failed',error);
   return[];
  });
  fallback.forEach(item=>results.set(item.url,item));
  if(fallback.length)delete lyricDiagnostics['Genius'];
  else if(metadataEndpointFailure)lyricDiag('Genius','Metadata service unavailable; public search returned no match',metadataEndpointFailure);
 }
 return [...results.values()].sort((a,b)=>b._score-a._score).slice(0,1);
}

function cleanGeniusLyricsText(raw,track=''){
 const title=/^(?:letra(?:s)?|lyrics?|paroles?|lirik|şarkı\s+sözleri|song\s+text)\s*(?:(?:de|del|for|of)\b|[:：—-])/i;
 const trackKey=norm(track);
 const lines=String(raw||'').replace(/\r\n?/g,'\n').replace(/\u00a0/g,' ').split('\n');
 const cleaned=[];
 for(const rawLine of lines){
  const line=rawLine.replace(/[\t ]+/g,' ').trim();
  if(!line)continue;
  const lineKey=norm(line).replace(/\s+lyrics?$/,'');
  if(trackKey&&lineKey===trackKey)continue;
  if(/^(?:lyrics?|letra|paroles?|song lyrics)\s*$/i.test(line))continue;
  if(isLyricSectionHeading(line))continue;
  const bracket=line.match(/^\[\s*([^\]]{1,180})\s*\]$/);
  if(bracket&&title.test(bracket[1].trim()))continue;
  cleaned.push(line);
 }
 return normalizeCopyText(cleaned.join('\n'));
}
function extractGeniusLyrics(raw,track='',fromSelectedContainer=false){
 if(!raw)return'';
 const candidates=[];
 if(typeof DOMParser!=='undefined'){
  try{
   const doc=new DOMParser().parseFromString(String(raw),'text/html');
   let nodes=[...doc.querySelectorAll('[data-lyrics-container="true"]')];
   if(!nodes.length)nodes=[...doc.querySelectorAll('div[class*="Lyrics__Container"]:not([class*="Sidebar"])')];
   if(!nodes.length)nodes=[...doc.querySelectorAll('div.lyrics')];
   if(nodes.length){
    // Keep top-level lyric blocks only, then join every block in document order.
    nodes=nodes.filter(node=>!nodes.some(parent=>parent!==node&&parent.contains(node)));
    for(const node of nodes){
     const clone=node.cloneNode(true);
     clone.querySelectorAll('[data-exclude-from-selection],[class*="LyricsHeader__"],[class*="ContributorsCreditSong__"],[class*="Sidebar"],button,script,style,noscript,iframe,svg').forEach(x=>x.remove());
     clone.querySelectorAll('br').forEach(br=>br.replaceWith(doc.createTextNode('\n')));
     const text=cleanGeniusLyricsText(clone.textContent||'',track);
     // Individual Genius blocks can be only one or two lines; do not filter them separately.
     if(text)candidates.push(text);
    }
   }
   if(!candidates.length&&fromSelectedContainer){
    const clone=doc.body?.cloneNode(true)||doc.documentElement?.cloneNode(true);
    clone?.querySelectorAll('[class*="LyricsHeader__"],[class*="ContributorsCreditSong__"],button,script,style,noscript,iframe,svg').forEach(x=>x.remove());
    clone?.querySelectorAll('br').forEach(br=>br.replaceWith(doc.createTextNode('\n')));
    const text=cleanGeniusLyricsText(clone?.textContent||'',track);
    if(text)candidates.push(text);
   }
  }catch(_){}
 }
 if(!candidates.length){
  const source=descriptionToText(raw);
  const lines=source.split(/\r?\n/).map(line=>line.trim());
  const trackKey=norm(track);
  let start=lines.findIndex(line=>/^(?:#{1,4}\s*)?(?:lyrics?|letra|paroles?)\s*$/i.test(line));
  if(start<0&&trackKey)start=lines.findIndex(line=>norm(line).replace(/\s+lyrics?$/,'')===trackKey);
  if(start>=0||fromSelectedContainer){
   const out=[];
   for(const line of lines.slice(start>=0?start+1:0)){
    if(/^(?:#{1,3}\s*)?(?:you might also like|credits|comments|about the song|more lyrics)\b/i.test(line))break;
    if(line)out.push(line);
   }
   const text=cleanGeniusLyricsText(out.join('\n'),track);
   if(text)candidates.push(text);
  }
 }
 const combined=cleanGeniusLyricsText(candidates.join('\n'),track);
 return combined.length>=60&&combined.split('\n').filter(Boolean).length>=4?combined:'';
}
async function geniusPageVariants(url){
 const parsed=new URL(url);
 if(parsed.protocol!=='https:'||!/(^|\.)genius\.com$/i.test(parsed.hostname))throw new Error('Genius returned an unexpected page URL.');
 const pages=[],seen=new Set();
 const add=(body,source)=>{
  const text=String(body||'');
  if(text.length<80)return;
  const key=text.slice(0,1200);
  if(seen.has(key))return;
  seen.add(key);pages.push({body:text,source,url});
 };
 const settled=await Promise.allSettled([
  fetchText(url,{headers:{Accept:'text/html,application/xhtml+xml'}},8500),
  fetchText('https://proxy.cors.dev/'+url,{headers:{Accept:'text/html,application/xhtml+xml'}},14000)
 ]);
 if(settled[0].status==='fulfilled')add(settled[0].value,'direct page');
 else if(settled[0].reason?.name!=='AbortError')lyricDiag('Genius','Direct lyrics page request failed',settled[0].reason);
 if(settled[1].status==='fulfilled')add(settled[1].value,'CORS proxy raw HTML');
 else if(settled[1].reason?.name!=='AbortError')lyricDiag('Genius','CORS proxy HTML request failed',settled[1].reason);
 return pages;
}
async function geniusLyricsSearch(track,artist){
 const matches=await geniusMetadataSearch(track,artist);
 if(!matches.length)return[];
 const results=[];
 let lastError=null;
 for(const item of matches){
  const url=String(item.url||'');
  try{
   const pages=await geniusPageVariants(url);
   let lyrics='';
   for(const page of pages){
    lyrics=extractGeniusLyrics(page.body,track,page.source.startsWith('reader '));
    if(lyrics)break;
   }
   if(!lyrics){lastError=new Error('Genius page was reachable, but its lyrics block could not be isolated from the returned HTML/text.');continue}
   const meta=item.meta||{};
   results.push({
    provider:'Genius',
    title:meta.title||meta.fullTitle||track,
    artist:meta.artists||meta.primaryArtist?.name||artist,
    album:meta.album?.name||'',
    url,
    lyrics,
    synced:false
   });
  }catch(error){lastError=error}
 }
 if(results.length)delete lyricDiagnostics['Genius'];
 else lyricDiag('Genius','Genius matched the song, but lyrics could not be extracted',lastError||'No Genius lyrics page could be read.');
 return results;
}
async function fetchTextWithCors(url,opts={},timeout=14000){
 let lastError=null;
 for(const target of [url,'https://proxy.cors.dev/'+url]){
  try{
   const body=await fetchText(target,opts,timeout);
   if(/^\s*<(?:!doctype|html)\b/i.test(body))throw new Error('The Genie lyric endpoint returned an HTML page.');
   return body;
  }catch(error){lastError=error}
 }
 throw lastError||new Error('Source page could not be fetched.');
}
async function fetchJsonWithCors(url,timeout=14000){
 let lastError=null;
 for(const target of [url,'https://proxy.cors.dev/'+url]){
  try{
   const raw=await fetchText(target,{headers:{Accept:'application/json,text/plain,*/*'}},timeout);
   const source=String(raw||'').trim();
   const candidates=[source];
   const open=source.indexOf('('),close=source.lastIndexOf(')');
   if(open>=0&&close>open)candidates.push(source.slice(open+1,close).trim());
   for(const candidate of candidates){
    try{return JSON.parse(candidate.replace(/^\uFEFF/,''))}catch(_){}
   }
   throw new Error('The source returned an invalid JSON response.');
  }catch(error){lastError=error}
 }
 throw lastError||new Error('JSON source could not be fetched.');
}
function lyricTokenRatio(text,value){
 const hay=norm(text);
 const names=artistSearchNames(value);
 return Math.max(0,...names.map(name=>{
  const tokens=norm(name).split(/\s+/).filter(token=>token.length>1);
  return tokens.length?tokens.filter(token=>hay.includes(token)).length/tokens.length:0;
 }));
}
function cleanHindiTracksLyrics(value){
 let text=String(value||'').replace(/\r\n?/g,'\n').replace(/[\u200e\u200f\u200b\ufeff]/g,'').replace(/\u00a0/g,' ');
 const footer=/\s*(?:more songs for you|related songs|recommended songs|you may also like|related posts|popular songs)\s*:?\s*[\s\S]*$/i;
 const footerMatch=footer.exec(text);
 if(footerMatch)text=text.slice(0,footerMatch.index);
 const lines=text.split('\n').map(line=>line.trim()).filter(Boolean);
 const firstLyricsLine=lines.findIndex(line=>{
  if(/\b(?:lyrics?|song|movie|sung by|written by|music composed|music label|see music video|starring)\b/i.test(line))return false;
  const devanagari=(line.match(/[\u0900-\u097F]/g)||[]).length;
  const letters=(line.match(/[\p{L}]/gu)||[]).length;
  return devanagari>=3&&devanagari/Math.max(1,letters)>=0.25;
 });
 if(firstLyricsLine>0)lines.splice(0,firstLyricsLine);
 return providerTextClean(lines.join('\n'));
}

function extractHindiTracksLyrics(html,track=''){
 if(!html||typeof DOMParser==='undefined')return'';
 try{
  const doc=new DOMParser().parseFromString(String(html),'text/html');
  const directRoots=[...doc.querySelectorAll('.lyrics-content,.lyrics,.lyric-content,.song-lyrics,.lyrics-container')]
   .sort((a,b)=>(b.textContent||'').length-(a.textContent||'').length);
  for(const directRoot of directRoots){
   const directText=cleanHindiTracksLyrics(textFromLyricsNode(directRoot));
   const devanagariCount=(directText.match(/[\u0900-\u097F]/g)||[]).length;
   if(directText.length>=60&&devanagariCount>=40)return normalizeCopyText(directText);
  }
  const roots=[...doc.querySelectorAll('.entry-content,.post-content,.article-content,article')];
  const root=roots.sort((a,b)=>(b.textContent||'').length-(a.textContent||'').length)[0]||doc.body;
  const headings=[...root.querySelectorAll('h1,h2,h3,h4,h5,h6')];
  const startIndex=headings.findIndex(node=>/lyrics\s+in\s+hindi|hindi\s+lyrics|हिंदी|हिन्दी/i.test(node.textContent||''));
  if(startIndex>=0){
   const start=headings[startIndex];
   const end=headings.slice(startIndex+1).find(node=>/lyrics\s+in\s+english|english\s+lyrics/i.test(node.textContent||''))||null;
   const parts=[];let active=false,stopped=false;
   const walk=node=>{
    if(node===start){active=true;return}
    if(node===end){stopped=true;return}
    if(!active||stopped||!node)return;
    if(node.nodeType===3){parts.push(node.nodeValue||'');return}
    if(node.nodeType!==1&&node.nodeType!==9)return;
    const tag=String(node.nodeName||'').toUpperCase();
    if(/^(SCRIPT|STYLE|NOSCRIPT|NAV|FOOTER|ASIDE|FORM)$/.test(tag))return;
    if(tag==='BR'){parts.push('\n');return}
    for(const child of [...(node.childNodes||[])])walk(child);
    if(/^(P|DIV|LI|UL|OL|BLOCKQUOTE|PRE)$/.test(tag))parts.push('\n');
   };
   walk(root);
   const section=cleanHindiTracksLyrics(parts.join(''));
   if(section.length>=60&&section.split('\n').filter(Boolean).length>=4)return normalizeCopyText(section);
  }
  const fallback=textFromLyricsNode(root);
  const lines=String(fallback||'').split(/\r?\n/);
  const start=lines.findIndex(line=>/lyrics\s+in\s+hindi|hindi\s+lyrics|हिंदी|हिन्दी/i.test(line));
  if(start>=0){
   let end=lines.findIndex((line,index)=>index>start&&/lyrics\s+in\s+english|english\s+lyrics/i.test(line));
   if(end<0)end=lines.length;
   const section=providerTextClean(lines.slice(start+1,end).join('\n'));
   if(section.length>=60&&section.split('\n').filter(Boolean).length>=4)return normalizeCopyText(section);
  }
  return'';
 }catch(_){return''}
}
async function hinditracksLyricsSearch(track,artist){
 const query=String(track+' '+artist).trim();
 if(!query)return null;
 const candidates=new Map();
 const add=(title,url,context='')=>{
  try{
   const parsed=new URL(String(url||''));
   if(!['hinditracks.in','www.hinditracks.in'].includes(parsed.hostname))return;
   if(/^\/(?:category|tag|author|page|about|privacy-policy|terms-of-use)(?:\/|$)/i.test(parsed.pathname)||parsed.pathname==='/'||parsed.search)return;
   const cleanTitle=String(title||'').replace(/\s+/g,' ').trim();
   const key=parsed.origin+parsed.pathname;
   const score=matchScore(cleanTitle,context,track,artist);
   if(!candidates.has(key)||candidates.get(key).score<score)candidates.set(key,{url:key,title:cleanTitle,context,score});
  }catch(_){}
 };
 const searchQueries=[...new Set([query,track].map(x=>String(x||'').trim()).filter(Boolean))];
 for(const searchQuery of searchQueries){
  const apiUrls=[
   'https://www.hinditracks.in/wp-json/wp/v2/search?'+new URLSearchParams({search:searchQuery,per_page:'15',type:'post'}),
   'https://www.hinditracks.in/wp-json/wp/v2/posts?'+new URLSearchParams({search:searchQuery,per_page:'15',_fields:'link,title'})
  ];
  for(const apiUrl of apiUrls){
   try{
    const apiResults=await fetchJsonWithCors(apiUrl,12000);
    if(Array.isArray(apiResults))apiResults.forEach(item=>add(item.title?.rendered||item.title,item.url||item.link,item.title?.rendered||item.title||''));
   }catch(error){lyricDiag('HindiTracks','WordPress search API failed',error)}
  }
  const searchUrl='https://www.hinditracks.in/?s='+encodeURIComponent(searchQuery);
  try{
   const html=await fetchLyricsSourcePage(searchUrl);
   const doc=new DOMParser().parseFromString(html,'text/html');
   const links=[...doc.querySelectorAll('article a[href],.entry-title a[href],.post-title a[href],h1 a[href],h2 a[href],h3 a[href],a[href]')];
   links.forEach(link=>{
    const article=link.closest('article')||link.parentElement;
    add(link.textContent||link.getAttribute('title')||'',link.href,article?.textContent||'');
   });
  }catch(error){lyricDiag('HindiTracks','WordPress search page failed',error)}
 }
 const ranked=[...candidates.values()].sort((a,b)=>b.score-a.score).slice(0,10);
 for(const candidate of ranked){
  try{
   const html=await fetchLyricsSourcePage(candidate.url);
   const doc=new DOMParser().parseFromString(html,'text/html');
   const pageTitle=String(doc.querySelector('h1')?.textContent||doc.querySelector('title')?.textContent||candidate.title).replace(/\s+/g,' ').trim();
   const pageContext=(doc.querySelector('meta[name="description"]')?.getAttribute('content')||'')+' '+(doc.querySelector('article')?.textContent||'').slice(0,2200);
   const titleTrackScore=matchScore(pageTitle,'',track,'');
   const combinedScore=matchScore(pageTitle,pageContext,track,artist);
   if(titleTrackScore<45&&combinedScore<100&&candidate.score<105)continue;
   const lyrics=extractHindiTracksLyrics(html,track);
   if(lyrics&&lyrics.length>=60){
    return{provider:'HindiTracks',title:pageTitle||track,artist,url:candidate.url,lyrics,synced:false,language:'Hindi'};
   }
  }catch(error){lyricDiag('HindiTracks','Matched page could not be read',error)}
 }
 if(!candidates.size&&!lyricDiagnostics['HindiTracks'])lyricDiag('HindiTracks','No matching HindiTracks page','No matching post was found');
 return null;
}
function genieTrackNameVariants(value){
 const original=String(value||'').replace(/\s+/g,' ').trim();
 if(!original)return[];
 const variants=[],seen=new Set();
 const add=value=>{const text=String(value||'').replace(/\s+/g,' ').trim(),key=norm(text);if(text&&key&&!seen.has(key)){seen.add(key);variants.push(text)}};
 add(original);
 add(original.replace(/[\(\[][^)\]]+[\)\]]/g,' ').replace(/\s+/g,' ').trim());
 for(const match of original.matchAll(/[\(\[]\s*([^\)\]]+?)\s*[\)\]]/g))add(match[1]);
 return variants.slice(0,5);
}
function genieTrackPageMetadata(html,track='',artist=''){
 const doc=new DOMParser().parseFromString(String(html||''),'text/html');
 const artistCandidates=[...doc.querySelectorAll('a[href*="artistInfo"],a[href*="/artist/"],.artist a,a.artist')].map(node=>providerTextClean(node.getAttribute('title')||node.textContent||'')).filter(Boolean);
 const pageArtist=artistCandidates.map(value=>({value,score:artistNameMatchScore(value,artist)})).sort((a,b)=>b.score-a.score)[0]?.value||artist;
 const titleCandidates=[...[...doc.querySelectorAll('h1,h2,h3,.song-title,.song-info .title,.info-zone .title,.title a,a.title')].map(node=>providerTextClean(node.getAttribute('title')||node.textContent||'')),providerTextClean(doc.querySelector('meta[property="og:title"]')?.getAttribute('content')||''),providerTextClean(doc.title||'')].filter(Boolean);
 const ranked=titleCandidates.map(value=>({value:value.replace(/\s*[-|]\s*(?:genie|지니).*$/i,'').trim(),score:matchScore(value,pageArtist,track,artist)})).filter(item=>item.value);
 return{title:ranked.sort((a,b)=>b.score-a.score)[0]?.value||track,artist:pageArtist};
}
function extractGenieLyricsFromPage(html,track=''){
 if(!html)return'';
 try{
  const doc=new DOMParser().parseFromString(String(html),'text/html');
  const clean=value=>{
   let lines=providerTextClean(value).split(/\r?\n/).map(line=>line.trim()).filter(Boolean);
   let marker=lines.findIndex(line=>/^(?:가사|lyrics?)$/i.test(line.replace(/^#+\s*/,'').trim()));
   let start=marker>=0?marker+1:-1;
   if(start<0){start=lines.findIndex(line=>norm(line).includes(norm(track))&&/\b\d{1,2}:\d{2}\b/.test(line));if(start>=0)start++}
   if(start>=0)lines=lines.slice(start);
   const footer=/^(?:뮤직비디오|이 아티스트의 인기곡|댓글 운영 원칙|전체 청취자수|전체 재생수|공지사항|플레이리스트 담기)$/i;
   const footerAt=lines.findIndex(line=>footer.test(line));if(footerAt>=0)lines=lines.slice(0,footerAt);
   lines=lines.filter(line=>!(/^(?:전체선택|프린트|닫기|듣기|담기|다운로드|선물하기|공유하기|오류신고하기|좋아요!?|가사)$/i.test(line)));
   const text=normalizeCopyText(lines.join('\n'));
   const hangul=(text.match(/[\uAC00-\uD7AF]/g)||[]).length;
   return text.length>=60&&hangul>=20&&text.split('\n').filter(Boolean).length>=4?text:'';
  };
  const candidates=[];
  const selectors=['#pLyrics','#lyrics','.lyrics','.lyric','.lyrics-area','.song-lyrics','[class*="lyrics"]','[id*="lyrics"]'];
  for(const selector of selectors){doc.querySelectorAll(selector).forEach(node=>{const text=clean(textFromLyricsNode(node));if(text)candidates.push(text)});if(candidates.length)break}
  if(candidates.length)return candidates.sort((a,b)=>b.length-a.length)[0];
  return clean(textFromLyricsNode(doc.body||doc.documentElement));
 }catch(_){return''}
}
function genieLyricsFromResponse(raw){
 const source=String(raw||'').trim();if(!source)return'';
 let data;
 try{data=JSON.parse(source)}catch(_){const open=source.indexOf('('),close=source.lastIndexOf(')');if(open<0||close<=open)return'';try{data=JSON.parse(source.slice(open+1,close))}catch(_){return''}}
 if(typeof data?.lyrics==='string')return normalizeCopyText(data.lyrics);
 let lyricMap=data?.lyrics&&typeof data.lyrics==='object'?data.lyrics:(data?.data&&typeof data.data==='object'?data.data:data);
 if(lyricMap&&typeof lyricMap==='object'&&!Array.isArray(lyricMap)&&lyricMap.lyrics&&typeof lyricMap.lyrics==='object')lyricMap=lyricMap.lyrics;
 let rows=Object.entries(lyricMap||{}).filter(([key,value])=>/^\d+$/.test(key)&&typeof value==='string'&&value.trim());
 if(!rows.length)rows=Object.entries(lyricMap||{}).filter(([,value])=>typeof value==='string'&&value.trim()&&String(value).length<800);
 rows.sort((a,b)=>Number(a[0])-Number(b[0]));
 return normalizeCopyText(rows.map(([,line])=>line).join('\n'));
}
function genieSearchCandidates(html,track,artist){
 const doc=new DOMParser().parseFromString(String(html||''),'text/html');
 const found=new Map();
 const add=(id,titleValue,artistValue,context='')=>{
  const key=String(id||'').trim();if(!/^\d+$/.test(key))return;
  const title=providerTextClean(titleValue||'').replace(/\bTITLE\b/g,'').trim();
  const songArtist=providerTextClean(artistValue||'').replace(/\s+/g,' ').trim();
  const titleScore=matchScore(title,songArtist||artist,track,artist);
  const artistScore=artistNameMatchScore(songArtist||context,artist);
  if(title&&titleScore<105&&norm(title)!==norm(track))return;
  if(songArtist&&artistScore<65&&!norm(context).includes(norm(artist)))return;
  const previous=found.get(key),candidate={id:key,title:title||track,artist:songArtist||artist,score:titleScore+artistScore};
  if(!previous||candidate.score>previous.score)found.set(key,candidate);
 };
 const rows=[...doc.querySelectorAll('table.list-wrap tr.list,div.search_song tr.list,tr.list[songid],tr[songid],.search_song .list')];
 rows.forEach(row=>{
  const href=row.querySelector('a[href*="songInfo?xgnm="]')?.getAttribute('href')||'';
  const id=String(row.getAttribute('songid')||href.match(/[?&]xgnm=(\d+)/i)?.[1]||'');
  const titleNode=row.querySelector('td.info a.title,a.title.ellipsis,a.title,.title a,[class*="title"] a');
  const artistNodes=[...row.querySelectorAll('td.info a.artist,a.artist.ellipsis,a.artist,a[href*="artistInfo"]')];
  const songArtist=[...new Set(artistNodes.map(node=>providerTextClean(node.getAttribute('title')||node.textContent||'')).filter(Boolean))].join(', ');
  add(id,titleNode?.getAttribute('title')||titleNode?.textContent||'',songArtist,row.textContent||'');
 });
 doc.querySelectorAll('a[href*="songInfo?xgnm="]').forEach(anchor=>{
  const href=String(anchor.getAttribute('href')||''),id=href.match(/[?&]xgnm=(\d+)/i)?.[1]||'';
  const row=anchor.closest('tr,li,.list,.search_song,.song-item')||anchor.parentElement?.parentElement?.parentElement||anchor.parentElement;
  if(!row)return;
  const titleNode=row.querySelector('a.title,a[class*="title"],.title a')||anchor;
  const artistNodes=[...row.querySelectorAll('a.artist,a[href*="artistInfo"],a[href*="/artist/"]')];
  const songArtist=[...new Set(artistNodes.map(node=>providerTextClean(node.getAttribute('title')||node.textContent||'')).filter(Boolean))].join(', ');
  add(id,titleNode?.getAttribute('title')||titleNode?.textContent||anchor.textContent,songArtist,row.textContent||'');
 });
 return[...found.values()].sort((a,b)=>b.score-a.score).slice(0,12);
}
async function genieIndexedSearch(track,artist){
 const titles=genieTrackNameVariants(track);
 const queries=titles.flatMap(title=>['site:genie.co.kr/detail/songInfo "'+title+'" "'+artist+'"','site:genie.co.kr/detail/songInfo "'+title+'"']);
 for(const query of queries.slice(0,6)){
  try{
   const urls=await indexedLyricPageUrls(query,'genie.co.kr',url=>/\/detail\/songInfo\/?$/i.test(url.pathname)&&!!url.searchParams.get('xgnm'),8);
   for(const url of urls){
    try{
     const html=await fetchLyricsSourcePage(url.href),meta=genieTrackPageMetadata(html,track,artist);
     if(matchScore(meta.title,meta.artist,track,artist)<125||artistNameMatchScore(meta.artist,artist)<70)continue;
     const lyrics=extractGenieLyricsFromPage(html,meta.title||track);
     if(lyrics)return{provider:'Genie',title:meta.title||track,artist:meta.artist||artist,album:'',url:url.href,lyrics,synced:false,language:'Korean'};
    }catch(_){}
   }
  }catch(_){}
 }
 return null;
}

async function genieLyricsSearch(track,artist){
 delete lyricDiagnostics['Genie'];
 const trackNames=genieTrackNameVariants(track),artistNames=artistSearchNames(artist).slice(0,4),queries=[];
 const addQuery=value=>{const query=String(value||'').trim();if(query&&!queries.includes(query))queries.push(query)};
 trackNames.slice(0,3).forEach(title=>artistNames.slice(0,3).forEach(name=>{addQuery(title+' '+name);addQuery(name+' '+title)}));
 const candidates=new Map();let lastSearchError=null;
 for(const query of queries.slice(0,6)){
  try{
   const url='https://www.genie.co.kr/search/searchMain?'+new URLSearchParams({query});
   const html=await fetchLyricsSourcePage(url);
   genieSearchCandidates(html,track,artist).forEach(candidate=>{
    const old=candidates.get(candidate.id);
    if(!old||candidate.score>old.score)candidates.set(candidate.id,candidate);
   });
  }catch(error){lastSearchError=error}
  if(candidates.size>=10)break;
 }
 const ranked=[...candidates.values()].sort((a,b)=>b.score-a.score).slice(0,10);let lastError=lastSearchError;
 for(const candidate of ranked){
  const pageUrl='https://www.genie.co.kr/detail/songInfo?xgnm='+candidate.id;let lyrics='';
  try{
   const raw=await fetchTextWithCors('https://dn.genie.co.kr/app/purchase/get_msl.asp?'+new URLSearchParams({path:'a',songid:candidate.id}),{headers:{Accept:'application/json,text/javascript,text/plain,*/*'}},15000);
   lyrics=genieLyricsFromResponse(raw);
  }catch(error){lastError=error}
  if(lyrics.length<60){
   try{
    const page=await fetchLyricsSourcePage(pageUrl),meta=genieTrackPageMetadata(page,track,artist);
    if(matchScore(meta.title,meta.artist,track,artist)>=120&&artistNameMatchScore(meta.artist,artist)>=65){
     lyrics=extractGenieLyricsFromPage(page,meta.title||track);
     if(lyrics&&lyrics.length>=60){delete lyricDiagnostics['Genie'];return{provider:'Genie',title:meta.title||candidate.title,artist:meta.artist||candidate.artist,album:'',url:pageUrl,lyrics,synced:false,language:'Korean'}}
    }
   }catch(error){lastError=error}
  }
  if(lyrics.length>=60){delete lyricDiagnostics['Genie'];return{provider:'Genie',title:candidate.title||track,artist:candidate.artist||artist,album:'',url:pageUrl,lyrics,synced:false,language:'Korean'}}
 }
 const indexed=await genieIndexedSearch(track,artist).catch(error=>{lastError=error;return null});
 if(indexed){delete lyricDiagnostics['Genie'];return indexed}
 lyricDiag('Genie','Search, track API, and indexed-page lookup exhausted',lastError||'No matching Genie track with readable lyrics was found.');
 return null;
}

function parseBugsTimedLyrics(value){
 const source=String(value||'').replace(/&amp;/g,'&');
 const out=[];
 for(const item of source.split('＃')){
  const divider=item.indexOf('|');
  if(divider<1)continue;
  const seconds=Number(item.slice(0,divider));
  const line=item.slice(divider+1).trim();
  if(!Number.isFinite(seconds)||!line)continue;
  const minutes=Math.floor(seconds/60),rest=seconds-minutes*60;
  out.push('['+String(minutes).padStart(2,'0')+':'+rest.toFixed(2).padStart(5,'0')+'] '+line);
 }
 return normalizeCopyText(out.join('\n'));
}
function extractBugsLyricsFromPage(html){
 const doc=new DOMParser().parseFromString(String(html||''),'text/html');
 const cleanCandidate=(raw,requireMarker=false)=>{
  let text=providerTextClean(raw||'');
  if(!text)return'';
  const attribution=/(?:Bugs|벅스)\s*(?:님이\s*)?(?:등록해\s*주신|등록한|제공한)\s*가사(?:입니다)?\.?/i;
  const attributionMatch=attribution.exec(text);
  let hasMarker=!!attributionMatch;
  if(attributionMatch)text=text.slice(attributionMatch.index+attributionMatch[0].length);
  const lines=text.split(/\r?\n/).map(line=>line.trim()).filter(Boolean);
  const lyricMarker=lines.findIndex(line=>/^(?:#+\s*)?(?:가사|lyrics?)\s*[:：]?$/i.test(line));
  if(lyricMarker>=0){
   hasMarker=true;
   text=lines.slice(lyricMarker+1).join('\n');
  }
  if(requireMarker&&!hasMarker)return'';
  text=text.replace(/(?:^|\n)\s*(?:#+\s*)?(?:이\s*곡의\s*영상|이\s*곡이\s*담긴\s*뮤직pd\s*앨범|함께\s*들으면\s*좋은\s*곡|곡\s*목록|기타\s*기능|뮤직비디오|가사\s*(?:오류\s*)?(?:제보|신고)|lyrics?\s*report|report\s*lyrics)(?=$|\s|[:：])[\s\S]*$/i,'');
  // Reader output can place the page's next section directly after the final lyric.
  text=text.replace(/\s*(?:#{1,3}\s*)?(?:이\s*곡의\s*영상|이\s*곡이\s*담긴\s*뮤직pd\s*앨범|함께\s*들으면\s*좋은\s*곡|곡\s*목록|기타\s*기능)(?=$|\s|[:：])[\s\S]*$/i,'');
  text=text.split(/\r?\n/).filter(line=>!(/^(?:가사\s*(?:오류\s*)?(?:제보|신고)|lyrics?\s*report|report\s*lyrics)$/i.test(line.trim()))).join('\n');
  text=normalizeCopyText(text);
  const hangul=(text.match(/[\uAC00-\uD7AF]/g)||[]).length;
  return text.length>=60&&hangul>=20?text:'';
 };
 const selectors=[
  '.lyricsContainer xmp','.lyricsContainer','#lyrics','.lyrics','.lyric',
  '.lyrics-content','.lyric-content','[class*="lyrics"]','[class*="lyric"]'
 ];
 const seen=new Set();
 for(const selector of selectors){
  const nodes=[...doc.querySelectorAll(selector)];
  for(const node of nodes){
   if(seen.has(node))continue;
   seen.add(node);
   const xmp=node.matches('xmp')?node:node.querySelector('xmp');
   const text=cleanCandidate(xmp?.textContent||textFromLyricsNode(node));
   if(text)return text;
  }
 }
 // The full page is a last resort only when Bugs explicitly labels the lyric block.
 try{
  const bodyText=textFromLyricsNode(doc.body||doc.documentElement);
  const text=cleanCandidate(bodyText,true);
  if(text)return text;
 }catch(_){}
 return '';
}
function bugsTrackPageMetadata(html,fallbackTitle='',fallbackArtist=''){
 const doc=new DOMParser().parseFromString(String(html||''),'text/html');
 const heading=providerTextClean(
  doc.querySelector('h1')?.textContent||
  doc.querySelector('meta[property="og:title"]')?.getAttribute('content')||
  doc.title||''
 ).replace(/\s*[-|]\s*벅스.*$/i,'').trim();
 const artistLink=doc.querySelector('a[href*="/artist/"]');
 const artist=providerTextClean(artistLink?.textContent||'')||fallbackArtist;
 const title=heading.split(/\s*\/\s*/)[0]?.trim()||fallbackTitle;
 return{title:title||fallbackTitle,artist};
}
function bugsKoreanTrackAliasesFromText(track,value){
 const source=String(value||'');
 const escaped=String(track||'').replace(/[.*+?^$()|[\]\\]/g,char=>'\\'+char);
 if(!escaped||!/[a-z]/i.test(track))return[];
 const aliases=[];
 const add=value=>{
  const alias=String(value||'').replace(/\s+/g,' ').trim().replace(/^[\s"'“”‘’]+|[\s"'“”‘’]+$/g,'');
  if(alias&&hasHangulText(alias)&&norm(alias)!==norm(track)&&alias.length<=48&&!aliases.some(x=>norm(x)===norm(alias)))aliases.push(alias);
 };
 const after=new RegExp(escaped+'\\s*[（(]\\s*([^()（）]{1,48})\\s*[)）]','giu');
 for(const match of source.matchAll(after))add(match[1]);
 const before=new RegExp('[（(]\\s*([^()（）]{1,48})\\s*[)）]\\s*'+escaped,'giu');
 for(const match of source.matchAll(before))add(match[1]);
 return aliases.slice(0,5);
}
async function bugsSearchKoreanTrackAliases(track,artist){
 const trackNames=genieTrackNameVariants(track);
 if(!trackNames.some(name=>/[a-z]/i.test(name)))return[];
 const names=artistSearchNames(artist).filter(Boolean).slice(0,3);
 if(!names.length)return[];
 const queries=[...new Set(trackNames.flatMap(title=>names.slice(0,2).map(name=>'"'+title+'" "'+name+'"')))].slice(0,4);
 for(const query of queries){
  for(const engine of ['https://www.google.com/search?','https://www.bing.com/search?']){
   try{
    const target=engine+new URLSearchParams({q:query});
    const html=await fetchText('https://proxy.cors.dev/'+target,{headers:{Accept:'text/html,application/xhtml+xml'}},12000);
    const doc=new DOMParser().parseFromString(html,'text/html');
    const blocks=[...doc.querySelectorAll('div.MjjYud,li.b_algo,div.g')];
    if(!blocks.length){
     doc.querySelectorAll('h3').forEach(heading=>{
      const block=heading.closest('li.b_algo,div.MjjYud,div.g')||heading.parentElement?.parentElement;
      if(block&&!blocks.includes(block))blocks.push(block);
     });
    }
    for(const block of blocks){
     const heading=String(block.querySelector('h3')?.textContent||'').replace(/\s+/g,' ').trim();
     const body=String(block.textContent||'').replace(/\s+/g,' ').trim();
     const combined=heading+' '+body,combinedKey=norm(combined);
     if(!trackNames.some(name=>combinedKey.includes(norm(name))))continue;
     if(!names.some(name=>combinedKey.includes(norm(name))))continue;
     const aliases=[...trackNames.flatMap(name=>[
      ...bugsKoreanTrackAliasesFromText(name,heading),
      ...bugsKoreanTrackAliasesFromText(name,body)
     ])];
     const unique=[...new Map(aliases.map(value=>[norm(value),value])).values()];
     if(unique.length)return unique;
    }
   }catch(error){
    if(error?.name==='AbortError')throw error;
   }
  }
 }
 return[];
}
async function bugsIndexedSearch(track,artist,trackAliases=[]){
 const titles=[...new Map([...genieTrackNameVariants(track),...trackAliases]
  .map(value=>[norm(value),String(value||'').trim()]).filter(([key,value])=>key&&value)).values()];
 const artists=artistSearchNames(artist).slice(0,3);
 const queries=[...new Set(titles.flatMap(title=>[
  ...artists.slice(0,2).map(name=>'site:music.bugs.co.kr/track "'+title+'" "'+name+'"'),
  'site:music.bugs.co.kr/track "'+title+'"'
 ]))].slice(0,8);
 let lastError=null;
 for(const query of queries){
  const urls=await indexedLyricPageUrls(query,'music.bugs.co.kr',url=>/^\/track\/\d+\/?$/i.test(url.pathname),8);
  for(const url of urls){
   try{
    const html=await fetchLyricsSourcePage(url.href);
    const meta=bugsTrackPageMetadata(html,track,artist);
    const pageArtistScore=artistNameMatchScore(meta.artist,artist);
    const titleScore=Math.max(...titles.map(title=>matchScore(meta.title,meta.artist,title,artist)));
    const exactTitle=titles.some(title=>norm(meta.title)===norm(title));
    const lyrics=extractBugsLyricsFromPage(html);
    if(lyrics&&pageArtistScore>=70&&(exactTitle||titleScore>=115)){
     return{provider:'Bugs',title:meta.title||track,artist:meta.artist||artist,album:'',url:url.href,lyrics,synced:false,language:'Korean'};
    }
   }catch(error){lastError=error}
  }
 }
 if(lastError)lyricDiag('Bugs','Indexed Bugs track-page fallback failed',lastError);
 return null;
}
function bugsSearchListFromResponse(data){
 if(Array.isArray(data?.list))return data.list;
 if(Array.isArray(data?.data?.list))return data.data.list;
 if(Array.isArray(data?.result?.list))return data.result.list;
 if(Array.isArray(data))return data;
 return[];
}
function bugsTrackIdFromRow(row){
 const anchors=[...(row?.matches?.('a[href]')?[row]:[]),...(row?.querySelectorAll?.('a[href]')||[])];
 for(const anchor of anchors){
  const href=String(anchor.getAttribute('href')||'');
  const match=href.match(/\/track\/(\d+)(?:[/?#]|$)/i);
  if(match)return match[1];
 }
 const attributes=[
  row?.getAttribute?.('trackid'),
  row?.getAttribute?.('trackId'),
  row?.getAttribute?.('data-track-id'),
  row?.getAttribute?.('data-trackid'),
  row?.dataset?.trackId,
  row?.dataset?.trackid
 ];
 const attr=attributes.find(value=>/^\d+$/.test(String(value||'')));
 if(attr)return String(attr);
 const input=row?.querySelector?.('input[type="checkbox"][value],input[name="check"][value]');
 const value=String(input?.value||'').trim();
 return/^\d+$/.test(value)?value:'';
}
function bugsTrackRowsFromAlbum(doc){
 const rows=[...doc.querySelectorAll([
  'table.list.trackList tbody tr',
  'table.trackList tbody tr',
  'tr[albumid]',
  'tr[albumId]',
  '.trackList li',
  'ul.trackList > li',
  '.trackList .track',
  '[class*="trackList"] tr',
  '[class*="track-list"] li'
 ].join(','))];
 const candidates=rows.length?rows:[...doc.querySelectorAll('a[href*="/track/"]')].map(anchor=>
  anchor.closest('tr,li,.track')||anchor.parentElement?.parentElement||anchor.parentElement||anchor
 );
 const seen=new Set();
 return candidates.filter(row=>{
  const anchor=row.matches?.('a[href*="/track/"]')?row:row.querySelector?.('a[href*="/track/"]');
  const match=String(anchor?.getAttribute('href')||'').match(/\/track\/(\d+)(?:[/?#]|$)/i);
  if(!match||seen.has(match[1]))return false;
  seen.add(match[1]);return true;
 });
}
function bugsTrackInfoFromRow(row){
 const trackAnchor=row.matches?.('a[href*="/track/"]')?row:row.querySelector?.('a[href*="/track/"]');
 const titleNode=row.querySelector?.('p.title a[title],p.title a,.title a[title],.title a')||trackAnchor;
 const artistNodes=[...row.querySelectorAll?.('p.artist a[title],p.artist a,.artist a[title],.artist a,a[href*="/artist/"]')||[]]
  .filter(node=>!node.classList.contains('more'));
 const title=String(titleNode?.getAttribute('title')||titleNode?.textContent||'').replace(/\s+/g,' ').trim();
 const artist=[...new Set(artistNodes.map(node=>String(node.getAttribute('title')||node.textContent||'').replace(/\s+/g,' ').trim()).filter(Boolean))].join(', ');
 return{title,artist,id:bugsTrackIdFromRow(row)};
}
async function bugsLyricsSearch(track,artist,extraTitleSources=[]){
 delete lyricDiagnostics['Bugs'];
 const sourceAliases=(Array.isArray(extraTitleSources)?extraTitleSources:[])
  .flatMap(title=>bugsKoreanTrackAliasesFromText(track,title));
 let discoveredAliases=[...new Map(sourceAliases.map(alias=>[norm(alias),alias])).values()];
 if(!discoveredAliases.length){
  discoveredAliases=await bugsSearchKoreanTrackAliases(track,artist).catch(error=>{
   if(error?.name==='AbortError')throw error;
   lyricDiag('Bugs','Korean alternate-title lookup failed',error);
   return[];
  });
 }
 const trackNames=[...new Map([...genieTrackNameVariants(track),...discoveredAliases].map(value=>[norm(value),String(value||'').trim()]).filter(([key,value])=>key&&value)).values()];
 const artistNames=artistSearchNames(artist);
 const hangulArtist=artistNames.find(hasHangulText)||artist;
 const romanArtist=artistNames.find(name=>/[a-z]/i.test(name)&&!hasHangulText(name));
 const bilingualArtist=romanArtist&&hasHangulText(hangulArtist)?romanArtist+' ('+hangulArtist+')':String(artist||'').trim();
 const bilingualQuery=bilingualArtist+' - '+track+(discoveredAliases.length?' ('+discoveredAliases.join(', ')+')':'');
 const queries=[...new Set([
  bilingualQuery,
  ...trackNames.flatMap(title=>artistNames.slice(0,2).map(name=>String(title+' '+name).trim())),
  ...trackNames
 ].filter(Boolean))].slice(0,7);
 const candidates=new Map();
 let lastError=null;
 for(let queryIndex=0;queryIndex<queries.length;queryIndex++){
  const query=queries[queryIndex];
  try{
   const url='https://m.bugs.co.kr/api/getSearchList?'+new URLSearchParams({type:'track',query,page:'1',size:'50'});
   const data=await fetchJsonWithCors(url,15000);
   const list=bugsSearchListFromResponse(data);
   list.forEach(item=>{
    const title=String(item?.track_title||item?.title||item?.track?.title||'').replace(/\s+/g,' ').trim();
    const albumId=String(item?.album?.album_id||item?.album_id||item?.albumId||'').trim();
    const trackId=String(item?.track_id||item?.trackId||item?.trackid||item?.id||'').trim();
    const artistNames=Array.isArray(item?.artists)?item.artists.map(row=>String(row?.artist_nm||row?.name||'').trim()).filter(Boolean):[];
    const songArtist=artistNames.join(', ')||String(item?.artist_nm||item?.artist||'').trim();
    if(!title||(!albumId&&!/^\d+$/.test(trackId)))return;
    const exactTitle=trackNames.some(name=>norm(title)===norm(name));
    const artistMatch=artistNames.some(name=>artistNameMatchScore(name,artist)>=70)||artistNameMatchScore(songArtist,artist)>=70;
    // Korean catalogues may return the native Hangul title (e.g. 낙원) for an English alias (Paradise).
    const koreanAliasTitle=!!(artistMatch&&trackNames.slice(1).some(name=>norm(title)===norm(name))&&hasHangulText(title));
    // Always require the catalogue artist to match; an exact title (e.g. Paradise) is not enough.
    if(!artistMatch)return;
    const score=Math.max(...trackNames.map(name=>matchScore(title,songArtist,name,artist)))+(queryIndex===0?8:0)+(koreanAliasTitle?30:0);
    if(!exactTitle&&score<125&&!koreanAliasTitle)return;
    const key=trackId&&/^\d+$/.test(trackId)?'t:'+trackId:'a:'+albumId+'|'+norm(title);
    const previous=candidates.get(key);
    const candidate={id:/^\d+$/.test(trackId)?trackId:'',albumId,title,artist:songArtist,artistNames,score,exactTitle,artistMatch,koreanAliasTitle,combinedQuery:queryIndex===0};
    if(!previous)candidates.set(key,candidate);
    else{
     const chosen=Number(candidate.artistMatch)>Number(previous.artistMatch)||candidate.score>previous.score?candidate:previous;
     candidates.set(key,{...chosen,combinedQuery:previous.combinedQuery||candidate.combinedQuery,artistNames:[...new Set([...(previous.artistNames||[]),...(candidate.artistNames||[])])]});
    }
   });
  }catch(error){lastError=error}
 }
 const ranked=[...candidates.values()].sort((a,b)=>
  Number(b.artistMatch)-Number(a.artistMatch)||
  Number(b.exactTitle)-Number(a.exactTitle)||
  Number(b.koreanAliasTitle)-Number(a.koreanAliasTitle)||
  Number(b.combinedQuery)-Number(a.combinedQuery)||
  b.score-a.score
 ).slice(0,12);
 const resolved=[];
 for(const candidate of ranked){
  if(candidate.id){resolved.push(candidate);continue}
  try{
   const albumHtml=await fetchLyricsSourcePage('https://music.bugs.co.kr/album/'+candidate.albumId);
   const albumDoc=new DOMParser().parseFromString(albumHtml,'text/html');
   const rows=bugsTrackRowsFromAlbum(albumDoc);
   const trackMatches=rows.map(row=>bugsTrackInfoFromRow(row)).filter(row=>row.id&&row.title);
   const match=trackMatches.map(row=>{
    const exactTitle=norm(row.title)===norm(candidate.title)||norm(row.title)===norm(track);
    const titleScore=matchScore(row.title,row.artist,track,artist);
    const apiArtistMatch=candidate.artistNames.some(name=>artistNameMatchScore(row.artist,name)>=82);
    const userArtistMatch=artistNameMatchScore(row.artist,artist)>=70;
    return{...row,exactTitle,titleScore,apiArtistMatch,userArtistMatch};
   }).filter(row=>(row.apiArtistMatch||row.userArtistMatch)&&(row.exactTitle||row.titleScore>=130))
    .sort((a,b)=>Number(b.apiArtistMatch)-Number(a.apiArtistMatch)||Number(b.userArtistMatch)-Number(a.userArtistMatch)||Number(b.exactTitle)-Number(a.exactTitle)||b.titleScore-a.titleScore)[0];
   if(!match)continue;
   resolved.push({...candidate,id:match.id,title:match.title,artist:match.artist||candidate.artist});
  }catch(error){lastError=error}
 }
 let legacyCandidates=[];
 if(!resolved.length){
  for(const query of queries){
   try{
    const url='https://music.bugs.co.kr/search/track?'+new URLSearchParams({q:query});
    const html=await fetchLyricsSourcePage(url);
    const doc=new DOMParser().parseFromString(html,'text/html');
    const rows=[...doc.querySelectorAll('tr')].filter(row=>row.querySelector('a[href*="/track/"]'));
    rows.forEach(row=>{
     const info=bugsTrackInfoFromRow(row);
     if(!info.id||!info.title)return;
     const exactTitle=trackNames.some(name=>norm(info.title)===norm(name));
     const artistMatch=artistNameMatchScore(info.artist,artist)>=70;
     const score=Math.max(...trackNames.map(name=>matchScore(info.title,info.artist,name,artist)));
     if(!artistMatch)return;
     if(!exactTitle&&score<145)return;
     legacyCandidates.push({...info,score,exactTitle,artistMatch});
    });
   }catch(error){lastError=error}
  }
  resolved.push(...legacyCandidates.sort((a,b)=>Number(b.artistMatch)-Number(a.artistMatch)||Number(b.exactTitle)-Number(a.exactTitle)||b.score-a.score).slice(0,6));
 }
 let lyricError=lastError;
 for(const candidate of resolved.slice(0,10)){
  let lyrics='',synced=false;
  try{
   const data=await fetchJsonWithCors('https://music.bugs.co.kr/player/lyrics/N/'+candidate.id,14000);
   lyrics=normalizeCopyText(typeof data?.lyrics==='string'?data.lyrics:typeof data==='string'?data:'');
  }catch(error){lyricError=error}
  if(lyrics.length<60){
   try{
    const timed=await fetchJsonWithCors('https://music.bugs.co.kr/player/lyrics/T/'+candidate.id,14000);
    const timedText=typeof timed?.lyrics==='string'?timed.lyrics:typeof timed==='string'?timed:'';
    const timedLyrics=parseBugsTimedLyrics(timedText);
    if(timedLyrics.length>=60){lyrics=timedLyrics;synced=true}
   }catch(error){lyricError=error}
  }
  if(lyrics.length<60){
   try{
    const page=await fetchLyricsSourcePage('https://music.bugs.co.kr/track/'+candidate.id);
    lyrics=extractBugsLyricsFromPage(page);
   }catch(error){lyricError=error}
  }
  if(lyrics.length>=60){
   delete lyricDiagnostics['Bugs'];
   return{provider:'Bugs',title:candidate.title,artist:candidate.artist||artist,album:'',url:'https://music.bugs.co.kr/track/'+candidate.id,lyrics,synced,language:'Korean'};
  }
 }
 lyricDiag('Bugs','API and regular track-page attempts exhausted',!resolved.length?(lastError||'The mobile search results did not lead to a matching album track.'):(lyricError||'The Bugs lyrics API and regular track-page fallback returned no usable lyrics.'));
 const indexed=await bugsIndexedSearch(track,artist,trackNames.slice(1)).catch(error=>{lyricDiag('Bugs','Indexed fallback failed',error);return null});
 if(indexed){delete lyricDiagnostics['Bugs'];return indexed}
 if(!resolved.length)lyricDiag('Bugs','No Bugs track ID could be resolved',lastError||'The mobile search results and indexed search did not lead to a matching track.');
 else lyricDiag('Bugs','Matched track lyrics could not be read',lyricError||'The Bugs lyrics API and track-page fallbacks returned no usable lyrics.');
 return null;
}

function parolesNetSlug(value){
 return norm(value).replace(/\s+/g,'-').replace(/-+/g,'-').replace(/^-+|-+$/g,'');
}
function extractParolesNetLyrics(html){
 const doc=new DOMParser().parseFromString(String(html||''),'text/html');
 const node=doc.querySelector('.song-text');
 if(!node)return'';
 const lyrics=normalizeCopyText(textFromLyricsNode(node));
 return lyrics.length>=60&&lyrics.split('\n').filter(Boolean).length>=4?lyrics:'';
}
function parolesNetPageMetadata(doc){
 const heading=String(doc.querySelector('h1')?.textContent||doc.querySelector('meta[property="og:title"]')?.getAttribute('content')||doc.title||'').replace(/\s+/g,' ').trim();
 const match=heading.match(/paroles\s+de\s+la\s+chanson\s+(.+?)\s+par\s+(.+?)(?:\s*[-|].*)?$/i)||
  heading.match(/^paroles\s+(.+?)\s+par\s+(.+?)(?:\s*[-|].*)?$/i);
 if(match)return{title:match[1].trim(),artist:match[2].trim()};
 return{title:'',artist:''};
}
async function parolesNetSearch(track,artist){
 delete lyricDiagnostics['Paroles.net'];
 const urls=[],seen=new Set();
 const addUrl=value=>{
  try{
   const url=new URL(String(value||'').replace(/&amp;/g,'&'));
   if(!/(^|\.)paroles\.net$/i.test(url.hostname))return;
   const parts=url.pathname.split('/').filter(Boolean);
   if(parts.length!==2||!/^paroles-/i.test(parts[1]))return;
   url.hash='';url.search='';
   const key=url.href.replace(/\/$/,'');
   if(!seen.has(key)){seen.add(key);urls.push(key)}
  }catch(_){}
 };
 const artistSlug=parolesNetSlug(artist),trackSlug=parolesNetSlug(track);
 if(artistSlug&&trackSlug)addUrl('https://www.paroles.net/'+artistSlug+'/paroles-'+trackSlug);
 const query='site:paroles.net "'+track+'" "'+artist+'"';
 for(const engine of ['https://www.google.com/search?q=','https://www.bing.com/search?q=']){
  try{
   const searchUrl=engine+encodeURIComponent(query);
   const html=await fetchText('https://proxy.cors.dev/'+searchUrl,{headers:{Accept:'text/html,application/xhtml+xml'}},14000);
   const doc=new DOMParser().parseFromString(html,'text/html');
   doc.querySelectorAll('a[href]').forEach(anchor=>{
    let href=String(anchor.getAttribute('href')||'');
    try{
     const link=new URL(href,searchUrl);
     if(/(^|\.)google\./i.test(link.hostname)||/(^|\.)bing\.com$/i.test(link.hostname)){
      href=link.searchParams.get('q')||link.searchParams.get('url')||'';
     }
    }catch(_){}
    addUrl(href);
   });
   for(const match of html.matchAll(/https?:\/\/(?:www\.)?paroles\.net\/[a-z0-9-]+\/paroles-[a-z0-9-]+/gi))addUrl(match[0]);
  }catch(_){}
 }
 let lastError=null;
 for(const url of urls.slice(0,8)){
  try{
   const html=await fetchLyricsSourcePage(url);
   const doc=new DOMParser().parseFromString(html,'text/html');
   const meta=parolesNetPageMetadata(doc);
   if(!meta.title||matchScore(meta.title,meta.artist||artist,track,artist)<125)continue;
   const lyrics=extractParolesNetLyrics(html);
   if(!lyrics)continue;
   return{provider:'Paroles.net',title:meta.title,artist:meta.artist||artist,album:String(doc.querySelector('.album a,.album')?.textContent||'').trim(),url,lyrics,synced:false,language:'French'};
  }catch(error){lastError=error}
 }
 lyricDiag('Paroles.net',urls.length?'Matched page could not be read':'No matching Paroles.net page found',lastError||'No matching page with a .song-text lyrics block was found.');
 return null;
}

function extractCifraClubReaderLyrics(raw,track,artist){
 const source=descriptionToText(raw);
 if(!source)return'';
 const lines=source.split(/\r?\n/).map(line=>line.replace(/^\s*(?:[-*]\s*)?/,'').trim());
 const clean=line=>String(line||'')
  .replace(/^\s*\\+/,'')
  .replace(/^\s*#{1,6}\s*/,'')
  .replace(/^\*\*(.*)\*\*$/,'$1')
  .trim();
 const titleKeys=cifraClubTrackSearchNames(track,artist).map(norm).filter(Boolean);
 const lyricsIndex=lines.findIndex(line=>/^(?:lyrics?|letra(?:\s+da\s+m[uú]sica)?)\s*$/i.test(clean(line)));
 const titleIndex=lines.findIndex(line=>{
  const key=norm(clean(line));
  return titleKeys.some(title=>key===title||key.startsWith(title+' '));
 });
 const start=lyricsIndex>=0?lyricsIndex+1:(titleIndex>=0?titleIndex+1:-1);
 if(start<0)return'';
 const footer=/^(?:song details|track details|sent by|all artists|songs|tools|community|subscriptions|about|download the app|follow cifra club|more music on|language|appearance|close ad|chord version menu|informa(?:ç|c)ões da música|composi(?:ç|c)ão\s*:|essa informa(?:ç|c)ão está errada|envio por|menu de versões|related songs|you may also like|comments|share|official video|report an issue)$/i;
 const out=[];
 let started=false;
 for(let i=start;i<lines.length;i++){
  const rawLine=lines[i],line=clean(rawLine);
  if(!line)continue;
  if(footer.test(line)||/^#{1,3}\s+(?:song details|track details|all artists|songs|tools|community|subscriptions|about)/i.test(rawLine))break;
  if(/^#{1,6}\s+/.test(rawLine)||/^!\s*[\[(]/.test(line))continue;
  if(/^(?:https?:\/\/|www\.)/i.test(line)||/^\(?https?:\/\//i.test(line))continue;
  if(/^\*\s*\*$/.test(line)||/^©\s*/i.test(line))continue;
  if(/^(?:media|more)$/i.test(line))continue;
  const key=norm(line);
  if(!started&&(titleKeys.includes(key)||/^(?:lyrics?|letra)$/i.test(line)))continue;
  started=true;
  out.push(line);
 }
 const result=providerTextClean(out.join('\n'));
 return cifraClubLyricsIsComplete(result)?result:'';
}

function cifraClubLyricsMetrics(value){
 const raw=providerTextClean(cifraClubDecodePayloadString(String(value||''))
  .replace(/<br\s*\/?>/gi,'\n')
  .replace(/<\/(?:p|div|li|section|article)>/gi,'\n')
  .replace(/<[^>]*>/g,' ')
  .replace(/&nbsp;/gi,' ')
  .replace(/&amp;/gi,'&')
  .replace(/&quot;/gi,'"')
  .replace(/&#39;|&apos;/gi,"'"));
 const lines=[];
 for(const rawLine of raw.split(/\n/)){
  let line=rawLine.trim();
  if(!line)continue;
  // Drop CifraClub's standalone source/chord-tab links, including Markdown links.
  line=line
   .replace(/\[[^\]]*\]\(\s*https?:\/\/[^)]+\)/gi,' ')
   .replace(/\(\s*https?:\/\/[^)]+\)/gi,' ')
   .replace(/https?:\/\/\S+/gi,' ')
   .trim();
  if(!line)continue;
  // These are page controls, not lyric text. Everything after them is UI as well.
  if(/^(?:key|scroll|options)$/i.test(line))break;
  lines.push(line);
 }
 const text=lines.join('\n').trim();
 const words=text.match(/[\p{L}\p{N}]+/gu)||[];
 return{text,characters:text.length,lineCount:lines.length,wordCount:words.length,score:text.length+words.length*4+lines.length*9};
}
function cifraClubLyricsIsComplete(value){
 const stats=cifraClubLyricsMetrics(value);
 return stats.characters>=280&&stats.wordCount>=45&&stats.lineCount>=8;
}
function cifraClubBestLyrics(candidates){
 return(candidates||[])
  .map(value=>cifraClubLyricsMetrics(value))
  .filter(item=>item.text&&item.characters>=280&&item.wordCount>=45&&item.lineCount>=8)
  .sort((a,b)=>b.score-a.score||b.characters-a.characters)[0]?.text||'';
}
function cifraClubDecodePayloadString(value){
 let decoded=String(value||'');
 for(let pass=0;pass<2;pass++){
  if(!/\\(?:["\\/bfnrt]|u[0-9a-fA-F]{4})/.test(decoded))break;
  try{decoded=JSON.parse('"'+decoded+'"')}
  catch(_){
   decoded=decoded.replace(/\\n/g,'\n').replace(/\\"/g,'"').replace(/\\\\/g,'\\');
   break;
  }
 }
 return decoded;
}
function cifraClubArtistIdFromSource(raw,artist){
 const source=String(raw||'');
 const escaped=/\\"id\\":(\d+),\\"name\\":\\"((?:\\\\.|[^"\\\\])*)/g;
 for(const match of source.matchAll(escaped)){
  const name=cifraClubDecodePayloadString(match[2]);
  if(name&&artistNameMatchScore(name,artist)>=90)return String(match[1]);
 }
 const plain=/"id"\s*:\s*(\d+)\s*,\s*"name"\s*:\s*"([^"]+)"/g;
 for(const match of source.matchAll(plain)){
  if(artistNameMatchScore(match[2],artist)>=90)return String(match[1]);
 }
 return'';
}
function cifraClubSongPayload(raw){
 const source=String(raw||'');
 const escaped=source.match(/\\"songData\\":\{\\"id\\":(\d+),\\"status\\":\d+,\\"content\\":\\"((?:\\\\.|[^"\\\\])*)/);
 if(escaped){
  const content=cifraClubDecodePayloadString(escaped[2]).replace(/\r/g,'').trim();
  if(content)return{id:Number(escaped[1]),content};
 }
 const plain=source.match(/"songData"\s*:\s*\{\s*"id"\s*:\s*(\d+)\s*,\s*"status"\s*:\s*\d+\s*,\s*"content"\s*:\s*"((?:\\.|[^"\\])*)/);
 if(plain){
  const content=cifraClubDecodePayloadString(plain[2]).replace(/\r/g,'').trim();
  if(content)return{id:Number(plain[1]),content};
 }
 return null;
}
async function fetchCifraClubPage(url,track,artist,parentSignal=null){
 let pageUrl=String(url||'');
 try{
  const parsed=new URL(pageUrl);
  if(!/\/letra\/?$/i.test(parsed.pathname))parsed.pathname=parsed.pathname.replace(/\/+$/,'')+'/letra/';
  pageUrl=parsed.href;
 }catch(_){}
 const attempts=[
  {name:'direct',url:pageUrl,opts:{headers:{Accept:'text/html,application/xhtml+xml'}},timeout:8000},
  {name:'Reader HTML',url:'https://r.jina.ai/'+pageUrl,opts:{headers:{Accept:'text/html','X-Respond-With':'html','X-Timeout':'15'}},timeout:18000},
  {name:'CORS proxy',url:'https://proxy.cors.dev/'+pageUrl,opts:{headers:{Accept:'text/html,application/xhtml+xml'}},timeout:14000},
  {name:'Reader Markdown',url:'https://r.jina.ai/'+pageUrl,opts:{headers:{Accept:'text/plain','X-Respond-With':'markdown','X-Timeout':'15'}},timeout:18000}
 ];
 const controller=new AbortController();
 const searchSignal=parentSignal||runningSearch?.controller?.signal||null;
 const abortSearch=()=>controller.abort();
 if(searchSignal){
  if(searchSignal.aborted)controller.abort();
  else searchSignal.addEventListener('abort',abortSearch,{once:true});
 }
 const failures=[];
 let remaining=attempts.length,completed=false,resolveWinner;
 const winnerPromise=new Promise(resolve=>{resolveWinner=resolve});
 const tasks=attempts.map(async attempt=>{
  try{
   const html=await fetchText(attempt.url,{...(attempt.opts||{}),signal:controller.signal},attempt.timeout);
   if(!html||html.trim().length<=100)throw new Error('empty response');
   const payload=cifraClubSongPayload(html);
   const candidates=[
    payload?.content,
    extractCifraClubLyrics(html),
    extractCifraClubReaderLyrics(html,track,artist)
   ];
   const lyricText=cifraClubBestLyrics(candidates);
   if(lyricText&&!completed){
    completed=true;
    resolveWinner({html,lyrics:lyricText,url:pageUrl,songId:payload?.id||0});
   }else if(!lyricText){
    const partial=candidates.map(cifraClubLyricsMetrics).sort((a,b)=>b.score-a.score)[0];
    failures.push(attempt.name+': no complete lyric block'+(partial?.text?' ('+partial.lineCount+' lines, '+partial.wordCount+' words)':''));
   }
  }catch(error){
   if(error?.name!=='AbortError'&&error?.message!=='Search stopped')failures.push(attempt.name+': '+(error?.message||String(error)));
  }finally{
   remaining--;
   if(remaining===0&&!completed){
    completed=true;
    resolveWinner(null);
   }
  }
 });
 try{
  const winner=await winnerPromise;
  if(searchSignal?.aborted){const stopped=new Error('Search stopped');stopped.name='AbortError';throw stopped}
  controller.abort();
  await Promise.allSettled(tasks);
  if(!winner)throw new Error(failures.join(' | ').slice(0,240)||'No readable lyrics response was returned.');
  return winner;
 }finally{
  controller.abort();
  if(searchSignal)searchSignal.removeEventListener('abort',abortSearch);
 }
}
function extractCifraClubLyrics(html){
 if(!html||typeof DOMParser==='undefined')return'';
 try{
  const payload=cifraClubSongPayload(html);
  const doc=new DOMParser().parseFromString(String(html),'text/html');
  const candidates=[payload?.content];
  const selectors=[
   'article[data-chord-container="true"] [data-chord-content="true"]',
   '[data-chord-content="true"]',
   'article[data-chord-container="true"]',
   'article [class*="lyrics"]',
   'article [class*="lyric"]',
   'article p._0TPj',
   'p._0TPj'
  ];
  for(const selector of selectors){
   doc.querySelectorAll(selector).forEach(node=>{
    const text=textFromLyricsNode(node);
    if(text)candidates.push(text);
   });
  }
  return cifraClubBestLyrics(candidates);
 }catch(_){return''}
}
function cifraClubTrackSearchNames(track,artist){
 const original=String(track||'').replace(/\s+/g,' ').trim();
 if(!original)return[];
 const names=[],seen=new Set();
 const add=value=>{
  const text=String(value||'').replace(/\s+/g,' ').trim();
  const key=norm(text);
  if(text&&key&&!seen.has(key)){seen.add(key);names.push(text)}
 };
 let stripped=original;
 for(const name of artistSearchNames(artist).sort((a,b)=>b.length-a.length)){
  const value=String(name||'').trim();
  if(!value)continue;
  const lower=stripped.toLowerCase();
  const target=value.toLowerCase();
  const index=lower.lastIndexOf(target);
  if(index<0||index+target.length!==lower.length)continue;
  const before=stripped.slice(0,index).replace(/[\s\-–—|,:]+$/,'').trim();
  if(before)stripped=before;
 }
 stripped=stripped.replace(/\s*[\(\[]\s*(?:part\.?|feat(?:uring)?\.?|ft\.?|participa(?:ç|c)ão\s+de)\s+[^)\]]+[\)\]]\s*$/i,'').trim();
 if(norm(stripped)!==norm(original))add(stripped);
 add(original);
 return names;
}
function cifraClubFeaturedArtists(title){
 const found=[];
 const pattern=/[\(\[]\s*(?:part\.?|feat(?:uring)?\.?|ft\.?|participa(?:ç|c)ão\s+de)\s+([^\)\]]+)[\)\]]/gi;
 for(const match of String(title||'').matchAll(pattern)){
  String(match[1]||'').split(/\s*(?:,|&|\+|\/|\be\b)\s*/i).forEach(name=>{
   const clean=name.trim();
   if(clean&&!found.some(value=>norm(value)===norm(clean)))found.push(clean);
  });
 }
 return found;
}
function cifraClubPageMetadata(doc,url,track,artist,raw=''){
 const heading=providerTextClean(
  doc.querySelector('article h1')?.textContent||
  doc.querySelector('h1')?.textContent||
  doc.querySelector('meta[property="og:title"]')?.getAttribute('content')||
  doc.querySelector('title')?.textContent||''
 );
 const ogTitle=String(doc.querySelector('meta[property="og:title"]')?.getAttribute('content')||heading);
 const cleanOg=ogTitle.replace(/\s*[-–—|]\s*Cifra Club.*$/i,'').trim();
 const titleParts=cleanOg.split(/\s+[-–—]\s+/);
 const parsedSong=titleParts[0]?.replace(/\s*\((?:letra da música|letra|lyrics?)\)\s*$/i,'').trim()||'';
 const parsedArtist=titleParts.length>1
  ?titleParts.slice(1).join(' - ').replace(/\s*\((?:letra da música|letra|lyrics?)\)\s*$/i,'').trim()
  :'';
 const pageTitle=parsedSong||heading.replace(/\s*[-–—|]\s*Cifra Club.*$/i,'').replace(/\s*\((?:letra da música|letra|lyrics?)\)\s*$/i,'').trim()||track;
 const pathArtist=decodeURIComponent(url.pathname.split('/').filter(Boolean)[0]||'').replace(/-/g,' ');
 const structuredArtists=[],structuredTitles=[];
 const readStructured=value=>{
  if(!value)return;
  if(Array.isArray(value)){value.forEach(readStructured);return}
  if(typeof value!=='object')return;
  const byArtist=value.byArtist||value.author||value.artist;
  if(typeof byArtist==='string')structuredArtists.push(byArtist);
  else if(Array.isArray(byArtist))byArtist.forEach(item=>structuredArtists.push(typeof item==='string'?item:item?.name||''));
  else if(byArtist?.name)structuredArtists.push(byArtist.name);
  if(value.name&&(/MusicRecording|MusicComposition|MusicProduct/i.test(String(value['@type']||''))))structuredTitles.push(value.name);
  Object.values(value).forEach(item=>{
   if(item&&typeof item==='object'&&item!==byArtist)readStructured(item);
  });
 };
 doc.querySelectorAll('script[type="application/ld+json"]').forEach(script=>{
  try{readStructured(JSON.parse(script.textContent||''))}catch(_){}
 });
 const artistCandidates=[...structuredArtists];
 if(parsedArtist)artistCandidates.push(parsedArtist);
 doc.querySelectorAll('a[href]').forEach(link=>{
  const href=String(link.getAttribute('href')||'');
  if(/^\/[a-z0-9-]+\/?$/i.test(href)&&link.textContent.trim())artistCandidates.push(link.textContent.trim());
 });
 if(pathArtist)artistCandidates.push(pathArtist);
 const uniqueArtists=[...new Set(artistCandidates.map(name=>String(name||'').replace(/\s+/g,' ').trim()).filter(Boolean))];
 const bestArtist=uniqueArtists.map(name=>({name,score:artistNameMatchScore(name,artist)})).sort((a,b)=>b.score-a.score)[0];
 const pageArtist=bestArtist?.score>=85?bestArtist.name:parsedArtist||pathArtist||artist;
 const titleCandidates=[pageTitle,...structuredTitles].filter(Boolean);
 const titleScore=Math.max(0,...titleCandidates.map(name=>matchScore(name,'',track,'')));
 const featuredArtists=cifraClubFeaturedArtists(pageTitle);
 const featuredScore=artist?Math.max(0,...featuredArtists.map(name=>artistNameMatchScore(name,artist))):0;
 const artistScore=artist?Math.max(bestArtist?.score||0,artistNameMatchScore(pageArtist,artist),featuredScore):100;
 const payload=cifraClubSongPayload(raw);
 return{title:pageTitle,artist:pageArtist,titleScore,artistScore,featuredArtists,songId:payload?.id||0};
}
function cifraClubArtistSlugVariants(value){
 const raw=String(value||'').trim();
 const names=[];
 const withY=raw.replace(/\s*(?:&|\+)\s*|\s+\band\b\s+/gi,' y ').replace(/\s+/g,' ').trim();
 if(withY&&norm(withY)!==norm(raw))names.push(withY);
 if(raw)names.push(raw);
 const slugs=[],seen=new Set();
 names.forEach(name=>{
  const slug=lyricsSlug(name);
  if(slug&&!seen.has(slug)){seen.add(slug);slugs.push(slug)}
 });
 return slugs;
}

async function cifraClubArtistListingCandidates(artist,trackNames,language='pt'){
 const found=new Map();
 const expectedSlugs=new Set(cifraClubArtistSlugVariants(artist));
 const hostRoots=language==='pt'?['cifraclub.com.br']:['cifraclub.com','cifraclub.com.br'];
 const matchesSongText=value=>{
  const key=norm(String(value||''));
  if(!key)return false;
  return trackNames.some(name=>{
   const wanted=norm(name);
   return wanted&&(key===wanted||key.includes(wanted));
  });
 };
 const add=(value,context='')=>{
  try{
   const url=new URL(String(value||''),'https://www.cifraclub.com.br');
   const host=url.hostname.toLowerCase().replace(/^www\./,'');
   if(!hostRoots.includes(host))return;
   const parts=url.pathname.split('/').filter(Boolean);
   if(parts.length<2||parts.length>3)return;
   if(!expectedSlugs.has(lyricsSlug(decodeURIComponent(parts[0]))))return;
   const songPart=decodeURIComponent(parts[1]).replace(/-/g,' ');
   const isNumericId=/^\d+$/.test(songPart);
   if(isNumericId){
    if(!matchesSongText(context))return;
   }else{
    const songKey=norm(songPart);
    const matchesTrack=trackNames.some(name=>{
     const titleKey=norm(name);
     return titleKey&&(songKey===titleKey||songKey.startsWith(titleKey+' '));
    });
    const score=Math.max(0,...trackNames.map(name=>matchScore(songPart,'',name,'')));
    if(!matchesTrack&&score<88)return;
   }
   const candidate=new URL('/'+parts[0]+'/'+parts[1]+'/letra/',url.origin);
   found.set(candidate.href,candidate);
  }catch(_){}
 };
 const scanBody=(body,baseUrl)=>{
  if(!body)return;
  try{
   const doc=new DOMParser().parseFromString(String(body),'text/html');
   doc.querySelectorAll('a[href]').forEach(anchor=>{
    const context=[
     anchor.textContent,
     anchor.getAttribute('title'),
     anchor.getAttribute('aria-label'),
     anchor.getAttribute('data-title'),
     anchor.getAttribute('data-song-title'),
     anchor.closest('li,article,[data-song]')?.textContent
    ].filter(Boolean).join(' ');
    add(anchor.getAttribute('href'),context);
   });
  }catch(_){}
  const source=String(body);
  const escapedHref=/\\"href\\":\\"((?:\\\\.|[^"\\\\])*)\\"/g;
  for(const match of source.matchAll(escapedHref)){
   const href=cifraClubDecodePayloadString(match[1]);
   const context=source.slice(match.index,Math.min(source.length,match.index+1800))
    .replace(/\\\\n/g,' ')
    .replace(/\\"/g,'"');
   add(href,context);
  }
  const absolute=/https?:\/\/(?:www\.)?cifraclub\.com(?:\.br)?\/[a-z0-9-]+\/(?:[a-z0-9-]+|\d+)(?:\/letra)?\/?/gi;
  for(const match of source.matchAll(absolute)){
   const context=source.slice(match.index,Math.min(source.length,match.index+1800)).replace(/\\\\n/g,' ').replace(/\\"/g,'"');
   add(match[0],context);
  }
 };
 const fetchAttempts=url=>[
  {name:'direct',url,opts:{headers:{Accept:'text/html,application/xhtml+xml'}},timeout:8000},
  {name:'Reader HTML',url:'https://r.jina.ai/'+url,opts:{headers:{Accept:'text/html','X-Respond-With':'html','X-Timeout':'15'}},timeout:18000},
  {name:'CORS proxy',url:'https://proxy.cors.dev/'+url,opts:{headers:{Accept:'text/html,application/xhtml+xml'}},timeout:14000}
 ];
 const readPage=async url=>{
  try{return await fetchFirstSuccessfulText(fetchAttempts(url),120,'CifraClub artist page was not readable.')}
  catch(error){
   if(error?.name==='AbortError'||runningSearch?.controller?.signal?.aborted)throw error;
   return'';
  }
 };
 for(const artistName of artistSearchNames(artist).slice(0,4)){
  for(const artistSlug of cifraClubArtistSlugVariants(artistName)){
   for(const hostRoot of hostRoots){
    const origin='https://www.'+hostRoot;
    const profileUrl=origin+'/'+artistSlug+'/';
    const profileBody=await readPage(profileUrl);
    if(profileBody){
     scanBody(profileBody,profileUrl);
     const artistId=cifraClubArtistIdFromSource(profileBody,artist);
     const exploreUrl=artistId?origin+'/explorar/musicas/?'+new URLSearchParams({
      artist:artistId,order:'alphabetical',transcription:'11'
     }).toString():'';
     const allSongsUrl=origin+'/'+artistSlug+'/musicas.html';
     const [exploreBody,allSongsBody]=await Promise.all([
      exploreUrl?readPage(exploreUrl):Promise.resolve(''),
      readPage(allSongsUrl)
     ]);
     if(exploreBody)scanBody(exploreBody,exploreUrl);
     if(allSongsBody)scanBody(allSongsBody,allSongsUrl);
    }else{
     const allSongsUrl=origin+'/'+artistSlug+'/musicas.html';
     const allSongsBody=await readPage(allSongsUrl);
     if(allSongsBody)scanBody(allSongsBody,allSongsUrl);
    }
    if(found.size)break;
   }
   if(found.size)break;
  }
  if(found.size)break;
 }
 return[...found.values()];
}
async function cifraClubLyricsSearch(track,artist,language='pt'){
 delete lyricDiagnostics['CifraClub'];
 const trackNames=cifraClubTrackSearchNames(track,artist);
 const artistNames=artistSearchNames(artist).slice(0,4);
 const hostRoots=language==='pt'?['cifraclub.com.br','cifraclub.com']:['cifraclub.com','cifraclub.com.br'];
 const candidates=new Map();
 const primaryArtistSlugs=cifraClubArtistSlugVariants(artistNames[0]||artist);
 const allArtistSlugs=[...new Set(artistNames.flatMap(name=>cifraClubArtistSlugVariants(name)))];
 const directUrls=[...new Set([
  ...hostRoots.flatMap(hostRoot=>trackNames.map(title=>'https://www.'+hostRoot+'/'+(primaryArtistSlugs[0]||lyricsSlug(artist))+'/'+lyricsSlug(title)+'/letra/')),
  ...hostRoots.flatMap(hostRoot=>trackNames.flatMap(title=>allArtistSlugs.map(slug=>'https://www.'+hostRoot+'/'+slug+'/'+lyricsSlug(title)+'/letra/')))
 ])];
 directUrls.forEach(value=>{
  try{const parsed=new URL(value);candidates.set(parsed.href,parsed)}catch(_){}
 });
 const primaryTrack=trackNames[0]||String(track||'').trim();
 const findMatchingPage=async candidateList=>{
  const list=(candidateList||[]).slice(0,12);
  if(!list.length)return null;
  const controller=new AbortController();
  const searchSignal=runningSearch?.controller?.signal||null;
  const abortSearch=()=>controller.abort();
  if(searchSignal){
   if(searchSignal.aborted)controller.abort();
   else searchSignal.addEventListener('abort',abortSearch,{once:true});
  }
  const tasks=list.map(async candidate=>{
   const page=await fetchCifraClubPage(candidate.href,primaryTrack||track,artist,controller.signal);
   const doc=new DOMParser().parseFromString(page.html,'text/html');
   const meta=cifraClubPageMetadata(doc,candidate,track,artist,page.html);
   if(meta.titleScore<85||meta.artistScore<85)throw new Error('CifraClub page did not match the requested track and artist.');
   return{
    provider:'CifraClub',
    title:meta.title,
    artist:meta.artist,
    url:page.url||candidate.href,
    lyrics:page.lyrics,
    synced:false,
    language:language==='es'?'Spanish':'Portuguese'
   };
  });
  try{
   const match=await Promise.any(tasks);
   controller.abort();
   await Promise.allSettled(tasks);
   return match;
  }catch(_){
   controller.abort();
   await Promise.allSettled(tasks);
   return null;
  }finally{
   controller.abort();
   if(searchSignal)searchSignal.removeEventListener('abort',abortSearch);
  }
 };
 // Try exact artist/title pages before loading artist listings or search indexes.
 const directMatch=await findMatchingPage([...candidates.values()].slice(0,4));
 if(directMatch){
  delete lyricDiagnostics['CifraClub'];
  return directMatch;
 }
 let listingCandidates=[];
 try{
  listingCandidates=await cifraClubArtistListingCandidates(artist,trackNames,language);
  listingCandidates.forEach(url=>candidates.set(url.href,url));
 }catch(error){
  if(error?.name==='AbortError')throw error;
 }
 if(listingCandidates.length){
  const listingMatch=await findMatchingPage(listingCandidates);
  if(listingMatch){
   delete lyricDiagnostics['CifraClub'];
   return listingMatch;
  }
 }
 const searchQueries=[];
 const addQuery=value=>{
  const query=String(value||'').trim();
  if(query&&!searchQueries.includes(query))searchQueries.push(query);
 };
 for(const hostRoot of hostRoots){
  const artistSlug=cifraClubArtistSlugVariants(artistNames[0]||artist)[0]||lyricsSlug(artist);
  if(artistSlug)addQuery('site:'+hostRoot+'/'+artistSlug+' "'+primaryTrack+'"');
  addQuery('site:'+hostRoot+' "'+primaryTrack+'" "'+artist+'"');
 }
 let indexedError=null;
 for(const query of searchQueries.slice(0,2)){
  const domain=query.match(/site:([^\s]+)/i)?.[1]||hostRoots[0];
  try{
   const urls=await indexedLyricPageUrls(
    query,
    domain,
    url=>/\/letra\/?$/i.test(url.pathname)||/^\/[^/]+\/\d+\/?$/i.test(url.pathname),
    10,
    target=>fetchFirstSuccessfulText([
     {name:'CORS proxy',url:'https://proxy.cors.dev/'+target,opts:{headers:{Accept:'text/html,application/xhtml+xml'}},timeout:10000},
     {name:'Reader',url:'https://r.jina.ai/'+target,opts:{headers:{Accept:'text/plain','X-Timeout':'12'}},timeout:14000}
    ],80,'CifraClub indexed search page was not readable.'),
    {engines:['https://www.google.com/search?q=','https://www.bing.com/search?q=']}
   );
   urls.forEach(url=>candidates.set(url.href,url));
  }catch(error){
   if(error?.name==='AbortError')throw error;
   indexedError=error;
  }
 }
 const indexedCandidates=[...candidates.values()].filter(url=>!directUrls.includes(url.href));
 const indexedMatch=await findMatchingPage(indexedCandidates);
 if(indexedMatch){
  delete lyricDiagnostics['CifraClub'];
  return indexedMatch;
 }
 delete lyricDiagnostics['CifraClub'];
 if(indexedError)lyricDiag('CifraClub','Direct, artist-listing and indexed search completed',indexedError);
 return null;
}

async function searchLanguageSpecificLyrics(track,artist,language,koreanArtist=artist,titleSources=[]){
 const providers=language==='hi'
  ?[['HindiTracks',()=>hinditracksLyricsSearch(track,artist)]]
  :language==='ko'
   ?[['Genie',()=>genieLyricsSearch(track,artist)],['Bugs',()=>bugsLyricsSearch(track,koreanArtist,titleSources)]]
   :language==='fr'
    ?[['Paroles.net',()=>parolesNetSearch(track,artist)]]
    :(language==='pt'||language==='es')
     ?[['CifraClub',()=>cifraClubLyricsSearch(track,artist,language)]]
     :[];
 if(!providers.length)return[];
 const tasks=await Promise.allSettled(providers.map(([,search])=>search()));
 return tasks.flatMap((task,index)=>task.status==='fulfilled'?(Array.isArray(task.value)?task.value:task.value?[task.value]:[]):[]);
}
function additionalLyricProviderRank(provider){
 const key=String(provider||'').toLowerCase().replace(/\s+/g,' ').trim();
 if(key.includes('genius'))return 0;
 if(key.includes('cifraclub'))return 1;
 if(key.includes('letras.com')||key==='letras')return 2;
 if(key.includes('musica.com')||key==='musica')return 3;
 if(key.includes('hinditracks')||key.includes('genie'))return 4;
 if(key.includes('bugs'))return 5;
 if(key.includes('paroles.net'))return 6;
 if(key.includes('letras.mus.br')||key.includes('letrasbr'))return 7;
 return 99;
}
function additionalLyricProviderLabel(provider){
 const key=String(provider||'').toLowerCase();
 if(key.includes('genius'))return'Genius';
 if(key.includes('cifraclub'))return'CifraClub';
 if(key.includes('hinditracks'))return'HindiTracks';
 if(key.includes('genie'))return'Genie';
 if(key.includes('bugs'))return'Bugs';
 if(key.includes('paroles.net'))return'Paroles.net';
 if(key.includes('letras.mus.br')||key.includes('letrasbr'))return'LetrasBR';
 if(key.includes('musica.com')||key==='musica')return'Musica';
 if(key.includes('letras.com')||key==='letras')return'Letras';
 return String(provider||'Lyrics');
}
function renderAdditionalLyrics(results,checks=[],heading='Additional lyric sources'){
 const usable=(results||[])
  .filter(item=>item?.lyrics&&String(item.lyrics).trim())
  .map((item,index)=>({item,index}))
  .sort((a,b)=>additionalLyricProviderRank(a.item.provider)-additionalLyricProviderRank(b.item.provider)||a.index-b.index)
  .map(entry=>entry.item);
 const box=E('section');
 box.appendChild(H2(heading));
 if(!usable.length){
  if(!checks.length)return null;
  box.appendChild(E('div','muted','All configured lyric source searches finished; no matching lyrics were found.'));
  checks.forEach(check=>{
   box.appendChild(E('div','muted',additionalLyricProviderLabel(check.provider)+': '+check.note));
  });
  return box;
 }
 usable.forEach(item=>{
  const details=E('details','details');
  const providerLabel=additionalLyricProviderLabel(item.provider);
  details.appendChild(E('summary','',providerLabel+' · '+item.title+' — '+item.artist+(item.synced?' · Synced lyrics':'')));
  const meta=E('div','muted',[item.album,item.language?'Language: '+item.language:'' ].filter(Boolean).join(' · '));
  if(meta.textContent)details.appendChild(meta);
  const formattedLyrics=item.provider==='Musica.com'?normalizeAdditionalLyricsText(item.lyrics):normalizeCopyText(item.lyrics);
  const pre=E('pre','',formattedLyrics);
  details.appendChild(pre);
  const acts=E('div','acts');
  const cp=E('button','','Copy lyrics');
  cp.onclick=()=>copyText(formattedLyrics,cp);
  acts.appendChild(cp);
  if(item.url)acts.appendChild(A(item.url,'Open source'));
  details.appendChild(acts);
  box.appendChild(details);
 });
 return box;
}

async function searchAdditionalLyrics(track,artist,language='en'){
 Object.keys(lyricDiagnostics).forEach(key=>delete lyricDiagnostics[key]);
 // Baseline lyric sources intentionally run for every language.
 const providers=[
  ['Genius',()=>geniusLyricsSearch(track,artist)],
  ['Letras.com',()=>letrasComSearch(track,artist)],
  ['Musica.com',()=>musicaComSearch(track,artist)],
  ...(language==='pt'||language==='es'?[['CifraClub',()=>cifraClubLyricsSearch(track,artist,language)]]:[])
 ];
 if(language==='pt')providers.push(['Letras.mus.br',()=>letrasMusSearch(track,artist)]);
 const tasks=await Promise.allSettled(providers.map(([,search])=>Promise.resolve().then(()=>search())));
 const value=i=>tasks[i].status==='fulfilled'?tasks[i].value:null;
 const seen=new Set();
 const results=providers.flatMap(([,search],index)=>{
  const result=value(index);
  return Array.isArray(result)?result:result?[result]:[];
 })
  .filter(item=>item?.lyrics&&String(item.lyrics).trim())
  .filter(item=>{
   const provider=String(item.provider||'').trim();
   const identity=String(item.url||[item.title,item.artist,norm(item.lyrics)].join('|'));
   const key=provider+'|'+identity;
   if(seen.has(key))return false;
   seen.add(key);
   return true;
  })
  .map((item,index)=>({item,index}))
  .sort((a,b)=>additionalLyricProviderRank(a.item.provider)-additionalLyricProviderRank(b.item.provider)||a.index-b.index)
  .map(x=>x.item);
 const checks=providers.map(([provider],i)=>({
  provider,
  found:(Array.isArray(value(i))?value(i).length>0:!!value(i)),
  note:tasks[i].status==='rejected'
   ?`request failed · ${tasks[i].reason?.message||'unknown error'}`
   :(lyricDiagnostics[provider]?[lyricDiagnostics[provider].stage,lyricDiagnostics[provider].error].filter(Boolean).join(' · '):'No matching lyrics found')
 }));
 return{box:renderAdditionalLyrics(results,checks),lyrics:results.map(x=>x.lyrics).filter(Boolean),results,checks};
}
