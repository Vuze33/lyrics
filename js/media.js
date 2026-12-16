'use strict';
const INVIDIOUS_FALLBACKS=['https://yt.chocolatemoo53.com'];
let invidiousBasesPromise=null;
async function invidiousSearchBases(){
 if(!invidiousBasesPromise){
  invidiousBasesPromise=(async()=>{
   try{
    const rows=await fetchJSON('https://api.invidious.io/instances.json?sort_by=type%2Cusers',{},5000);
    const dynamic=(Array.isArray(rows)?rows:[])
     .filter(row=>row?.[1]?.type==='https'&&row[1]?.api===true&&row[1]?.cors===true&&row[1]?.monitor?.down!==true)
     .map(row=>String(row[1]?.uri||'https://'+row[0]).replace(/\/+$/,''))
     .filter(url=>/^https:\/\//i.test(url));
    return [...new Set([...dynamic,...INVIDIOUS_FALLBACKS])].slice(0,6);
   }catch(_){return INVIDIOUS_FALLBACKS.slice()}
  })();
 }
 return invidiousBasesPromise;
}
const PIPED=[
 'https://pipedapi.kavin.rocks',
 'https://pipedapi.leptons.xyz',
 'https://pipedapi.nosebs.ru',
 'https://pipedapi-libre.kavin.rocks',
 'https://pipedapi.adminforge.de',
 'https://piped-api.privacy.com.de'
];
const PIPED_COOLDOWNS=new Map();
const PIPED_COOLDOWN_MS=90000;
function markPipedInstanceFailure(base,error){
 const status=Number(error?.status)||0;
 const unavailable=status===403||status===404||status===410||status===429||status>=500||
  error?.name==='TimeoutError'||error instanceof TypeError;
 if(unavailable)PIPED_COOLDOWNS.set(base,Date.now()+PIPED_COOLDOWN_MS);
}
async function firstWorkingSearch(bases,buildUrl,parseVideos,provider,query,limit,options={}){
 const failures=[];
 const timeout=Math.max(500,Number(options.timeout)||6500);
 const totalTimeout=Math.max(timeout,Number(options.totalTimeout)||timeout*2);
 const cooldowns=options.cooldowns||null;
 const availableBases=bases.filter(base=>!cooldowns||(cooldowns.get(base)||0)<=Date.now());
 const deadline=Date.now()+totalTimeout;
 for(let offset=0;offset<availableBases.length;offset+=3){
  if(deadline-Date.now()<=0)break;
  const batch=availableBases.slice(offset,offset+3);
  try{
   return await Promise.any(batch.map(async base=>{
    try{
     const requestTimeout=Math.min(timeout,Math.max(100,deadline-Date.now()));
     const data=await fetchJSON(buildUrl(base,query),{},requestTimeout);
     const videos=parseVideos(data).slice(0,limit);
     if(!videos.length)throw new Error('No videos returned');
     if(cooldowns)cooldowns.delete(base);
     return{base,videos,provider};
    }catch(error){
     if(cooldowns)markPipedInstanceFailure(base,error);
     throw error;
    }
   }));
  }catch(error){
   if(error?.errors)failures.push(...error.errors);
   else failures.push(error);
  }
 }
 const messages=failures.map(error=>String(error?.message||error)).filter(Boolean).slice(0,3);
 throw new Error(messages.length?'No public video search instance responded: '+messages.join(' · '):'No public video search instance responded.');
}
async function invidiousSearch(query,limit=10){
 const bases=await invidiousSearchBases();
 return firstWorkingSearch(bases,(base,q)=>base+'/api/v1/search?'+new URLSearchParams({q,type:'video'}),data=>(Array.isArray(data)?data:[]).filter(x=>x.type==='video'||x.videoId),'invidious',query,limit);
}
async function pipedSearch(query,limit=10){
 return firstWorkingSearch(
  PIPED,
  (base,q)=>base+'/search?'+new URLSearchParams({q,filter:'videos'}),
  data=>{
   const arr=data.items||data.results||[];
   return arr.filter(x=>x.type==='stream'||x.type==='video'||x.videoId||x.url)
    .map(x=>({...x,videoId:x.videoId||((x.url||'').match(/[?&]v=([^&]+)/)||[])[1]}))
    .filter(x=>x.videoId);
  },
  'piped',query,limit,
  {timeout:2500,totalTimeout:3000,cooldowns:PIPED_COOLDOWNS}
 );
}
function decodeYoutubeSearchText(value){
 return String(value||'').replace(/<!\[CDATA\[/gi,'').replace(/\]\]>/g,'')
  .replace(/&amp;/gi,'&').replace(/&#38;/gi,'&').replace(/&quot;/gi,'"')
  .replace(/&#39;|&#x27;/gi,"'").replace(/&lt;/gi,'<').replace(/&gt;/gi,'>')
  .replace(/<[^>]+>/g,' ').replace(/\s+/g,' ').trim();
}
function youtubeVideoIdFromUrl(value){
 let text=decodeYoutubeSearchText(value);
 for(let i=0;i<2;i++){try{text=decodeURIComponent(text)}catch(_){break}}
 const patterns=[
  /youtube\.com\/watch\?[^\s"'<>]*?\bv=([A-Za-z0-9_-]{11})/i,
  /youtu\.be\/([A-Za-z0-9_-]{11})/i,
  /youtube(?:-nocookie)?\.com\/(?:shorts|embed|live)\/([A-Za-z0-9_-]{11})/i
 ];
 for(const pattern of patterns){const match=text.match(pattern);if(match)return match[1]}
 const encoded=text.match(/[?&]u=a1([A-Za-z0-9_=-]+)/i);
 if(encoded&&typeof atob==='function'){try{return youtubeVideoIdFromUrl(atob(encoded[1].replace(/-/g,'+').replace(/_/g,'/')))}catch(_){}}
 return'';
}
function youtubeSearchRows(raw,limit=10){
 const source=String(raw||'').replace(/&amp;/gi,'&'),rows=[],seen=new Set();
 const add=(url,title,description)=>{
  const id=youtubeVideoIdFromUrl(url);if(!id||seen.has(id))return;
  seen.add(id);
  const cleanTitle=decodeYoutubeSearchText(title).replace(/\s*[-|–—]\s*YouTube\s*$/i,'').trim();
  rows.push({id,videoId:id,title:cleanTitle||id,author:'',description:decodeYoutubeSearchText(description),views:0,viewCount:0,verified:false,thumb:'https://i.ytimg.com/vi/'+id+'/hqdefault.jpg',thumbnail:'https://i.ytimg.com/vi/'+id+'/hqdefault.jpg',base:'',provider:'web-search'});
 };
 for(const item of source.matchAll(/<item\b[^>]*>([\s\S]*?)<\/item>/gi)){
  const body=item[1],title=(body.match(/<title[^>]*>([\s\S]*?)<\/title>/i)||[])[1]||'';
  const link=(body.match(/<link[^>]*>([\s\S]*?)<\/link>/i)||[])[1]||'';
  const description=(body.match(/<description[^>]*>([\s\S]*?)<\/description>/i)||[])[1]||'';
  add(link,title,description);
 }
 for(const anchor of source.matchAll(/<a\b[^>]*href\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi))add(anchor[1],anchor[2],'');
 for(const url of source.matchAll(/https?:\/\/(?:www\.)?(?:youtube\.com\/watch\?[^\s"'<>]+|youtu\.be\/[A-Za-z0-9_-]{11}|youtube\.com\/(?:shorts|embed|live)\/[A-Za-z0-9_-]{11})/gi))add(url[0],'','');
 return rows.slice(0,Math.max(1,Number(limit)||10));
}
async function fetchYoutubeSearchPage(target){
 const attempts=[
  {name:'ThingProxy',url:'https://thingproxy.freeboard.io/fetch/'+target},
  {name:'CodeTabs',url:'https://api.codetabs.com/v1/proxy?quest='+encodeURIComponent(target)},
  {name:'AllOrigins',url:'https://api.allorigins.win/raw?url='+encodeURIComponent(target)},
  {name:'cors.dev',url:'https://proxy.cors.dev/'+target}
 ],errors=[];
 try{
  return await Promise.any(attempts.map(async attempt=>{
   try{
    const body=await fetchText(attempt.url,{headers:{Accept:'application/rss+xml,application/xml,text/html;q=0.9,*/*;q=0.8'}},8500);
    if(!body||body.trim().length<80)throw new Error('empty search response');
    return body;
   }catch(error){
    errors.push(attempt.name+': '+(error?.status?'HTTP '+error.status:(error?.name==='TimeoutError'?'timeout':String(error?.message||error))));
    throw error;
   }
  }));
 }catch(_){throw new Error('YouTube web-search fallback unavailable: '+errors.slice(0,3).join(' | '))}
}
async function youtubeWebSearch(query,limit=8){
 const q='site:youtube.com/watch '+String(query||'').replace(/["']/g,' ').replace(/\s+/g,' ').trim();
 const target='https://www.bing.com/search?format=rss&q='+encodeURIComponent(q);
 return youtubeSearchRows(await fetchYoutubeSearchPage(target),limit);
}

function maxVideoHeight(d,provider){
 const arr=provider==='piped'?(d.videoStreams||[]):[...(d.formatStreams||[]),...(d.adaptiveFormats||[])];let max=0;
 arr.forEach(x=>{
  let h=Number(x.height)||0;
  if(!h){
   const fields=[x.qualityLabel,x.quality,x.resolution,x.size,x.label].filter(Boolean).join(' ');
   const q=fields.match(/(?:^|\b)(\d{3,4})p(?:\d{2,3})?(?:\b|$)/i);
   const r=fields.match(/(?:^|\b)\d{3,4}\s*x\s*(\d{3,4})(?:\b|$)/i);
   h=Number(q?.[1]||r?.[1]||0);
  }
  if(h>max)max=h;
 });
 return max;
}
function descriptionToText(...values){
 let value=values.find(v=>typeof v==='string'&&v.trim())||'';
 if(!value)return'';
 let source=String(value).replace(/\\r\\n/g,'\n').replace(/\\n/g,'\n').replace(/\\r/g,'\n');
 const parsed=new DOMParser().parseFromString(source,'text/html');
 parsed.querySelectorAll('script,style,noscript,iframe,object,embed').forEach(node=>node.remove());
 // Preserve the line structure used by descriptions that contain lyrics.
 parsed.querySelectorAll('br').forEach(node=>node.replaceWith(parsed.createTextNode('\n')));
 const blocks=parsed.querySelectorAll('p,div,li,section,article,header,h1,h2,h3,h4,h5,h6,blockquote,tr');
 blocks.forEach(node=>{
  const parent=node.parentNode;
  if(!parent)return;
  parent.insertBefore(parsed.createTextNode('\n'),node);
  parent.insertBefore(parsed.createTextNode('\n'),node.nextSibling);
 });
 const text=parsed.body?.textContent||parsed.documentElement?.textContent||'';
 return text
  .replace(/\r\n?/g,'\n')
  .replace(/[\u200e\u200f\u200b\ufeff]/g,'')
  .replace(/[ \t]+\n/g,'\n')
  .replace(/\n{3,}/g,'\n\n')
  .trim();
}
function youtubeDescriptionOnly(raw){
 const source=descriptionToText(raw);if(!source)return'';
 const lines=source.split(/\r?\n/).map(x=>x.replace(/\u00a0/g,' ').trim());
 const hasWatchShell=/(?:^|\n)\s*#{1,4}\s*(?:comments|[\d,.]+\s+comments|video details|transcript|music(?:\s+\d+\s+song)?|in this video|related videos|chapters|event tickets)\b|skip navigation|sign in to confirm you(?:'|’)re not a bot|watch full video|follow along using the transcript/i.test(source);
 if(!hasWatchShell)return source;
 const boundary=/^\s*(?:#{1,4}\s*(?:(?:[\d,.]+\s+)?comments|video details|transcript|music(?:\s+\d+\s+song)?|in this video|related videos|chapters|event tickets)\b|transcript|show transcript|follow along using the transcript|#\s*.+\s+-\s+event tickets)\b/i;
 let end=lines.findIndex(line=>boundary.test(line));if(end<0)end=lines.length;
 const dateMeta=/\b[\d,.]+\s+views?\s*[•·]\s*(?:[A-Za-z]{3,9}\s+\d{1,2},\s+\d{4}|\d{4}[/-]\d{1,2}[/-]\d{1,2})/i;
 let meta=-1;for(let i=0;i<end;i++)if(dateMeta.test(lines[i]))meta=i;
 if(meta<0)return'';
 const ui=/^(?:more|show less|show more|copy link|info|shopping|download|subscribed|subscribe|share|cancel|confirm|live|tap to unmute|search|search with your voice|if playback doesn.t begin shortly.*)$/i;
 const out=[];
 for(const line0 of lines.slice(meta+1,end)){
  const line=line0.trim();if(!line||ui.test(line))continue;
  if(/^\d{1,2}:\d{2}(?:\s*\/\s*\d{1,2}:\d{2})?$/.test(line))continue;
  if(/^\d[\d,.]*\s+views?\b/i.test(line))continue;
  out.push(line);
 }
 return out.join('\n').replace(/\n{3,}/g,'\n\n').trim();
}
function cleanYoutubeDescription(raw){
 const source=youtubeDescriptionOnly(raw);if(!source)return'';
 const promo=/\b(?:join (?:our|the)|discord|community|request your|favourite songs|favorite songs|meet other singers|brand new game|bigger, bolder|hit the beta|sign up|drop the tracks|drop the vocals|duet with us|tiktok|want to get featured|share and tag us|curated playlists|hit subscribe|subscribe|follow us|follow me|find us on|get tickets|buy tickets|shop exclusive|exclusive vinyl|whatsapp|mailing list|newsletter|stream now|listen now|download now|link in bio|support (?:the|my) channel|become a member|karaoke|curated playlists|playlists|party starters)\b/i;
 const social=/\b(?:instagram|facebook|twitter|tiktok|discord|whatsapp|telegram|snapchat|spotify|apple music|amazon music|deezer|soundcloud|youtube)\s*:/i;
 const lines=source.replace(/\r\n?/g,'\n').split('\n');const out=[];const seen=new Set();
 for(let rawLine of lines){
  let line=rawLine.replace(/\u00a0/g,' ').trim();if(!line){if(out.length&&out[out.length-1])out.push('');continue}
  if(promo.test(line)||social.test(line))continue;
  if(/^(?:https?:\/\/|www\.)/i.test(line)||/^[\p{Extended_Pictographic}\s▪•·_-]+$/u.test(line))continue;
  if(/^(?:cell|phone|email|booking|management|contact|subscribe|follow|stream|listen|buy|download|tickets|store|shop)\s*:/i.test(line))continue;
  if(/(?:https?:\/\/|www\.|\b[a-z0-9-]+\.(?:com|net|org|ly|to|tv|co|io)(?:\/\S*)?)/i.test(line))continue;
  if(/(?:\+?\d[\d ()-]{7,}\d)/.test(line))continue;
  line=line.replace(/^[▪•·\-–—]+\s*/,'').trim();
  if(!line)continue;
  const key=norm(line);if(key&&seen.has(key))continue;if(key)seen.add(key);
  out.push(line);
 }
 while(out.length&&!out[0])out.shift();while(out.length&&!out[out.length-1])out.pop();
 return out.join('\n').replace(/\n{3,}/g,'\n\n').trim();
}
function normalizeCopyText(value){
 const musical=/[\u2669-\u266f\u{1D100}-\u{1D1FF}\u{1F3A4}-\u{1F3B8}\u{1F3BC}-\u{1F3BF}\uFE0F]/gu;
 return String(value||'').replace(musical,'').replace(/[\u200b\ufeff]/g,'')
  .replace(/\[(?!\d{1,3}:\d{2}(?:\.\d{1,3})?\])[^\]\r\n]*\]/gu,'')
  .split(/\r?\n/)
  .map(line=>line.replace(/[ \t]{2,}/g,' ').trim())
  .filter(line=>line&&!isLyricSectionHeading(line)&&! /^\[\d{1,3}:\d{2}(?:\.\d{1,3})?\]$/u.test(line))
  .join('\n')
  .trim();
}
function normalizeAdditionalLyricsText(value){
 const musical=/[\u2669-\u266f\u{1D100}-\u{1D1FF}\u{1F3A4}-\u{1F3B8}\u{1F3BC}-\u{1F3BF}\uFE0F]/gu;
 return String(value||'')
  .replace(musical,'')
  .replace(/[\u200b\ufeff]/g,'')
  .replace(/\u00a0/g,' ')
  .replace(/\r\n?/g,'\n')
  .split('\n')
  .map(line=>line.replace(/[ \t]{2,}/g,' ').trim())
  .join('\n')
  .replace(/\n{3,}/g,'\n\n')
  .trim();
}
function isLyricSectionHeading(line){
 const value=String(line||'').trim();
 return /^\[[^\]\r\n]+\]$/u.test(value)&&!/^\[\d{1,3}:\d{2}(?:\.\d{1,3})?\]$/u.test(value);
}
function stripLyricSectionHeadings(value){
 return normalizeCopyText(value);
}
function sentenceCaseYoutubeLyrics(value,language='en'){
 const text=stripLyricSectionHeadings(value);if(!text)return'';
 const letters=text.match(/\p{L}/gu)||[];
 const uppercase=text.match(/\p{Lu}/gu)||[];
 if(letters.length<20||uppercase.length/letters.length<0.9)return text;
 return text.split('\n').map(line=>{
  let lower=line.toLowerCase();
  lower=lower.replace(/^(\s*[\p{P}\p{S}]*)(\p{Ll})/u,(_,prefix,ch)=>prefix+ch.toUpperCase());
  lower=lower.replace(/([.!?…]\s+[\p{P}\p{S}]*)(\p{Ll})/gu,(_,prefix,ch)=>prefix+ch.toUpperCase());
  if(language==='en')lower=lower.replace(/\bi\b/g,'I');
  return lower;
 }).join('\n').trim();
}
function otherDescriptionFromCleaned(cleaned,lyrics,track=''){
 const source=descriptionToText(cleaned);if(!source)return'';
 const lyricLines=new Set(String(lyrics||'').split(/\r?\n/).map(x=>norm(x)).filter(Boolean));
 const section=/^\s*\[\s*(?:verse|pre[- ]?chorus|post[- ]?chorus|chorus|bridge|outro|intro|refrain|hook|instrumental|interlude|breakdown|solo|rap|ending|coda)\b[^\]]*\]\s*$/i;
 const lyricLabels=/^(?:lyrics?|song lyrics|paroles?|letras?|letra|lirik(?:\s+lagu)?|şarkı sözleri|가사|歌詞|歌词)\s*[:：-]?$/i;
 const titleKey=norm(track);
 const out=[];
 for(const raw of source.split(/\r?\n/)){
  const line=raw.trim();if(!line){if(out.length&&out[out.length-1])out.push('');continue}
  const key=norm(line);
  if(isLyricSectionHeading(line)||section.test(line)||lyricLabels.test(line)||lyricLines.has(key))continue;
  if(titleKey&&key===titleKey)continue;
  out.push(line);
 }
 while(out.length&&!out[0])out.shift();while(out.length&&!out[out.length-1])out.pop();
 return out.join('\n').replace(/\n{3,}/g,'\n\n').trim();
}

function searchVideoFallback(v,provider,base){
 const id=v.videoId||v.id||((v.url||'').match(/[?&]v=([^&]+)/)||[])[1]||'';
 return{id,title:v.title||'',author:v.author||v.uploader||v.uploaderName||'',verified:!!(v.authorVerified||v.uploaderVerified||v.uploaderVerifiedBadge),description:descriptionToText(v.description,v.descriptionHtml),views:v.viewCount||v.views||0,thumb:(v.videoThumbnails||[]).slice(-1)[0]?.url||v.thumbnail||v.thumbnailUrl||'',maxHeight:0,base,provider};
}
async function ytDetail(base,provider,v){
 const id=v.videoId||v.id;if(!id)throw new Error('Missing YouTube video ID');
 if(provider==='invidious'){
  const d=await fetchJSON(base+'/api/v1/videos/'+encodeURIComponent(id),{},10000);
  return{id,title:d.title||v.title,author:d.author||v.author,verified:!!(d.authorVerified||v.authorVerified),description:descriptionToText(d.description,d.descriptionHtml,v.description,v.descriptionHtml),views:d.viewCount||v.viewCount||0,thumb:(d.videoThumbnails||v.videoThumbnails||[]).slice(-1)[0]?.url||'',maxHeight:maxVideoHeight(d,'invidious'),base,provider};
 }
 const d=await fetchJSON(base+'/streams/'+encodeURIComponent(id),{},10000);
 return{id,title:d.title||v.title,author:d.uploader||v.uploader||v.uploaderName,verified:!!(d.uploaderVerified||d.uploaderVerifiedBadge||v.uploaderVerified),description:descriptionToText(d.description,d.descriptionHtml,v.description,v.descriptionHtml),views:d.views||v.views||0,thumb:d.thumbnailUrl||v.thumbnail||'',maxHeight:maxVideoHeight(d,'piped'),base,provider};
}
const YT_CANDIDATES_CACHE=new Map();
async function ytCandidatesUncached(query,limit=8,detailLimit=4){
 const byId=new Map();
 const addSource=source=>{
  for(const video of source.videos||[]){
   const row={...video,_provider:source.provider,_base:source.base},id=row.videoId||row.id;
   if(!id)continue;
   const old=byId.get(id);if(!old||String(row.title||'').length>String(old.title||'').length)byId.set(id,row);
  }
 };
 const minimumResults=Math.min(4,Math.max(2,Math.ceil((Number(limit)||8)/4)));
 try{addSource(await invidiousSearch(query,limit))}catch(_){}
 // Piped is a fallback only when Invidious returns too few candidates.
 if(byId.size<minimumResults){
  try{addSource(await pipedSearch(query,limit))}catch(_){}
 }
 if(byId.size<minimumResults){
  try{
   const indexed=await youtubeWebSearch(query,limit);
   for(const video of indexed)if(video.id&&!byId.has(video.id))byId.set(video.id,{...video,_provider:'web-search',_base:''});
  }catch(_){}
 }
 const queryTokens=norm(query).split(/\s+/).filter(token=>token.length>1),candidates=[...byId.values()];
 const titleScore=video=>queryTokens.reduce((score,token)=>score+(norm(video.title).includes(token)?1:0),0);
 candidates.sort((a,b)=>titleScore(b)-titleScore(a)||Number(b.viewCount||b.views||0)-Number(a.viewCount||a.views||0));
 const count=Math.max(0,Math.min(4,Number(detailLimit)||0));
 const detailed=await Promise.all(candidates.slice(0,count).map(async video=>{
  if(video._provider==='web-search')return searchVideoFallback(video,'web-search','');
  try{return await ytDetail(video._base,video._provider,video)}catch(_){return searchVideoFallback(video,video._provider,video._base)}
 }));
 const detailedById=new Map(detailed.filter(video=>video?.id).map(video=>[video.id,video]));
 return candidates.map(video=>detailedById.get(video.videoId||video.id)||searchVideoFallback(video,video._provider,video._base)).filter(video=>video?.id);
}
async function ytCandidates(query,limit=8,detailLimit=4){
 const key=norm(query)+'|'+Number(limit||8)+'|'+Number(detailLimit||4);
 const now=Date.now();
 for(const [cacheKey,value] of YT_CANDIDATES_CACHE)if(now-value.createdAt>45000)YT_CANDIDATES_CACHE.delete(cacheKey);
 const existing=YT_CANDIDATES_CACHE.get(key);
 if(existing&&now-existing.createdAt<=45000)return(await existing.promise).map(video=>({...video}));
 const pending=ytCandidatesUncached(query,limit,detailLimit);
 YT_CANDIDATES_CACHE.set(key,{createdAt:now,promise:pending});
 try{return(await pending).map(video=>({...video}))}
 catch(error){if(YT_CANDIDATES_CACHE.get(key)?.promise===pending)YT_CANDIDATES_CACHE.delete(key);throw error}
}
function commentTextOf(c){return descriptionToText(c?.commentText,c?.content,c?.text,c?.contentHtml,c?.comment?.text)||''}
function normalizePublicComment(c){
 const text=commentTextOf(c);if(!text)return null;
 const likes=Number(c?.likeCount??c?.likes??0)||0;
 return{
  id:String(c?.commentId||c?.id||''),
  author:String(c?.author||c?.authorName||'YouTube user'),
  text,likes,
  pinned:!!(c?.pinned===true||c?.isPinned===true),
  official:!!(c?.authorIsChannelOwner||c?.authorIsUploader),
  verified:!!(c?.verified||c?.authorIsVerified)
 };
}
async function fetchPublicComments(video,cfg){
 const base=cfg.base.replace(/\/$/,'');
 const url=cfg.provider==='piped'
  ?base+'/comments/'+encodeURIComponent(video.id)
  :base+'/api/v1/comments/'+encodeURIComponent(video.id)+'?sort_by=top&source=youtube';
 const timeout=cfg.provider==='piped'?2500:5000;
 try{
  const data=await fetchJSON(url,{},timeout);
  return(Array.isArray(data?.comments)?data.comments:[]).map(normalizePublicComment).filter(Boolean);
 }catch(error){
  if(cfg.provider==='piped')markPipedInstanceFailure(base,error);
  throw error;
 }
}
async function ytVideoComments(video){
 const configs=[];
 if(video?.provider&&video?.base)configs.push({provider:video.provider,base:video.base});
 const fallbackBases=await invidiousSearchBases().catch(()=>INVIDIOUS_FALLBACKS);
 const fallbackBase=fallbackBases.find(base=>!configs.some(cfg=>cfg.provider==='invidious'&&cfg.base===base));
 if(fallbackBase)configs.push({provider:'invidious',base:fallbackBase});
 let comments=[];
 for(const cfg of configs.slice(0,2)){
  try{
   comments=await fetchPublicComments(video,cfg);
   if(comments.length)break;
  }catch(_){}
 }
 const merged=new Map();
 comments.forEach(c=>{
  const key=c.id||norm(c.author+' '+c.text).slice(0,240);
  const old=merged.get(key);
  if(!old||c.likes>old.likes||c.pinned&&!old.pinned)merged.set(key,{...old,...c,pinned:!!(old?.pinned||c.pinned),official:!!(old?.official||c.official),verified:!!(old?.verified||c.verified)});
 });
 const all=[...merged.values()];
 const pinned=all.filter(c=>c.pinned).sort((a,b)=>Number(b.official)-Number(a.official)||Number(b.verified)-Number(a.verified)||b.likes-a.likes)[0]||null;
 const mostLiked=[...all].sort((a,b)=>b.likes-a.likes)[0]||null;
 return{pinned,mostLiked,commentsCount:all.length};
}
function extractCommentLyrics(comment,track=''){
 if(!comment?.text)return'';
 return extractPinnedCommentLyrics(comment.text,track);
}
function lyricTextFromLooseText(raw,track=''){
 const source=descriptionToText(raw);if(!source)return'';
 const autoGeneratedFooter=/^\s*Auto-generated by YouTube\.?\s*$/im.test(source);
 const providedByYouTube=/^\s*Provided to YouTube by\b/im.test(source);
 const musicCredit=/^\s*(?:recording\s*engineer|mixing\s*engineer|mastering\s*engineer|producer|produced by|composer(?:\s+lyricist)?|composer\s*lyricist|lyricist|vocal\s+arranger|recording\s*arranger|arranger|publisher|℗)\s*[:：]?/im.test(source);
 if(autoGeneratedFooter&&(providedByYouTube||musicCredit))return'';
 const t=youtubeDescriptionOnly(source);if(!t)return'';
 const lines=t.replace(/https?:\/\/\S+/g,' ').split(/\r?\n/).map(s=>s.replace(/\u00a0/g,' ').trim());
 const title=norm(track);
 const cleanHeadingLine=s=>String(s||'').trim()
  .replace(/^\s*(?:[-*•·]\s+)?/,'')
  .replace(/^\s*#{1,6}\s*/,'')
  .replace(/^\*\*(.*?)\*\*\s*[:：-]?$/,'$1')
  .replace(/^__(.*?)__\s*[:：-]?$/,'$1')
  .replace(/^\*(.*?)\*\s*[:：-]?$/,'$1')
  .replace(/^_(.*?)_\s*[:：-]?$/,'$1')
  .replace(/^\x60(.*?)\x60\s*[:：-]?$/,'$1')
  .trim();
 const cleanTitleLine=s=>norm(cleanHeadingLine(s).replace(/^[\s"'“”‘’「」『』《》\[\](){}]+|[\s"'“”‘’「」『』《》\[\](){}]+$/g,''));
 const isTitleLine=s=>{
  const n=cleanTitleLine(s);
  return !!title&&(n===title||n.startsWith(title+' lyric video')||n.startsWith(title+' official video')||n.startsWith(title+' official lyrics'));
 };
 const isTrackLyricsHeading=s=>{
  if(!title)return false;
  const value=norm(cleanHeadingLine(s)),at=value.indexOf(title);
  if(at<0)return false;
  const before=value.slice(0,at).trim(),suffix=value.slice(at+title.length).trim();
  const suffixMatches=/^(?:(?:official|music|video)\s+)?(?:lyrics?|lyric video|lyrics video)(?:\s+(?:video|visualizer))?(?:\s+(?:by|from)\s+.+)?$/i.test(suffix);
  const prefixMatches=/(?:^|\s)(?:official\s+)?lyrics?(?:\s+(?:for|of))?\s*[-–—:]*$/i.test(before);
  return suffixMatches||prefixMatches;
 };
 const header=/^(?:official\s+)?(?:lyrics?|song lyrics|paroles?|letras?|letra|lirik(?:\s+lagu)?|şarkı sözleri|가사|歌詞|歌词|गीत)(?:\s*[:：-].*)?$/i;
 const isLyricsHeader=s=>header.test(cleanHeadingLine(s));
 const credits=/^(?:söz(?:ler)?(?:\s*(?:&|and)\s*müzik)?|müzik|music|song|track|singer|vocals?|vokal(?:ler)?|geri vokal|backing vocals?|composer|besteci|lyricist|written by|songwriter|album|movie|label|producer|produced by|gitar|bas gitar|guitar|bass(?: guitar)?|davul|drums?|percussion|keyboard|piano|mix(?:ing)?|mastering|arrang(?:ed|ement)?|kapak|cover(?: art)?|artwork|camera|kamera|director|recorded by|publisher|management|booking|contact|klip|yönetmen|fotoğraf|ışık|kurgu|edit|cast|oyuncu|starring)\s*(?:&\s*[^:：]+)?\s*[:：]/i;
 const metadataFooter=/^(?:release(?:\s+date)?|released|tags?|keywords?|hashtags?|video tags?)\s*(?:[:：]|$)/i;
 const isMetadataFooter=s=>metadataFooter.test(cleanHeadingLine(s).replace(/^(?:\*\*|__|\*|_)(.*?)(?:\*\*|__|\*|_)\s*/,'$1').trim());
 const footer=/^(?:#|[©℗]|copyright|all rights reserved|provided to youtube|subscribe|follow|stream|listen|buy|download|available on|connect with|abone|takip|booking|contact|instagram|facebook|twitter|tiktok|spotify|youtube channel|join our|join the|discord|want to get featured|share and tag|hit subscribe|find us on|link in bio|get tickets|whatsapp|mailing list|newsletter|cell\s*:|email\s*:|store\s*:|lyric video for\b|music video by\b|official (?:music )?video by\b)/i;
 const promo=/\b(?:download\s*\/\s*stream|stream\s*\/\s*download|turn on notifications|stay updated with new uploads|follow our\s+(?:spotify|apple music|amazon music|deezer|soundcloud)\s+playlists?|join (?:our|the)|discord|community|request your|favourite songs|favorite songs|meet other singers|brand new game|bigger, bolder|hit the beta|sign up|drop the tracks|drop the vocals|duet with us|tiktok|want to get featured|share and tag us|curated playlists|hit subscribe|subscribe|follow us|find us on|get tickets|buy tickets|shop exclusive|exclusive vinyl|whatsapp|mailing list|newsletter|link in bio)\b/i;
 const nonEmpty=arr=>arr.filter(x=>x&&x.trim()).length;
 const titleAt=lines.findIndex((line,index)=>index<6&&isTitleLine(line));
 const headerAt=lines.findIndex(line=>line&&(isLyricsHeader(line)||isTrackLyricsHeading(line)));
 let start=headerAt>=0?headerAt+1:titleAt>=0?titleAt+1:-1;
 if(start<0){
  let lastCredit=-1;
  lines.forEach((line,index)=>{if(line&&credits.test(cleanHeadingLine(line)))lastCredit=index});
  if(lastCredit>=0)start=lastCredit+1;
 }
 if(start<0)return'';
 const out=[];
 for(let i=start;i<lines.length;i++){
  const line=lines[i];
  if(!line)continue;
  if(isMetadataFooter(line)||footer.test(cleanHeadingLine(line))||promo.test(line))break;
  if(isLyricsHeader(line)||credits.test(cleanHeadingLine(line)))continue;
  if(/^https?:\/\//i.test(line)||/www\./i.test(line))continue;
  if(isTitleLine(line)&&nonEmpty(out)===0)continue;
  out.push(line);
 }
 while(out.length&&!out[0])out.shift();
 while(out.length&&!out[out.length-1])out.pop();
 const compact=out.filter(Boolean).join('\n').trim();
 return nonEmpty(out)>=4&&compact.length>=60?compact:'';
}
function youtubeCollaborationArtists(title,track,artist){
 const raw=String(title||''),needle=String(track||'').trim();
 if(!raw||!needle)return[];
 const at=raw.toLocaleLowerCase().indexOf(needle.toLocaleLowerCase());
 if(at<0)return[];
 const before=raw.slice(0,at).replace(/[\s|–—:-]+$/,'').trim();
 const after=raw.slice(at+needle.length).replace(/^[\s|–—:-]+/,'').trim();
 let credits=before||after;
 credits=credits
  .replace(/\[[^\]]*(?:official|lyrics?|lyric|video|audio|visualizer|4k)[^\]]*\]/gi,' ')
  .replace(/\([^)]*(?:official|lyrics?|lyric|video|audio|visualizer|4k)[^)]*\)/gi,' ')
  .replace(/\b(?:official|lyrics?|lyric|video|audio|visualizer|hd|4k|music video)\b/gi,' ')
  .replace(/\s+/g,' ').trim();
 const ignored=/^(?:the|a|an|official|audio|video|lyrics?|lyric|visualizer|hd|4k|grammy awards?)$/i;
 const primary=artistSearchNames(artist).map(norm).filter(Boolean);
 const parts=credits.split(/\s*(?:,|&|\+|\/|\bft\.?\s*|\bfeat\.?\s*|\bfeaturing\b|\bwith\b|\bx\b|\band\b|\bvs\.?\s*|×)\s*/i);
 const found=new Map();
 parts.forEach(part=>{
  const name=part.replace(/^[-–—|:]+|[-–—|:]+$/g,'').trim(),key=norm(name);
  if(!key||key.length<2||ignored.test(key)||primary.includes(key))return;
  if(primary.some(target=>target===key||target.includes(key)||key.includes(target)))return;
  if(!found.has(key))found.set(key,name);
 });
 return[...found.values()].slice(0,4);
}
function youtubeSourceRank(v,artist,track,language='en',relatedTitles=[],collaboratorNames=[]){
 const channel=norm(v.author),targets=artistSearchNames(artist).map(norm).filter(Boolean);
 const collaboratorTargets=(Array.isArray(collaboratorNames)?collaboratorNames:[]).map(norm).filter(Boolean).filter(name=>!targets.includes(name));
 const allTargets=[...new Set([...targets,...collaboratorTargets])],title=norm(v.title),description=norm(v.description);
 const compactName=value=>norm(value).replace(/\s+/g,'');
 const compactChannel=compactName(v.author),compactTargets=allTargets.map(compactName).filter(Boolean);
 const textHasName=(text,target)=>!!target&&(' '+text+' ').includes(' '+target+' ');
 const artistChannel=compactTargets.some(target=>compactChannel===target||['official','vevo','music'].some(suffix=>compactChannel===target+suffix));
 const artistTopic=compactTargets.some(target=>compactChannel===target+'topic');
 const mentionsArtist=targets.some(target=>textHasName(channel,target));
 const mentionsCollaborator=collaboratorTargets.some(target=>textHasName(channel,target));
 const artistInTitle=targets.some(target=>textHasName(title,target));
 const collaboratorInTitle=collaboratorTargets.some(target=>textHasName(title,target));
 const descriptionMentionsArtist=targets.some(target=>textHasName(description,target));
 const descriptionMentionsCollaborator=collaboratorTargets.some(target=>textHasName(description,target));
 const authorArtistMatch=mentionsArtist||mentionsCollaborator||artistChannel||artistTopic;
 const lyricsVideo=/\blyrics?\b/i.test(String(v.title||'')),karaokeVideo=/\bkaraoke\b/i.test(String(v.title||''));
 const descriptionLyricsVideo=/\b(?:video\s+lyrics?|lyrics?\s+video|lyric\s+video)\b/i.test(String(v.description||''));
 const lyricsVideoSignal=lyricsVideo||descriptionLyricsVideo;
 const titleHasTrack=String(track||'').split(/[()]/).filter(Boolean).some(value=>{
  const key=norm(value),tokens=key.split(' ').filter(token=>token.length>1);
  return !!key&&(title.includes(key)||(tokens.length>1&&tokens.every(token=>title.includes(token))));
 });
 const relatedMatch=(Array.isArray(relatedTitles)?relatedTitles:[]).some(value=>{
  const key=norm(value),tokens=key.split(' ').filter(token=>token.length>1);
  return !!key&&(title.includes(key)||(tokens.length>1&&tokens.every(token=>title.includes(token))));
 });
 const officialDescription=/\b(?:official\s+(?:lyric|lyrics|music\s+)?video|provid(?:e|es|ed|ing)\s+(?:the\s+)?official\s+(?:lyric|lyrics)\s+video)\b/i.test(String(v.description||''));
 const officialPartnerLyric=lyricsVideoSignal&&descriptionMentionsArtist&&descriptionMentionsCollaborator&&officialDescription;
 const officialLyric=lyricsVideoSignal&&(
  artistChannel||artistTopic||officialPartnerLyric||
  (authorArtistMatch&&artistInTitle)||
  (descriptionLyricsVideo&&titleHasTrack&&v.verified&&authorArtistMatch)
 );
 const officialKaraoke=karaokeVideo&&!!v.verified&&(artistInTitle||collaboratorInTitle||authorArtistMatch);
 const artistKaraoke=karaokeVideo&&(artistInTitle||collaboratorInTitle||authorArtistMatch);
 const officialAudio=/\bofficial (?:audio|music video|video)\b/.test(title);
 let score=0,label='Other matching video';
 if(language==='ko'&&lyricsVideoSignal){score=230;label='Lyrics video'}
 else if(officialPartnerLyric){score=220;label='Official lyric video'}
 else if(officialLyric){score=205;label='Official lyric video'}
 else if(officialKaraoke){score=125;label='Official karaoke video'}
 else if(artistKaraoke){score=82;label='Artist karaoke video'}
 else if(artistChannel){score=130;label='Artist channel'}
 else if(officialAudio&&(v.verified||artistChannel||authorArtistMatch)){score=108;label='Official video'}
 else if(artistTopic){score=105;label='Artist Topic channel'}
 else if(v.verified){score=85;label='Verified channel'}
 else if(authorArtistMatch||artistInTitle||collaboratorInTitle||descriptionMentionsArtist||descriptionMentionsCollaborator){score=65;label='Artist-related video'}
 const junk=/\b(?:instrumental|cover|reaction|reacts|review|tutorial|meaning explained|nightcore|slowed(?:\s*\+\s*reverb)?|reverb|sped up|speed up|8d audio|fan made|fanmade|dance challenge|shorts)\b/i;
 const artistMatch=artistInTitle||artistChannel||artistTopic||mentionsArtist||mentionsCollaborator||collaboratorInTitle||descriptionMentionsArtist||descriptionMentionsCollaborator;
 const relatedAlbum=relatedMatch&&!titleHasTrack;
 return{score,label,officialLyric,officialPartnerLyric,officialKaraoke,artistKaraoke,artistChannel,artistTopic,mentionsArtist,mentionsCollaborator,artistInTitle,collaboratorInTitle,descriptionMentionsArtist,descriptionMentionsCollaborator,lyricsVideo:lyricsVideoSignal,descriptionLyricsVideo,karaokeVideo,relatedAlbum,titleHasTrack,relatedMatch,usable:!junk.test(v.title||'')&&(titleHasTrack||relatedMatch||artistKaraoke)&&artistMatch};
}
async function renderYoutubeLyrics(track,artist,language='en',heading='YouTube',options={}){
 const koreanSearch=language==='ko';
 const box=E('div');box.appendChild(H2(heading));
 const relatedTitles=[...new Set((options.relatedTitles||[]).map(value=>String(value||'').trim()).filter(value=>value&&norm(value)!==norm(track)))].slice(0,4);
 const relatedOnly=!!options.relatedOnly;
 const exactQuery=relatedOnly&&relatedTitles.length?relatedTitles[0]+' '+artist:(koreanSearch?track+' '+artist+' lyrics':track+' '+artist);
 const searchLink='https://www.youtube.com/results?search_query='+encodeURIComponent(exactQuery);
 try{
  status(relatedOnly?'Searching YouTube for related release titles…':'Searching YouTube by track name and artist…');
  let videos=[];
  const searchArtists=artistSearchNames(artist).slice(0,2);
  const searchQueries=[];
  if(!relatedOnly&&koreanSearch){
   searchArtists.slice(0,2).forEach(searchArtist=>searchQueries.push({query:track+' '+searchArtist+' lyrics',targeted:true}));
  }
  if(!relatedOnly)searchArtists.forEach(searchArtist=>searchQueries.push({query:track+' '+searchArtist,targeted:false}));
  relatedTitles.forEach(title=>searchArtists.slice(0,2).forEach(searchArtist=>searchQueries.push({query:title+' '+searchArtist,targeted:true,relatedTitle:title})));
  const excludedArtistKeys=(options.excludeArtists||[]).map(norm).filter(Boolean);
  const compactName=value=>norm(value).replace(/\s+/g,'');
  const excludedCoverArtist=video=>{
   const source=' '+norm(String(video.title||'')+' '+String(video.author||''))+' ';
   return excludedArtistKeys.some(key=>source.includes(' '+key+' '));
  };
  for(const search of searchQueries){
   const candidates=await ytCandidates(search.query,search.targeted?18:12);
   const ranked=candidates.map(v=>({...v,_source:youtubeSourceRank(v,artist,track,language,relatedTitles)}))
    .filter(v=>v._source.usable&&(!excludedArtistKeys.length||!excludedCoverArtist(v)))
    .map(v=>({
     ...v,
     _originalArtistMatch:v._source.artistInTitle?3:
      (v._source.artistChannel||v._source.artistTopic)?2:
      v._source.mentionsArtist?1:0
    }));
   const seen=new Set(videos.map(v=>v.id));
   ranked.forEach(v=>{if(!seen.has(v.id)){seen.add(v.id);videos.push(v)}});
   if(videos.length>=8)break;
  }
  if(!videos.length){
   try{
    const indexed=await youtubeWebSearch(exactQuery,12);
    const ranked=indexed.map(v=>({...v,_source:youtubeSourceRank(v,artist,track,language,relatedTitles)}))
     .filter(v=>v._source.usable&&(!excludedArtistKeys.length||!excludedCoverArtist(v)))
     .map(v=>({...v,_originalArtistMatch:v._source.artistInTitle?3:(v._source.artistChannel||v._source.artistTopic)?2:v._source.mentionsArtist?1:0}));
    const seen=new Set(videos.map(v=>v.id));
    ranked.forEach(v=>{if(!seen.has(v.id)){seen.add(v.id);videos.push(v)}});
   }catch(_){}
  }
  const collaboratorNames=[...new Map(videos
   .filter(video=>video._source?.titleHasTrack&&(video._source.artistInTitle||video._source.mentionsArtist))
   .flatMap(video=>youtubeCollaborationArtists(video.title,track,artist))
   .map(name=>[norm(name),name])).values()].slice(0,1);
  if(!relatedOnly){
   for(const collaborator of collaboratorNames.slice(0,1)){
    try{
     const candidates=await ytCandidates(track+' '+collaborator,16,4);
     const ranked=candidates.map(video=>({...video,_source:youtubeSourceRank(video,artist,track,language,relatedTitles,collaboratorNames)}))
      .filter(video=>video._source.usable&&(!excludedArtistKeys.length||!excludedCoverArtist(video)));
     const seen=new Set(videos.map(video=>video.id));
     ranked.forEach(video=>{
      if(!seen.has(video.id)){
       seen.add(video.id);
       video._originalArtistMatch=video._source.artistInTitle?3:
        (video._source.artistChannel||video._source.artistTopic)?2:
        video._source.mentionsArtist?1:0;
       videos.push(video);
      }
     });
    }catch(_){}
   }
  }
  videos.forEach(video=>{video._source=youtubeSourceRank(video,artist,track,language,relatedTitles,collaboratorNames)});
  videos=videos.filter(video=>video._source.usable);
  if(!relatedOnly){
   const isOriginalArtistUpload=video=>{
    const source=video._source||{},channel=norm(video.author);
    if(source.artistChannel||source.artistTopic)return true;
    return searchArtists.some(name=>{
     const target=norm(name);
     if(!target)return false;
     const prefix=channel===target||channel.startsWith(target+' ')||channel.startsWith('official '+target);
     if(!prefix)return false;
     const suffix=channel.startsWith(target)?channel.slice(target.length).trim():channel.slice(('official '+target).length).trim();
     return !/^(?:fan(?:\s+page)?|fans|lyrics|updates?|news|archive|network)\b/.test(suffix);
    });
   };
   const originalArtistUploads=new Set(videos.filter(isOriginalArtistUpload).map(video=>video.id)).size;
   if(originalArtistUploads<=3&&videos.length<6){
    const existingIds=new Set(videos.map(video=>video.id));
    const acousticPattern=/\b(?:acoustic|unplugged|stripped)\b/i;
    for(const searchArtist of searchArtists.slice(0,1)){
     const acousticQuery=track+' '+searchArtist+' acoustic';
     try{
      const candidates=await ytCandidates(acousticQuery,14,3);
      const ranked=candidates.map(video=>({...video,_source:youtubeSourceRank(video,artist,track,language,relatedTitles,collaboratorNames)}))
       .filter(video=>
        video._source.usable&&
        acousticPattern.test(String(video.title||'')+' '+String(video.description||''))&&
        (!excludedArtistKeys.length||!excludedCoverArtist(video))
       );
      ranked.forEach(video=>{
       if(!video.id||existingIds.has(video.id))return;
       existingIds.add(video.id);
       video._isAcoustic=true;
       video._originalArtistMatch=video._source.artistInTitle?3:
        (video._source.artistChannel||video._source.artistTopic)?2:
        video._source.mentionsArtist?1:0;
       videos.push(video);
      });
     }catch(_){}
    }
   }
  }
  videos.forEach(v=>{v._lyrics=lyricTextFromLooseText(v.description,track);v._lyricsSource=v._lyrics?'Video description':'';});
  videos=videos.filter(v=>v._source.usable);
  const primaryKoreanLyricsId=koreanSearch
   ?[...videos].filter(v=>v._source.lyricsVideo).sort((a,b)=>Number(b.views||0)-Number(a.views||0))[0]?.id||''
   :'';
  const videoPriority=video=>koreanSearch&&video._source.lyricsVideo&&video.id!==primaryKoreanLyricsId
   ?Math.min(video._source.score,80)
   :video._source.score;
  const sortVideos=(a,b)=>
   (options.prioritizeArtist?b._originalArtistMatch-a._originalArtistMatch:0)||
   Number(!!a._isAcoustic)-Number(!!b._isAcoustic)||
   Number(b.id===primaryKoreanLyricsId)-Number(a.id===primaryKoreanLyricsId)||
   videoPriority(b)-videoPriority(a)||
   Number(!!b._lyrics)-Number(!!a._lyrics)||
   Number(b.views||0)-Number(a.views||0);
  videos.sort(sortVideos);
  if(!videos.length)throw new Error('No relevant videos returned by the public instances.');
  videos=videos.slice(0,videos.some(video=>video._isAcoustic)?7:5);
  await Promise.all(videos.map(async v=>{
   try{
    if(v.base&&v.provider){
     try{
      const fullDetail=await ytDetail(v.base,v.provider,{videoId:v.id,id:v.id,title:v.title,author:v.author,description:v.description});
      if(fullDetail?.description)v.description=descriptionToText(fullDetail.description);
     }catch(_){}
    }
    const refreshedDescriptionLyrics=lyricTextFromLooseText(v.description,track);
    if(refreshedDescriptionLyrics){v._lyrics=refreshedDescriptionLyrics;v._lyricsSource='Video description'}
    v._comments=await ytVideoComments(v);
    if(!v._lyrics){
     const pinnedLyrics=extractCommentLyrics(v._comments?.pinned,track);
     if(pinnedLyrics){v._lyrics=pinnedLyrics;v._lyricsSource='Pinned comment';v._commentAuthor=v._comments.pinned.author}
     else{
      const top=v._comments?.mostLiked;
      const topDiffers=top&&(!v._comments?.pinned||top.id!==v._comments.pinned.id);
      const topLyrics=topDiffers?extractCommentLyrics(top,track):'';
      if(topLyrics){v._lyrics=topLyrics;v._lyricsSource='Most liked comment';v._commentAuthor=top.author}
     }
    }
   }catch(e){v._comments={pinned:null,mostLiked:null,commentsCount:0}}
  }));
  videos.sort(sortVideos);
  let found=false;
  videos.forEach(v=>{
   const shownLyrics=v._lyrics?normalizeCopyText(sentenceCaseYoutubeLyrics(v._lyrics,language)):'';
   const c=E('div','video-card');const img=E('img');img.src=ok(v.thumb)||`https://i.ytimg.com/vi/${v.id}/hqdefault.jpg`;img.loading='lazy';img.alt=v.title;c.appendChild(img);
   const body=E('div','video-main');body.appendChild(E('h3','',v.title||'Untitled YouTube video'));
   body.appendChild(E('div','muted',[v.author||'Unknown channel',v.views?Number(v.views).toLocaleString()+' views':''].filter(Boolean).join(' · ')));
   const badges=E('div');badges.appendChild(pill(v._isAcoustic?'Acoustic version':v._source.label,v._source.score>=85?'good':''));if(v._source.relatedAlbum)badges.appendChild(pill('Related album video'));
   if(v._lyrics){const lyricLabel=v._lyricsSource==='Pinned comment'?'Lyrics found in pinned comment':v._lyricsSource==='Most liked comment'?'Lyrics found in most-liked comment':'Lyrics found in description';badges.appendChild(pill(lyricLabel,'good'));found=true}
   body.appendChild(badges);
   const acts=E('div','acts');acts.appendChild(A('https://www.youtube.com/watch?v='+v.id,'Open YouTube video'));
   if(v._lyrics){const cp=E('button','','Copy lyrics');cp.onclick=()=>copyText(shownLyrics,cp);acts.appendChild(cp)}
   body.appendChild(acts);
   if(v._lyrics&&v._lyricsSource==='Video description'){
    const details=E('details','details');details.open=false;
    details.appendChild(E('summary','','Lyrics'));
    const pre=E('pre','description-lyrics');pre.textContent=shownLyrics;
    details.appendChild(pre);body.appendChild(details);
   }
   const fullDescription=descriptionToText(v.description);
   if(fullDescription){const details=E('details','details');details.open=false;details.appendChild(E('summary','', 'Full video description'));const pre=E('pre','description-clean');pre.textContent=fullDescription;details.appendChild(pre);body.appendChild(details)}
   const comments=v._comments||{};const pinned=comments.pinned,mostLiked=comments.mostLiked;
   const sameComment=!!(pinned&&mostLiked&&((pinned.id&&pinned.id===mostLiked.id)||norm(pinned.author+' '+pinned.text)===norm(mostLiked.author+' '+mostLiked.text)));
   if(pinned){
    const label=`Pinned comment · ${pinned.author}${pinned.likes?` · ${pinned.likes.toLocaleString()} likes`:''}${sameComment?' · Also most liked':''}`;
    const details=E('details','details');details.appendChild(E('summary','',label));const pre=E('pre','description-clean');pre.textContent=pinned.text;details.appendChild(pre);body.appendChild(details);
   }
   if(mostLiked&&!sameComment){
    const label=`Most liked comment · ${mostLiked.author}${mostLiked.likes?` · ${mostLiked.likes.toLocaleString()} likes`:''}`;
    const details=E('details','details');details.appendChild(E('summary','',label));const pre=E('pre','description-clean');pre.textContent=mostLiked.text;details.appendChild(pre);body.appendChild(details);
   }
   c.appendChild(body);box.appendChild(c);
  });
  if(!found&&videos.length){const row=E('div','muted');row.appendChild(A(searchLink,'Open the exact YouTube search'));box.appendChild(row)}
  return{box,found,lyricsTexts:videos.map(v=>v._lyrics).filter(Boolean),videoTitles:videos.map(v=>String(v.title||'')).filter(Boolean)};
 }catch(e){const n=E('div','note','No relevant YouTube videos could be read from the available public instances. ');n.appendChild(A(searchLink,'Open the exact YouTube search'));box.appendChild(n);return{box,found:false,lyricsTexts:[],videoTitles:[]}}
}

const SHS_API='https://api.secondhandsongs.com';
const SHS_WEB='https://secondhandsongs.com';
const shsEntityCache=new Map();
function shsSearchUrl(track,artist){return SHS_WEB+'/search/performance?'+new URLSearchParams({title:track,performer:artist,pageSize:'8'})}
function shsWorkSearchUrl(track,artist){return SHS_WEB+'/search/work?'+new URLSearchParams({title:track,credits:artist,pageSize:'6'})}
function shsApiPath(uri){try{const u=new URL(uri,SHS_WEB);if(!/(^|\.)secondhandsongs\.com$/i.test(u.hostname))throw new Error('Unexpected SecondHandSongs resource URL.');return u.pathname}catch(e){if(String(uri||'').startsWith('/'))return String(uri);throw e}}
async function shsFetchPath(path,params={}){const clean=String(path||'').replace(/^https?:\/\/[^/]+/i,'').replace(/^\//,'');let lastErr;for(const base of [SHS_API,SHS_WEB]){const u=new URL(clean,base+'/');Object.entries(params).forEach(([k,v])=>u.searchParams.set(k,String(v)));u.searchParams.set('format','json');try{return await fetchJSON(u.toString(),{credentials:'omit',headers:{Accept:'application/json'}},14000)}catch(e){lastErr=e;if(Number(e?.status)===429)throw e}}
 
 for(const base of [SHS_API,SHS_WEB]){const u=new URL(clean,base+'/');Object.entries(params).forEach(([k,v])=>u.searchParams.set(k,String(v)));u.searchParams.set('format','json');try{return await fetchJSON('https://proxy.cors.dev/'+u.toString(),{credentials:'omit',headers:{Accept:'application/json'}},16000)}catch(e){lastErr=e}}
 throw lastErr||new Error('SecondHandSongs API request failed.')}
async function shsFetchEntity(uri){if(!uri)return null;const path=shsApiPath(uri);if(shsEntityCache.has(path))return shsEntityCache.get(path);const request=shsFetchPath(path);shsEntityCache.set(path,request);try{return await request}catch(e){shsEntityCache.delete(path);throw e}}
function listFromShs(d){if(Array.isArray(d))return d;if(Array.isArray(d?.resultPage))return d.resultPage;for(const k of ['items','results','result','content'])if(Array.isArray(d?.resultPage?.[k]))return d.resultPage[k];for(const k of ['items','results','result','content'])if(Array.isArray(d?.[k]))return d[k];return[]}
function shsName(x){if(!x)return'';if(typeof x==='string')return x;return x.name||x.commonName||x.caption||x.title||''}
function shsPerformerNames(value){
 if(!value)return[];
 if(Array.isArray(value))return value.flatMap(shsPerformerNames);
 if(typeof value==='string')return[value.trim()].filter(Boolean);
 if(typeof value==='object'){
  if(Array.isArray(value.performers))return value.performers.flatMap(shsPerformerNames);
  if(Array.isArray(value.artists))return value.artists.flatMap(shsPerformerNames);
  if(value.artist)return shsPerformerNames(value.artist);
  const name=shsName(value);
  return name?[String(name).trim()]:[];
 }
 return[];
}
function originalRecordingArtistNames(entries,artist,track=''){
 const found=new Map(),wanted=norm(track),wantedTokens=wanted.split(' ').filter(Boolean);
 for(const entry of entries||[]){
  const original=entry?.original||entry||{};
  const work=entry?.work||{};
  const titleKeys=[work.title,original.title,original.work?.title].map(norm).filter(Boolean);
  if(wanted&&titleKeys.length){
   const matches=titleKeys.some(key=>{
    const tokens=key.split(' ').filter(Boolean);
    return key===wanted||key.includes(wanted)||wanted.includes(key)||(wantedTokens.length>1&&wantedTokens.every(token=>tokens.includes(token)));
   });
   if(!matches)continue;
  }
  const performers=shsPerformerNames(original.performer||original.performers||original.artist);
  performers.forEach(name=>{
   if(artistNameMatchScore(name,artist)>=82)return;
   const key=norm(name);
   if(key&&!found.has(key))found.set(key,name);
  });
 }
 return[...found.values()].slice(0,2);
}
function shsCredits(list){return(list||[]).map(c=>{const n=shsName(c.artist||c.person||c.credit||c);const role=(c.roles||c.role||c.type||'');return n?[n,Array.isArray(role)?role.join(', '):role].filter(Boolean).join(' — '):''}).filter(Boolean)}
function shsRecordLink(x,kind){
 const raw=x?.uri||x?.url;
 if(raw){
  try{
   const path=shsApiPath(raw).split('?')[0];
   if(/^\/(?:performance|work)\//i.test(path))return SHS_WEB+path;
  }catch(e){}
 }
 const id=x?.id||x?.performanceId||x?.workId;
 return id?`${SHS_WEB}/${kind}/${encodeURIComponent(String(id))}`:'';
}
async function secondHandSearch(track,artist){
 const box=E('div');
 box.appendChild(H2('Original version and songwriting credits · SecondHandSongs'));
 const showStatus=()=>({box:null,originalArtists:[]});
 let perfRefs=[],workRefs=[],searchErrors=[];
 try{
  // Search one canonical artist first. Only try aliases if both searches find nothing.
  for(const searchArtist of artistSearchNames(artist).slice(0,3)){
   const results=await Promise.allSettled([
    shsFetchPath('/search/performance',{title:track,performer:searchArtist,pageSize:8}),
    shsFetchPath('/search/work',{title:track,credits:searchArtist,pageSize:4})
   ]);
   if(results[0].status==='fulfilled')perfRefs.push(...listFromShs(results[0].value));
   else searchErrors.push(results[0].reason);
   if(results[1].status==='fulfilled')workRefs.push(...listFromShs(results[1].value));
   else searchErrors.push(results[1].reason);
   if(perfRefs.length||workRefs.length)break;
   if(searchErrors.some(error=>Number(error?.status)===429))break;
  }
 }catch(error){
  searchErrors.push(error);
 }
 if(!perfRefs.length&&!workRefs.length)return showStatus();

 const items=[],seen=new Set(),allOriginals=[];
 async function addRefs(refs,kind,max){
  for(const ref of refs.slice(0,max)){
   const link=shsRecordLink(ref,kind);
   const key=link||`${kind}:${ref.title||''}:${shsName(ref.performer)}`;
   if(seen.has(key))continue;
   seen.add(key);
   let full=ref,detailLoaded=false;
   if(ref.uri||ref.url){
    try{full=await shsFetchEntity(ref.uri||ref.url)||ref;detailLoaded=full!==ref}catch(_){}
   }
   items.push({kind,data:full,summary:ref,detailLoaded});
  }
 }
 await addRefs(perfRefs,'performance',4);
 await addRefs(workRefs,'work',2);
 if(!items.length)return showStatus();

 // A performance already references the work it belongs to. Render that
 // songwriting record inside the performance card instead of as a second card.
 const performanceWorkPaths=new Set();
 for(const item of items){
  if(item.kind!=='performance')continue;
  const x=item.data||item.summary||{};
  const works=[
   ...(Array.isArray(x.works)?x.works:[]),
   ...(Array.isArray(item.summary?.works)?item.summary.works:[])
  ];
  for(const work of works){
   const uri=work?.uri||work?.url;
   if(!uri)continue;
   try{
    let path=shsApiPath(uri).split('?')[0];
    if(path.endsWith('/'))path=path.slice(0,-1);
    performanceWorkPaths.add(path);
   }catch(_){}
  }
 }
 const visibleItems=items.filter(item=>{
  if(item.kind!=='work')return true;
  const x=item.data||item.summary||{};
  const uri=x.uri||x.url||item.summary?.uri||item.summary?.url;
  if(!uri)return true;
  try{
   let path=shsApiPath(uri).split('?')[0];
   if(path.endsWith('/'))path=path.slice(0,-1);
   return !performanceWorkPaths.has(path);
  }catch(_){return true}
 });

 for(const item of visibleItems){
  try{
   const x=item.data||item.summary;
   const title=x.title||item.summary.title||'Untitled';
   const perf=shsName(x.performer)||shsName(item.summary.performer)||shsName(x.credits?.[0]?.artist);
   const d=E('div','details');
   d.appendChild(E('strong','shs-title',`${title} — ${perf||'SecondHandSongs record'}`));
   const meta=E('div','muted');
   meta.textContent=[
    item.kind==='performance'?(x.isOriginal?'Marked as an original performance':'Performance / recording'):'Work / songwriting record',
    x.date||x.firstReleaseDate||''
   ].filter(Boolean).join(' · ');
   d.appendChild(meta);
   const recUrl=shsRecordLink(x,item.kind)||shsRecordLink(item.summary,item.kind);
   if(recUrl){
    const acts=E('div','acts');
    acts.appendChild(A(recUrl,'Open SecondHandSongs record'));
    d.appendChild(acts);
   }

   let workList=Array.isArray(x.works)?x.works:[];
   if(item.kind==='work')workList=[x];
   if(!workList.length&&Array.isArray(x.originals))workList=x.originals;
   const originals=[];
   for(const w of workList.slice(0,2)){
    let wd=w;
    if(w?.uri&&(!w.credits||!w.original)){
     try{wd=await shsFetchEntity(w.uri)||w}catch(_){wd=w}
    }
    const orig=wd?.original||null;
    if(orig)originals.push({work:wd,original:orig});
    const credits=shsCredits(wd?.credits||wd?.creditedArtists||[]);
    if(credits.length)d.appendChild(E('div','',`Songwriting / work credits: ${credits.join('; ')}`));
    else if(wd?.title)d.appendChild(E('div','muted','Work: '+wd.title));
    const workUrl=shsRecordLink(wd,'work')||shsRecordLink(w,'work');
    if(workUrl){
     const workActs=E('div','acts');
     workActs.appendChild(A(workUrl,'Open songwriting record'));
     d.appendChild(workActs);
    }
   }

   const direct=(Array.isArray(x.originals)?x.originals:[])
    .filter(w=>w?.original).map(w=>({work:w,original:w.original}));
   for(const o of direct){
    if(!originals.some(a=>(a.original?.uri||a.original?.url)===(o.original?.uri||o.original?.url)))originals.push(o);
   }

   if(originals.length){
    allOriginals.push(...originals);
    const h=E('div');
    h.appendChild(E('strong','','Versions of this work:'));
    const versionMap=new Map();
    for(const o of originals.slice(0,2)){
     let root=o.original;
     // A performance's detail response contains its covers list. Fetch it only when needed.
     if((root?.uri||root?.url)&&!Array.isArray(root?.covers)){
      try{root=await shsFetchEntity(root.uri||root.url)||root}catch(_){}
     }
     const allVersions=[root,...(Array.isArray(root?.covers)?root.covers:[])].filter(Boolean);
     const targetLink=shsRecordLink(x,'performance')||shsRecordLink(item.summary,'performance');
     const isSearchedPerformance=version=>{
      const link=shsRecordLink(version,'performance');
      if(targetLink&&link===targetLink)return true;
      return shsPerformerNames(version.performer||version.performers||version.artist)
       .some(name=>artistNameMatchScore(name,artist)>=82);
     };
     let targetIndex=allVersions.findIndex(isSearchedPerformance);
     const candidates=targetIndex>=0?allVersions.slice(0,targetIndex+1):[root,x].filter(Boolean);
     for(const version of candidates){
      const link=shsRecordLink(version,'performance');
      const performer=shsPerformerNames(version.performer||version.performers||version.artist).join(', ');
      const key=link||`${norm(version.title||o.work?.title||title)}:${norm(performer)}:${version.date||version.firstReleaseDate||''}`;
      if(!versionMap.has(key))versionMap.set(key,{
       version,link,isOriginal:version===root||!!version.isOriginal,workTitle:o.work?.title||title
      });
     }
    }
    for(const row of versionMap.values()){
     const v=row.version;
     const performer=shsPerformerNames(v.performer||v.performers||v.artist).join(', ')||'Performer not supplied';
     const date=v.date||v.firstReleaseDate||'';
     const p=E('div');
     p.textContent=`${v.title||row.workTitle||title} — ${performer}${date?' · '+date:''}${row.isOriginal?' · Original':''}`;
     if(row.link)p.append(' ',A(row.link,'Open performance'));
     h.appendChild(p);
    }
    d.appendChild(h);
   }
   const credits=shsCredits(x.credits||[]);
   if(credits.length)d.appendChild(E('div','',`Credits: ${credits.join('; ')}`));
   if(!item.detailLoaded&&item.kind==='performance'){
    d.appendChild(E('div','muted','Showing the search match; expanded details were unavailable.'));
   }
   box.appendChild(d);
  }catch(error){
   box.appendChild(E('div','muted','Some details for this SecondHandSongs record could not be expanded.'));
  }
 }
 if(searchErrors.length&&items.length&&searchErrors.some(error=>Number(error?.status)===429)){
  box.appendChild(E('div','muted','Some additional SecondHandSongs lookups were rate-limited; the records already found are still shown.'));
 }
 return{box,originalArtists:originalRecordingArtistNames(allOriginals,artist,track)};
}

const COLLECTOR_SOURCES={
 French:[['Passion Vinyls','passionvinyls.fr'],['Encyclopédisque','encyclopedisque.fr'],['45 Vinyl Vidi Vici','45vinylvidivici.net']],
 Portuguese:[['Neblina Records','neblinarecords.com.br'],['Vinil Sempre','colecaodelps.blogspot.com']],
 Spanish:[['Vinilos Rock','vinilosrock.blogspot.com'],['ENCUBIERTA','encubiertacover.blogspot.com'],['Contraportada','contraportada.es'],['Spanish Punk Bombs','spanishpunkbombs.blogspot.com']],
 'Hindi / Indian':[['Indian LP Downloads','nesssoftware.com']],
 Turkish:[['Ali Sezişli Plak','alisezisli.com.tr'],['TürkPopMüzik','turkpopmuzik.net']],
 Indonesian:[['Pophariini','pophariini.com']],
 Korean:[['Korean Pressing LPs','koreanpressinglps.wordpress.com'],['Japan Korea Vinyl Records','japankoreavinylrecords.wordpress.com'],['Korean Vinyl Records','koreanvinyl.wordpress.com']]
};
const COLLECTOR_LANGUAGE_KEYS={fr:'French',pt:'Portuguese',es:'Spanish',hi:'Hindi / Indian',tr:'Turkish',id:'Indonesian',ko:'Korean'};

async function findCollectorSourceMatches(track,artist,language){
 const sourceLanguage=COLLECTOR_LANGUAGE_KEYS[language];
 const sites=sourceLanguage?COLLECTOR_SOURCES[sourceLanguage]||[]:[];
 const sourceRows=sites.map(([name,domain])=>({language:sourceLanguage,name,domain}));
 if(!sourceRows.length)return[];
 const domains=[...new Set(sourceRows.map(x=>x.domain))];
 const domainExpr=domains.map(d=>`site:${d}`).join(' OR ');
 const artistExpr='('+artistSearchNames(artist).slice(0,4).map(name=>'"'+name.replace(/"/g,'')+'"').join(' OR ')+')';
 const query=`"${track}" ${artistExpr} (${domainExpr})`;
 const target='https://www.google.com/search?'+new URLSearchParams({q:query,num:'30'});
 const proxyUrl='https://proxy.cors.dev/'+target;
 const raw=await fetchText(proxyUrl,{headers:{Accept:'text/plain'}},20000);
 const matches=[];const seen=new Set();
 const add=(title,rawUrl)=>{try{let url=String(rawUrl||'').replace(/&amp;/g,'&').trim();if(url.startsWith('//'))url='https:'+url;const u=new URL(url);const source=sourceRows.find(x=>u.hostname===x.domain||u.hostname.endsWith('.'+x.domain));if(!source||seen.has(u.href))return;seen.add(u.href);matches.push({...source,title:(title||source.name).replace(/\s+/g,' ').trim(),url:u.href})}catch(_){}};
 const md=/\[([^\]]{2,220})\]\((https?:\/\/[^)\s]+)\)/g;let m;while((m=md.exec(raw))!==null)add(m[1],m[2]);
 if(!matches.length){const urlRe=/https?:\/\/[^\s<>\])]+/g;for(const hit of raw.matchAll(urlRe))add('',hit[0].replace(/[.,;]+$/,''))}
 return matches.slice(0,12);
}
function collectorSourcesBox(matches){if(!Array.isArray(matches)||!matches.length)return null;const box=E('details','details');box.appendChild(E('summary','',`More vinyl collector sources (${matches.length} matches)`));const note=E('div','muted','Only indexed pages matching this track and artist are shown.');box.appendChild(note);matches.forEach(m=>{const row=E('div','subrow');row.appendChild(A(m.url,m.title||m.name));row.appendChild(pill(m.name+' · '+m.language));box.appendChild(row)});return box}

function hasKoreanText(text){return /[\u1100-\u11FF\u3130-\u318F\uAC00-\uD7AF]/u.test(String(text||''))}
const iramaImageCache=new Map();
const iramaReleaseCache=new Map();
let iramaSearchReport=null;
function iramaImageSource(value,baseUrl='https://www.iramanusantara.org/'){
 const raw=String(value||'').trim().replace(/&amp;/gi,'&').replace(/&#38;/gi,'&').replace(/\\u0026/gi,'&').replace(/[),.;]+$/,'');
 if(!raw||/^data:/i.test(raw)||/^blob:/i.test(raw))return'';
 try{
  const url=new URL(raw,baseUrl),host=url.hostname.toLowerCase().replace(/^www\./,'');
  if(host==='iramanusantara.org'&&url.pathname==='/_next/image'){
   const original=url.searchParams.get('url');if(!original)return'';
   const source=new URL(original),sourceHost=source.hostname.toLowerCase();
   if(sourceHost!=='iramanusantara.s3.ap-southeast-1.amazonaws.com'&&!sourceHost.endsWith('.s3.ap-southeast-1.amazonaws.com'))return'';
   if(!/\.(?:jpe?g|png|webp|avif)$/i.test(source.pathname))return'';
   return url.href;
  }
  if(url.protocol!=='https:'&&url.protocol!=='http:')return'';
  if(host!=='core.iramanusantara.org'&&host!=='iramanusantara.s3.ap-southeast-1.amazonaws.com'&&!host.endsWith('.s3.ap-southeast-1.amazonaws.com'))return'';
  if(!/\.(?:jpe?g|png|webp|avif)$/i.test(url.pathname))return'';
  const optimized=new URL('https://www.iramanusantara.org/_next/image');
  optimized.searchParams.set('url',url.href);optimized.searchParams.set('w','3840');optimized.searchParams.set('q','75');
  return optimized.href;
 }catch(_){return''}
}
function iramaOriginalImageSource(value,baseUrl='https://www.iramanusantara.org/'){
 try{
  const url=new URL(String(value||'').trim().replace(/&amp;/gi,'&'),baseUrl);
  const host=url.hostname.toLowerCase().replace(/^www\./,'');
  const source=host==='iramanusantara.org'&&url.pathname==='/_next/image'?new URL(url.searchParams.get('url')||''):url;
  const sourceHost=source.hostname.toLowerCase();
  if((sourceHost!=='core.iramanusantara.org'&&sourceHost!=='iramanusantara.s3.ap-southeast-1.amazonaws.com'&&!sourceHost.endsWith('.s3.ap-southeast-1.amazonaws.com'))||!/^https?:$/.test(source.protocol)||!/\.(?:jpe?g|png|webp|avif)$/i.test(source.pathname))return'';
  return source.href;
 }catch(_){return''}
}
function extractIramaImages(raw,baseUrl='https://www.iramanusantara.org/'){
 const source=String(raw||'').replace(/&amp;/gi,'&').replace(/&#x2f;/gi,'/').replace(/&#47;/g,'/')
  .replace(/&quot;/gi,'"').replace(/&#39;/g,"'").replace(/\\u0026/gi,'&').replace(/\\u003a/gi,':')
  .replace(/\\u002f/gi,'/').replace(/\\u003d/gi,'=').replace(/\\u0025/gi,'%').replace(/\\\//g,'/');
 const images=[],seen=new Set();
 const add=value=>{
  const url=iramaImageSource(value,baseUrl);if(!url)return;
  try{const parsed=new URL(url),key=parsed.searchParams.get('url')||url;if(!seen.has(key)){seen.add(key);images.push(url)}}catch(_){}
 };
 const addSet=value=>String(value||'').split(',').forEach(candidate=>{const url=candidate.trim().split(/\s+/)[0];if(url)add(url)});
 if(typeof DOMParser!=='undefined'){
  try{
   const doc=new DOMParser().parseFromString(source,'text/html');
   doc.querySelectorAll('img').forEach(img=>{
    ['src','data-src','data-lazy-src','data-original','data-image'].forEach(name=>add(img.getAttribute(name)));
    ['srcset','data-srcset','data-lazy-srcset'].forEach(name=>addSet(img.getAttribute(name)));
   });
   doc.querySelectorAll('meta[property="og:image"],meta[name="twitter:image"]').forEach(meta=>add(meta.getAttribute('content')));
  }catch(_){}
 }
 for(const match of source.matchAll(/(?:src|data-src|data-lazy-src|data-original|data-image|content)\s*=\s*["']([^"']+)["']/gi))add(match[1]);
 for(const match of source.matchAll(/(?:srcset|data-srcset|data-lazy-srcset)\s*=\s*["']([^"']+)["']/gi))addSet(match[1]);
 for(const match of source.matchAll(/(?:https?:)?\/\/iramanusantara\.s3\.ap-southeast-1\.amazonaws\.com\/[^\s"'<>()[\]{}]+/gi))add(match[0].startsWith('//')?'https:'+match[0]:match[0]);
 return images.slice(0,64);
}
function iramaArtistSlug(value){
 const source=String(value||'').trim();
 if(!source)return'';
 return norm(source).replace(/[^\p{L}\p{N}]+/gu,'-').replace(/^-+|-+$/g,'');
}
const IRAMA_API_BASE='https://core.iramanusantara.org/api';
const IRAMA_RECORD_LIST_POPULATE='record_thumbnail,artist.artist,tracklists.file_track,format,credits,labels';
const IRAMA_RECORD_DETAIL_POPULATE='artist,artist.artist,labels,tracklists,records,records.format,records.labels,record_thumbnail,records.record_thumbnail,format,record,credits,tracklists.credits.artists,articles.article_thumbnail';
function iramaApiUnwrap(value){
 let current=value;
 for(let depth=0;depth<5;depth++){
  if(current==null)return null;
  if(Array.isArray(current))return current.map(iramaApiUnwrap);
  if(typeof current!=='object')return current;
  if(current.attributes&&typeof current.attributes==='object'){
   return{...current.attributes,id:current.id??current.attributes.id,documentId:current.documentId??current.attributes.documentId};
  }
  if(Object.prototype.hasOwnProperty.call(current,'data')){current=current.data;continue}
  return current;
 }
 return current;
}
function iramaApiRows(payload){
 if(!payload||typeof payload!=='object')return[];
 const candidates=[
  payload.data,
  payload.record?.data,
  payload.records?.data,
  payload.results,
  payload.items,
  payload.record,
  payload.records
 ];
 for(const candidate of candidates){
  if(Array.isArray(candidate))return candidate.map(iramaApiUnwrap).filter(x=>x&&typeof x==='object');
  if(candidate&&typeof candidate==='object'){
   const unwrapped=iramaApiUnwrap(candidate);
   if(Array.isArray(unwrapped))return unwrapped.filter(x=>x&&typeof x==='object');
   if(unwrapped&&typeof unwrapped==='object')return[unwrapped];
  }
 }
 return[];
}
function iramaArtistSearchRows(payload){
 const section=payload?.artist;
 const rows=Array.isArray(section?.data)?section.data:Array.isArray(section)?section:[];
 return rows.map(iramaApiUnwrap).filter(row=>row&&typeof row==='object');
}
function iramaArtistSearchUrl(name){
 const query=String(name||'').trim(),params=new URLSearchParams();
 params.set('q',query);
 params.set('filter','');
 params.set('records_page','1');
 params.set('label_page','1');
 params.set('artist_page','1');
 params.set('pustaka_page','1');
 return IRAMA_API_BASE+'/search/'+encodeURIComponent(query)+'?'+params.toString();
}
function iramaArtistNameScore(candidate,wanted){
 const a=norm(candidate),b=norm(wanted);
 if(!a||!b)return 0;
 if(a===b)return 100;
 if(a.includes(b)||b.includes(a))return 90;
 const aa=a.split(/\s+/).filter(Boolean),bb=b.split(/\s+/).filter(Boolean);
 const hits=bb.filter(token=>aa.includes(token)).length;
 return bb.length?Math.round(hits/bb.length*80):0;
}
async function iramaResolveArtistSlugs(names){
 const resolved=[],seen=new Set();
 for(const name of names){
  try{
   const payload=await iramaApiJSON(iramaArtistSearchUrl(name),'Artist name search');
   const ranked=iramaArtistSearchRows(payload).map(artist=>{
    const source=artist?.attributes?{...artist,...artist.attributes}:artist;
    const slug=String(source.slug??source.artist_slug??source.slug_name??'').trim();
    const displayName=String(source.name??source.artist_name??'').trim();
    return{slug,displayName,score:iramaArtistNameScore(displayName,name)};
   }).filter(item=>item.slug&&item.displayName);
   if(!ranked.length)continue;
   const best=Math.max(...ranked.map(item=>item.score));
   ranked.filter(item=>item.score>=Math.max(70,best-8)).forEach(item=>{
    if(!seen.has(item.slug)){seen.add(item.slug);resolved.push(item)}
   });
  }catch(error){
   const detail=String(error?.message||error).replace(/\s+/g,' ').slice(0,220);
   if(detail&&!iramaSearchReport.searchFailures.includes(detail))iramaSearchReport.searchFailures.push(detail);
   iramaSearchReport.searchErrors++;
  }
 }
 return resolved;
}
function iramaApiMainRecord(payload){
 const rows=iramaApiRows(payload);
 if(rows.length)return rows[0];
 const direct=iramaApiUnwrap(payload?.data??payload?.record??payload);
 return direct&&typeof direct==='object'&&!Array.isArray(direct)?direct:null;
}
function iramaApiPagination(payload){
 return payload?.meta?.pagination||payload?.data?.meta?.pagination||payload?.pagination||{};
}
function iramaApiHasExpectedShape(payload){
 if(!payload||typeof payload!=='object'||Array.isArray(payload))return false;
 if(payload.error||payload.errors)return false;
 const searchSections=['artist','record','label','pustaka','song','other'];
 const hasSearchSection=searchSections.some(key=>{
  const section=payload[key];
  return !!(section&&typeof section==='object'&&(Array.isArray(section.data)||section.data&&typeof section.data==='object'));
 });
 return Array.isArray(payload.data)||!!(payload.data&&typeof payload.data==='object')||
  Array.isArray(payload.results)||Array.isArray(payload.items)||!!payload.record||!!payload.records||hasSearchSection;
}
async function iramaApiJSON(url,label='archive API'){
 const attempts=[
  {name:'direct',url},
  {name:'CORS.lol',url:'https://api.cors.lol/?url='+encodeURIComponent(url)},
  {name:'cors.dev',url:'https://proxy.cors.dev/'+url},
  {name:'AllOrigins',url:'https://api.allorigins.win/raw?url='+encodeURIComponent(url)},
  {name:'CodeTabs',url:'https://api.codetabs.com/v1/proxy?quest='+encodeURIComponent(url)}
 ];
 const failures=[];
 try{
  return await Promise.any(attempts.map(async attempt=>{
   try{
    const data=await fetchJSON(attempt.url,{headers:{Accept:'application/json'}},18000);
    if(!iramaApiHasExpectedShape(data))throw new Error('Unexpected JSON shape');
    return data;
   }catch(error){
    const reason=error?.status?'HTTP '+error.status:(error?.name==='TimeoutError'?'timeout':String(error?.message||error));
    failures.push(attempt.name+': '+reason);
    throw error;
   }
  }));
 }catch(_){
  throw new Error(label+' request failed: '+(failures.slice(0,4).join(' | ')||'no valid JSON response'));
 }
}
function iramaApiText(value,depth=0){
 if(value==null||depth>5)return'';
 if(typeof value==='string'||typeof value==='number')return String(value).trim();
 if(Array.isArray(value))return value.map(item=>iramaApiText(item,depth+1)).filter(Boolean).join(' ');
 if(typeof value!=='object')return'';
 const source=value.attributes&&typeof value.attributes==='object'?{...value,...value.attributes}:value;
 for(const key of ['title','name','track_title','song_title','track_name','song_name','record_title','label','text','filename']){
  if(source[key]!=null){
   const text=iramaApiText(source[key],depth+1);
   if(text)return text;
  }
 }
 if(source.data!=null)return iramaApiText(source.data,depth+1);
 return'';
}
function iramaApiRelationRows(value){
 if(value==null)return[];
 let source=value;
 if(source&&typeof source==='object'&&!Array.isArray(source)&&Object.prototype.hasOwnProperty.call(source,'data'))source=source.data;
 if(source==null)return[];
 const rows=Array.isArray(source)?source:[source];
 return rows.map(iramaApiUnwrap).filter(item=>item&&typeof item==='object');
}
function iramaRecordTrackRows(record){
 const source=record?.attributes?{...record,...record.attributes}:record||{};
 const raw=source.tracklists??source.tracklist??source.tracks??source.songs??source.track_list;
 return iramaApiRelationRows(raw);
}
function iramaTracklistTitle(row){
 const source=row?.attributes?{...row,...row.attributes}:row||{};
 const direct=iramaApiText(source.title??source.track_title??source.song_title??source.track_name??source.song_name??source.name);
 if(direct)return direct;
 for(const key of ['file_track','song','track','record_track','audio_track']){
  const nested=iramaApiText(source[key]);
  if(nested)return nested;
 }
 return'';
}
function iramaTrackMatchScore(candidate,track){
 const a=norm(candidate),b=norm(track);
 if(!a||!b)return 0;
 if(a===b)return 100;
 if(a.includes(b)||b.includes(a))return 88;
 const wanted=b.split(/\s+/).filter(token=>token.length>1);
 if(!wanted.length)return 0;
 const hits=wanted.filter(token=>a.split(/\s+/).includes(token)).length;
 const ratio=hits/wanted.length;
 return ratio>=0.9?82:ratio>=0.75?60:0;
}
function iramaRecordTitle(record){
 const source=record?.attributes?{...record,...record.attributes}:record||{};
 return iramaApiText(source.title??source.record_title??source.name??source.title_en??source.judul)||'Irama Nusantara release';
}
function iramaRecordId(record){
 const source=record?.attributes?{...record,...record.attributes}:record||{};
 const id=source.id??source.record_id??source.documentId;
 return id==null?'':String(id).trim();
}
function iramaRecordTrackMatches(record,track){
 const matches=[];
 iramaRecordTrackRows(record).forEach((row,index)=>{
  const title=iramaTracklistTitle(row);
  const score=iramaTrackMatchScore(title,track);
  if(score>=82){
   const source=row?.attributes?{...row,...row.attributes}:row;
   const side=iramaApiText(source?.side??source?.record_side??source?.disc_side);
   const number=iramaApiText(source?.track_number??source?.number??source?.position??source?.track_no);
   matches.push({title,score,side,number,index});
  }
 });
 return matches.sort((a,b)=>b.score-a.score);
}
function iramaApiImages(payload){
 const images=[],seen=new Set();
 const add=value=>{
  if(typeof value!=='string'||!value.trim())return;
  const url=iramaImageSource(value,'https://core.iramanusantara.org/');
  if(!url)return;
  if(!seen.has(url)){seen.add(url);images.push(url)}
 };
 const walk=(value,depth=0)=>{
  if(value==null||depth>12)return;
  if(typeof value==='string'){add(value);return}
  if(Array.isArray(value)){value.forEach(item=>walk(item,depth+1));return}
  if(typeof value!=='object')return;
  if(typeof value.url==='string')add(value.url);
  Object.values(value).forEach(item=>walk(item,depth+1));
 };
 walk(payload);
 return images.slice(0,64);
}
function iramaRecordsApiUrl(slug,page=1,pageSize=100){
 const params=new URLSearchParams();
 params.set('filters[artist][artist][slug][$eq]',slug);
 params.set('populate',IRAMA_RECORD_LIST_POPULATE);
 params.set('pagination[page]',String(page));
 params.set('pagination[pageSize]',String(pageSize));
 params.set('sort','id:desc');
 return IRAMA_API_BASE+'/records?'+params.toString();
}
function iramaRecordDetailApiUrl(id){
 const params=new URLSearchParams();
 params.set('populate',IRAMA_RECORD_DETAIL_POPULATE);
 params.set('locale','en');
 return IRAMA_API_BASE+'/records/'+encodeURIComponent(id)+'?'+params.toString();
}
async function iramaFetchArtistRecords(slug){
 const records=new Map(),pageSize=100,maxPages=20;
 let page=1,pageCount=1;
 while(page<=pageCount&&page<=maxPages){
  const payload=await iramaApiJSON(iramaRecordsApiUrl(slug,page,pageSize),'Artist release search');
  const rows=iramaApiRows(payload);
  rows.forEach(record=>{
   const id=iramaRecordId(record);
   if(id&&!records.has(id))records.set(id,record);
  });
  const pagination=iramaApiPagination(payload);
  const reportedPages=Number(pagination.pageCount??pagination.totalPages??0);
  if(Number.isFinite(reportedPages)&&reportedPages>0)pageCount=reportedPages;
  else if(rows.length>=pageSize)pageCount=page+1;
  else pageCount=page;
  if(!rows.length)break;
  page++;
 }
 return[...records.values()];
}
function iramaArtistAppearancesApiUrl(slug,pageSize=100){
 const params=new URLSearchParams();
 params.set('populate','artist.artist,labels,format,credits,record_thumbnail');
 params.set('pageSize',String(pageSize));
 return IRAMA_API_BASE+'/appearances/'+encodeURIComponent(slug)+'?'+params.toString();
}
function iramaAppearanceRecordRows(payload){
 const output=[],seen=new Set();
 iramaApiRows(payload).forEach(appearance=>{
  const source=appearance?.attributes?{...appearance,...appearance.attributes}:appearance||{};
  const linked=[];
  for(const key of ['record','records','release','album']){
   const value=source[key];
   if(value==null)continue;
   const relations=iramaApiRelationRows(value);
   relations.forEach(record=>linked.push(record));
   if(!relations.length&&(typeof value==='number'||typeof value==='string')&&/^\d+$/.test(String(value))){
    linked.push({id:String(value)});
   }
  }
  if(linked.length){
   linked.forEach(record=>{
    const merged={...source,...(record?.attributes?{...record,...record.attributes}:record)};
    const id=iramaRecordId(record)||String(source.record_id??source.release_id??'').trim();
    if(id&&!seen.has(id)){merged.id=id;seen.add(id);output.push(merged)}
   });
   return;
  }
  const explicitId=String(source.record_id??source.recordId??source.release_id??source.releaseId??'').trim();
  const hasRecordFields=!!(source.record_title||source.record_name||source.record_thumbnail||source.tracklists);
  const id=explicitId||(hasRecordFields?iramaRecordId(source):'');
  if(id&&!seen.has(id)){output.push({...source,id});seen.add(id)}
 });
 return output;
}
async function iramaFetchArtistAppearances(slug){
 const payload=await iramaApiJSON(iramaArtistAppearancesApiUrl(slug),'Artist appearances');
 return iramaAppearanceRecordRows(payload);
}
async function iramaDetailResult(record,track,artist){
 const id=iramaRecordId(record);
 if(!id)return null;
 const detailPayload=await iramaApiJSON(iramaRecordDetailApiUrl(id),'Release detail');
 const detail=iramaApiMainRecord(detailPayload)||record;
 const matches=iramaRecordTrackMatches(detail,track);
 const fallbackMatches=iramaRecordTrackMatches(record,track);
 const matched=matches[0]||fallbackMatches[0];
 if(!matched)return null;
 const title=iramaRecordTitle(detail)!=='Irama Nusantara release'?iramaRecordTitle(detail):iramaRecordTitle(record);
 const images=[...new Set([...iramaApiImages(detailPayload),...iramaApiImages(record)])].slice(0,64);
 const contextParts=[artist,title];
 if(matched.side)contextParts.push('Side '+matched.side);
 if(matched.number)contextParts.push('Track '+matched.number);
 contextParts.push(matched.title);
 return{
  title,artist,url:'https://www.iramanusantara.org/release/'+encodeURIComponent(id),
  context:contextParts.filter(Boolean).join(' · '),trackMatch:true,artistMatch:true,
  matchedTrack:matched.title,images,score:matched.score+Math.min(images.length,8)*3,
  apiRecordId:id
 };
}
async function findIramaNusantara(track,artist){
 const queryTrack=String(track||'').trim();
 const artistNames=artistSearchNames(artist).slice(0,3);
 iramaSearchReport={queries:0,searchErrors:0,searchFailures:[],indexedUrls:0,profileReleaseUrls:0,readablePages:0,artistMatches:0,imagePages:0,recordsFound:0,trackMatches:0,detailPages:0,slugs:[],artistSearchMatches:0,appearanceRecords:0};
 if(!norm(queryTrack)||!artistNames.length)return[];

 const resolvedArtists=await iramaResolveArtistSlugs(artistNames);
 iramaSearchReport.artistSearchMatches=resolvedArtists.length;
 const generatedSlugs=artistNames.map(iramaArtistSlug).filter(Boolean);
 const slugs=[...new Set([...resolvedArtists.map(item=>item.slug),...generatedSlugs])];
 const records=new Map();

 for(const slug of slugs){
  iramaSearchReport.slugs.push(slug);
  iramaSearchReport.queries++;
  try{
   const rows=await iramaFetchArtistRecords(slug);
   rows.forEach(record=>{
    const id=iramaRecordId(record);
    if(id&&!records.has(id))records.set(id,record);
   });
   if(rows.length)break;
  }catch(error){
   iramaSearchReport.searchErrors++;
   const detail=String(error?.message||error).replace(/\s+/g,' ').slice(0,260);
   if(detail&&!iramaSearchReport.searchFailures.includes(detail))iramaSearchReport.searchFailures.push(detail);
  }
 }

 let recordRows=[...records.values()];
 iramaSearchReport.recordsFound=recordRows.length;
 let candidates=recordRows.map(record=>({
  record,id:iramaRecordId(record),matches:iramaRecordTrackMatches(record,queryTrack)
 })).filter(item=>item.id&&item.matches.length).sort((a,b)=>b.matches[0].score-a.matches[0].score);

 // Appearance listings can provide release IDs and artwork without tracklists.
 // Only request their details when the artist's direct release list has no track match.
 if(!candidates.length){
  for(const slug of slugs){
   try{
    const appearances=await iramaFetchArtistAppearances(slug);
    iramaSearchReport.appearanceRecords+=appearances.length;
    const known=new Set(recordRows.map(iramaRecordId).filter(Boolean));
    appearances.forEach(record=>{
     const id=iramaRecordId(record);
     if(id&&!known.has(id)){known.add(id);recordRows.push(record)}
    });
    const detailCandidates=recordRows.filter(record=>iramaRecordId(record)).slice(-24);
    const checked=await Promise.all(detailCandidates.map(async record=>{
     iramaSearchReport.detailPages++;
     try{return await iramaDetailResult(record,queryTrack,artist)}
     catch(error){
      const detail=String(error?.message||error).replace(/\s+/g,' ').slice(0,180);
      if(detail&&!iramaSearchReport.searchFailures.includes(detail))iramaSearchReport.searchFailures.push(detail);
      return null;
     }
    }));
    const matched=checked.filter(Boolean);
    if(matched.length){
     iramaSearchReport.artistMatches=matched.length;
     iramaSearchReport.trackMatches=matched.length;
     iramaSearchReport.readablePages=iramaSearchReport.detailPages;
     iramaSearchReport.recordsFound=recordRows.length;
     iramaSearchReport.imagePages=matched.filter(item=>item.images?.length).length;
     return[...new Map(matched.map(item=>[item.url,item])).values()].sort((a,b)=>b.score-a.score).slice(0,8);
    }
   }catch(error){
    const detail=String(error?.message||error).replace(/\s+/g,' ').slice(0,220);
    if(detail&&!iramaSearchReport.searchFailures.includes(detail))iramaSearchReport.searchFailures.push(detail);
   }
  }
 }

 iramaSearchReport.recordsFound=recordRows.length;
 iramaSearchReport.trackMatches=candidates.length;
 const details=await Promise.all(candidates.slice(0,24).map(async candidate=>{
  iramaSearchReport.detailPages++;
  try{return await iramaDetailResult(candidate.record,queryTrack,artist)}
  catch(error){
   const detail=String(error?.message||error).replace(/\s+/g,' ').slice(0,180);
   if(detail&&!iramaSearchReport.searchFailures.includes(detail))iramaSearchReport.searchFailures.push(detail);
   const fallback=candidate.matches[0],record=candidate.record;
   const images=iramaApiImages(record);
   return{
    title:iramaRecordTitle(record),artist,
    url:'https://www.iramanusantara.org/release/'+encodeURIComponent(candidate.id),
    context:[artist,iramaRecordTitle(record),fallback.side?'Side '+fallback.side:'',fallback.title].filter(Boolean).join(' · '),
    trackMatch:true,artistMatch:true,matchedTrack:fallback.title,images,
    score:fallback.score+Math.min(images.length,8)*3,apiRecordId:candidate.id
   };
  }
 }));
 const results=details.filter(Boolean);
 iramaSearchReport.artistMatches=results.length;
 iramaSearchReport.readablePages=iramaSearchReport.detailPages;
 iramaSearchReport.imagePages=results.filter(item=>item.images?.length).length;
 return[...new Map(results.map(item=>[item.url,item])).values()].sort((a,b)=>b.score-a.score).slice(0,8);
}
function iramaBox(results,track,artist,error=null){
 const box=E('section');box.appendChild(H2('Irama Nusantara · Indonesian music archive'));
 if(!results?.length){
  const message=error
   ?'Archive lookup failed: '+String(error.message||error).slice(0,220)
   :iramaSearchReport ? 'No matching release tracklist was found. Artist search matches: '+(iramaSearchReport.artistSearchMatches||0)+'; release entries: '+iramaSearchReport.recordsFound+'; appearance entries: '+(iramaSearchReport.appearanceRecords||0)+'; tracklist matches: '+iramaSearchReport.trackMatches+'; detail requests: '+iramaSearchReport.detailPages+'; API errors: '+iramaSearchReport.searchErrors+'; slugs: '+(iramaSearchReport.slugs?.join(', ')||'none')+'.'+(iramaSearchReport.searchFailures?.length?' First issue: '+iramaSearchReport.searchFailures[0]:'') : 'No matching release pages were returned by the archive API.';
  box.appendChild(E('div',error?'note error':'note',message));
  const actions=E('div','acts');
  const searchUrl='https://www.bing.com/search?q='+encodeURIComponent('site:iramanusantara.org/release "'+track+'" "'+artist+'"');
  actions.appendChild(A(searchUrl,'Search archive index'));
  actions.appendChild(A('https://www.iramanusantara.org/release','Open Irama Nusantara'));
  box.appendChild(actions);
  return box;
 }
 const grid=E('div','grid');
 results.forEach(r=>{
  const images=[...new Set((Array.isArray(r.images)?r.images:[]).map(src=>iramaImageSource(src,r.url)).filter(Boolean))];
  if(images.length){
   images.forEach((src,index)=>{
    const card=E('div','card'),link=A(src,'');
    const img=E('img');img.src=src;img.loading='lazy';
    img.alt=(r.title||track+' — '+artist)+' · Irama Nusantara scan '+(index+1);
    let usedOriginalFallback=false;
    const openImage=A(src,'Open image');
    img.onerror=()=>{
     const original=iramaOriginalImageSource(img.src,r.url);
     if(!usedOriginalFallback&&original&&original!==img.src){usedOriginalFallback=true;img.src=original;link.href=original;openImage.href=original;return}
     card.classList.add('image-unavailable');img.style.display='none';
     if(!card.querySelector('.image-unavailable-message'))card.appendChild(E('div','muted image-unavailable-message','Image could not be loaded.'));
    };
    link.appendChild(img);card.appendChild(link);
    card.appendChild(E('h3','',r.title||(track+' — '+artist)));
    if(r.context)card.appendChild(E('div','muted',r.context.slice(0,220)));
    const acts=E('div','acts');acts.appendChild(A(r.url,'Source release'));acts.appendChild(openImage);
    card.appendChild(acts);grid.appendChild(card);
   });
  }else{
   const card=E('div','card');card.appendChild(E('h3','',r.title||(track+' — '+artist)));
   if(r.context)card.appendChild(E('div','muted',r.context.slice(0,220)));
   const acts=E('div','acts');acts.appendChild(A(r.url,'Open Irama Nusantara release'));card.appendChild(acts);grid.appendChild(card);
  }
 });
 box.appendChild(grid);
 const total=results.reduce((n,r)=>n+(r.images?.length||0),0);const meta=E('div','muted',`${results.length} artist-matched release(s) · ${total} cover/scan image(s). Track listings may be visible in the scans.`);box.appendChild(meta);
 return box;
}

function unboxingTokens(value){
 const stop=new Set(['the','and','for','with','from','de','del','la','las','el','los','da','das','do','dos','di','du','le','les','a','an','of','y']);
 return norm(value).split(/\s+/).filter(x=>x.length>1&&!stop.has(x));
}
function unboxingAlbumBase(value){
 return cleanAlbumTitle(value)
  .replace(/\s*\((?:[^)]*\b(?:live|tour|deluxe|expanded|anniversary|edition|remaster(?:ed)?)\b[^)]*)\)\s*$/i,'')
  .replace(/\s*[:–—-]\s*(?:(?:the\s+)?tour|live|deluxe|expanded|anniversary|remaster(?:ed)?|special edition)\b.*$/i,'')
  .trim();
}
function unboxingAlbumSearchNames(value){
 const original=cleanAlbumTitle(value);
 const base=unboxingAlbumBase(original);
 return [...new Set([base,original].filter(x=>x&&isUsableAlbumTitle(x,'',true)))];
}
function unboxingRelevance(video,album,artist,track=''){
 const rawTitle=String(video.title||''),title=norm(rawTitle),author=norm(video.author||'');
 const unboxing=/\b(?:unbox(?:ing|ed)?|unpack(?:ing|ed)?)\b/i;
 const koreanUnboxing=/(?:언박싱|개봉기|앨범깡|앨범\s*개봉)/i;
 if(isBravoHitsAlbum(rawTitle)||isBravoHitsAlbum(video.description))return 0;
 if(!unboxing.test(rawTitle)&&!koreanUnboxing.test(rawTitle))return 0;

 const albumWords=unboxingTokens(unboxingAlbumBase(album)||album);
 const artistVariants=artistSearchNames(artist).map(unboxingTokens).filter(words=>words.length);
 if(!artistVariants.length)return 0;
 const titleTokens=new Set(title.split(/\s+/).filter(Boolean));
 const artistTokens=new Set((title+' '+author).split(/\s+/).filter(Boolean));
 const artistRatio=Math.max(...artistVariants.map(words=>words.filter(word=>artistTokens.has(word)).length/words.length));
 if(artistRatio<0.75)return 0;

 if(albumWords.length){
  const titleAlbumHits=albumWords.filter(word=>titleTokens.has(word)).length;
  const titleAlbumRatio=titleAlbumHits/albumWords.length;
  if(titleAlbumRatio<0.65)return 0;
  return 6+titleAlbumRatio*3+artistRatio*2+(video.verified?1:0)+Math.min(1,Number(video.views||0)/1000000);
 }

 // Without a confirmed album title, require the searched track itself in the video title.
 // Artist-only matches are unsafe for names that are also common words, such as "grandson".
 const trackWords=unboxingTokens(track);
 if(!trackWords.length)return 0;
 const trackHits=trackWords.filter(word=>titleTokens.has(word)).length;
 const requiredHits=Math.min(trackWords.length,2);
 if(trackHits<requiredHits||trackHits/trackWords.length<0.8)return 0;
 return 5+(trackHits/trackWords.length)*3+artistRatio*2+(video.verified?1:0)+Math.min(1,Number(video.views||0)/1000000);
}
async function findUnboxings(albumRows,artist,track='',language='en'){
 const artistNames=artistSearchNames(artist).slice(0,2);
 const normalizeSearchAlbum=value=>{
  let title=cleanAlbumTitle(value).trim();
  for(const name of artistNames){
   const at=title.toLocaleLowerCase().indexOf(name.toLocaleLowerCase());
   if(at>=0&&at<=12){
    const tail=title.slice(at+name.length);
    const cleaned=tail.replace(/^\s*(?:[-–—:]\s*)?/,'').trim();
    if(cleaned!==tail.trim()){title=cleaned;break}
   }
  }
  return title.replace(/^[\p{P}\p{S}\s]+/u,'').trim();
 };
 const isTrackTitle=value=>{
  const albumKey=norm(value),trackKey=norm(track);
  return !!albumKey&&!!trackKey&&(albumKey===trackKey||trackKey.startsWith(albumKey+' '));
 };
 const metadataAlbums=[...new Set((albumRows||[])
  .map(item=>normalizeSearchAlbum(item.album||item.title||''))
  .filter(name=>isUsableAlbumTitle(name,track,false)&&!isTrackTitle(name)&&!isCompilationArtworkTarget({album:name})))];
 if(!metadataAlbums.length||!artistNames.length)return null;
 const albums=[...new Set(metadataAlbums.flatMap(unboxingAlbumSearchNames).map(normalizeSearchAlbum)
  .filter(name=>isUsableAlbumTitle(name,track,false)&&!isTrackTitle(name)))].slice(0,4);
 if(!albums.length)return null;
 const primaryAlbum=albums[0]||'';
 const box=E('section');box.appendChild(H2('Album unboxings · YouTube'));
 const koreanAlbumSearch=language==='ko'||/[ㄱ-ㅎㅏ-ㅣ가-힣]/u.test(primaryAlbum+' '+artist);
 const searchTerms=koreanAlbumSearch
  ?[{term:'unboxing',language:'en'},{term:'앨범깡',language:'ko'},{term:'앨범 언박싱',language:'ko'}]
  :[{term:'unboxing',language:'en'},{term:'album unboxing',language:'en'}];
 const plans=[];
 const addPlan=(album,artistName,search)=>{
  const query=[album,artistName,search.term].filter(Boolean).join(' ').replace(/\s+/g,' ').trim();
  if(query&&!plans.some(plan=>plan.query===query))plans.push({query,album,search});
 };
 searchTerms.forEach(search=>addPlan(primaryAlbum,artistNames[0],search));
 if(artistNames[1]&&norm(artistNames[1])!==norm(artistNames[0])){
  addPlan(primaryAlbum,artistNames[1],searchTerms[0]);
 }
 const metadataAlbum=albums.find(album=>norm(album)!==norm(primaryAlbum));
 if(metadataAlbum)addPlan(metadataAlbum,artistNames[0],searchTerms[0]);
 const selectedPlans=plans.slice(0,4);
 const found=new Map(),failures=[];
 secondaryProgress('Searching YouTube for album unboxings ('+selectedPlans.length+' targeted searches)…');
 const settled=await Promise.allSettled(selectedPlans.map(async plan=>{
  const videos=await ytCandidates(plan.query,30,2);
  return{plan,videos};
 }));
 for(let index=0;index<settled.length;index++){
  const result=settled[index],plan=selectedPlans[index];
  if(result.status==='rejected'){
   failures.push(plan.query+': '+String(result.reason?.message||result.reason||'search failed'));
   continue;
  }
  for(const video of result.value.videos){
   if(!video.id)continue;
   const height=Number(video.maxHeight)||0;
   if(height>0&&height<720)continue;
   const relevance=unboxingRelevance(video,plan.album,artist,track);
   if(relevance<=0)continue;
   const previous=found.get(video.id);
   if(previous){
    previous.searchLanguages=[...new Set([...(previous.searchLanguages||[]),plan.search.language])];
    if(relevance>previous.relevance){previous.relevance=relevance;previous.albumQuery=plan.album||previous.albumQuery;previous.searchQuery=plan.query}
    continue;
   }
   found.set(video.id,{...video,albumQuery:plan.album,searchQuery:plan.query,searchLanguage:plan.search.language,searchLanguages:[plan.search.language],relevance});
  }
 }
 const results=[...found.values()];
 results.sort((a,b)=>b.relevance-a.relevance);
 if(results.length){
  results.slice(0,6).forEach(video=>{
   const card=E('div','video-card'),image=E('img');
   image.src=ok(video.thumb)||'https://i.ytimg.com/vi/'+video.id+'/hqdefault.jpg';
   image.loading='lazy';image.alt=video.title;card.appendChild(image);
   const body=E('div','video-main');
   body.appendChild(E('h3','',video.title));
   body.appendChild(E('div','muted',['Found for: '+(video.albumQuery||artist+' albums'),video.author||'Unknown channel',video.maxHeight?'up to '+video.maxHeight+'p':'',video.views?Number(video.views).toLocaleString()+' views':''].filter(Boolean).join(' · ')));
   const badges=E('div');
   if(video.searchLanguages?.includes('en'))badges.appendChild(pill('English search'));
   if(video.searchLanguages?.includes('ko'))badges.appendChild(pill('Korean search'));
   body.appendChild(badges);
   body.appendChild(A('https://www.youtube.com/watch?v='+video.id,'Open unboxing video'));
   card.appendChild(body);box.appendChild(card);
  });
 }
 return results.length?box:null;
}
