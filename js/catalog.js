'use strict';
let mbQueue=Promise.resolve();
const mbResponseCache=new Map();
function readMbCache(path){
 const cached=mbResponseCache.get(path);
 if(cached&&cached.expires>Date.now())return{hit:true,value:cached.value};
 try{
  const stored=JSON.parse(sessionStorage.getItem('vbf_mb_'+encodeURIComponent(path))||'null');
  if(stored&&stored.expires>Date.now()){
   mbResponseCache.set(path,stored);
   return{hit:true,value:stored.value};
  }
  if(stored)sessionStorage.removeItem('vbf_mb_'+encodeURIComponent(path));
 }catch(_){}
 return{hit:false,value:null};
}
function writeMbCache(path,value){
 const entry={value,expires:Date.now()+6*60*60*1000};
 mbResponseCache.set(path,entry);
 try{sessionStorage.setItem('vbf_mb_'+encodeURIComponent(path),JSON.stringify(entry))}catch(_){}
}
function retryAfterMs(response){
 const value=response.headers?.get('Retry-After');
 if(!value)return 0;
 const seconds=Number(value);
 if(Number.isFinite(seconds)&&seconds>=0)return Math.min(seconds*1000,120000);
 const date=Date.parse(value);
 return Number.isFinite(date)?Math.max(0,Math.min(date-Date.now(),120000)):0;
}
function mb(path){
 const task=mbQueue.then(()=>mbRequest(path));
 mbQueue=task.then(()=>undefined,()=>undefined);
 return task;
}
async function mbRequest(path){
 const cached=readMbCache(path);
 if(cached.hit)return cached.value;
 const url='https://musicbrainz.org/ws/2/'+path+(path.includes('?')?'&':'?')+'fmt=json';
 let lastError=null;
 for(let attempt=0;attempt<4;attempt++){
  const wait=Math.max(0,1500-(Date.now()-mbLast));
  if(wait)await sleep(wait);
  mbLast=Date.now();
  let retryDelay=0;
  for(const requestUrl of [url,'https://proxy.cors.dev/'+url]){
   const parentSignal=runningSearch?.controller?.signal||null;
   const controller=typeof AbortController!=='undefined'?new AbortController():null;
   let timer=null,onAbort=null,timedOut=false;
   if(controller){
    timer=setTimeout(()=>{timedOut=true;controller.abort()},12000);
    if(parentSignal){
     if(parentSignal.aborted)controller.abort();
     else{onAbort=()=>controller.abort();parentSignal.addEventListener('abort',onAbort,{once:true})}
    }
   }
   try{
    const response=await fetch(requestUrl,{headers:{Accept:'application/json'},...(controller?{signal:controller.signal}:{})});
    if(response.status===404){writeMbCache(path,null);return null}
    if(response.status===429||response.status===503){
     retryDelay=retryAfterMs(response)||1500*(attempt+1);
     lastError=new Error('MusicBrainz rate limit or temporary overload (HTTP '+response.status+').');
     break;
    }
    if(!response.ok){lastError=new Error('MusicBrainz HTTP '+response.status);continue}
    const data=await response.json();
    if(data?.error||data?.errors){lastError=new Error(String(data.error||data.errors));continue}
    writeMbCache(path,data);
    return data;
   }catch(error){
    if(parentSignal?.aborted){const stopped=new Error('Search stopped');stopped.name='AbortError';throw stopped}
    lastError=timedOut?new Error('MusicBrainz did not respond within 12 seconds.'):error;
   }finally{
    if(timer)clearTimeout(timer);
    if(onAbort)parentSignal.removeEventListener('abort',onAbort);
   }
  }
  if(attempt<3)await sleep(retryDelay||1400*(attempt+1));
 }
 throw lastError||new Error('MusicBrainz did not answer. Try again shortly.');
}
const q=s=>'"'+String(s).replace(/[+\-!(){}\[\]^"~*?:\\/]/g,'\\$&')+'"';

const artistIdentityCache=new Map();
const artistNameStopWords=new Set(['de','del','la','las','el','los','y','the','of','and','a','an','da','das','do','dos','di','du','le','les','van','von']);
function artistCoreTokens(value){
 return norm(value).split(/\s+/).filter(token=>token.length>1&&!artistNameStopWords.has(token));
}
function romanizeHangul(value){
 const initials=['g','kk','n','d','tt','r','m','b','pp','s','ss','','j','jj','ch','k','t','p','h'];
 const vowels=['a','ae','ya','yae','eo','e','yeo','ye','o','wa','wae','oe','yo','u','wo','we','wi','yu','eu','ui','i'];
 const finals=['','k','k','ks','n','nj','nh','t','l','lk','lm','lb','ls','lt','lp','lh','m','p','ps','t','t','ng','t','t','k','t','p','t'];
 let out='';
 for(const char of String(value||'')){
  const code=char.codePointAt(0)-0xAC00;
  if(code<0||code>11171){out+=char;continue}
  const initial=Math.floor(code/588),vowel=Math.floor((code%588)/28),final=code%28;
  out+=initials[initial]+vowels[vowel]+finals[final];
 }
 return out;
}
function koreanInitialSequence(value){
 const initials=['g','kk','n','d','tt','r','m','b','pp','s','ss','','j','jj','ch','k','t','p','h'];
 let out='';
 for(const char of String(value||'')){
  const code=char.codePointAt(0)-0xAC00;
  if(code<0||code>11171)continue;
  out+=initials[Math.floor(code/588)].charAt(0);
 }
 return out;
}
function artistTextSimilarity(left,right){
 const a=norm(left),b=norm(right);
 if(!a||!b)return 0;
 if(a===b)return 100;
 const at=artistCoreTokens(a),bt=artistCoreTokens(b);
 if(at.length&&bt.length){
  const aset=new Set(at),bset=new Set(bt);
  const common=[...aset].filter(token=>bset.has(token)).length;
  if(common){
   if([...aset].every(token=>bset.has(token))&&[...bset].every(token=>aset.has(token)))return 96;
   const smaller=Math.min(aset.size,bset.size),larger=Math.max(aset.size,bset.size);
   const coverage=common/smaller,whole=common/larger;
   if(smaller===1)return 72;
   if(common>=2&&coverage>=0.8)return Math.round(82+14*coverage+4*whole);
   if(common>=2&&coverage>=0.65)return Math.round(70+12*coverage);
  }
 }
 const compactA=a.replace(/\s+/g,''),compactB=b.replace(/\s+/g,'');
 if(Math.min(compactA.length,compactB.length)>=3){
  if(compactA.includes(compactB)||compactB.includes(compactA)){
   const ratio=Math.min(compactA.length,compactB.length)/Math.max(compactA.length,compactB.length);
   if(ratio>=0.72)return Math.round(82+18*ratio);
  }
  if(Math.max(compactA.length,compactB.length)<=48){
   let previous=Array.from({length:compactB.length+1},(_,i)=>i);
   for(let i=1;i<=compactA.length;i++){
    const current=[i];
    for(let j=1;j<=compactB.length;j++){
     current[j]=Math.min(current[j-1]+1,previous[j]+1,previous[j-1]+(compactA[i-1]===compactB[j-1]?0:1));
    }
    previous=current;
   }
   const similarity=Math.round(100*(1-previous[compactB.length]/Math.max(compactA.length,compactB.length)));
   if(similarity>=72)return similarity;
  }
 }
 return 0;
}
function artistNameSimilarity(left,right){
 const a=norm(left),b=norm(right);
 if(!a||!b)return 0;
 const leftRoman=norm(romanizeHangul(left)),rightRoman=norm(romanizeHangul(right));
 let score=Math.max(
  artistTextSimilarity(a,b),
  artistTextSimilarity(leftRoman,b),
  artistTextSimilarity(a,rightRoman),
  artistTextSimilarity(leftRoman,rightRoman)
 );
 const leftInitials=koreanInitialSequence(left),rightInitials=koreanInitialSequence(right);
 const compactA=a.replace(/\s+/g,''),compactB=b.replace(/\s+/g,'');
 if(leftInitials&&compactB.length>=2&&leftInitials.startsWith(compactB))score=Math.max(score,96);
 if(rightInitials&&compactA.length>=2&&rightInitials.startsWith(compactA))score=Math.max(score,96);
 return score;
}
function artistSearchNames(artist){
 const input=String(artist||'').trim();
 const search=typeof activeSearch!=='undefined'&&activeSearch?activeSearch:null;
 const activeNames=search?.artistNames||[];
 const koreanAlias=search?musicBrainzKoreanArtistName(search.artistIdentity,search.artist):'';
 const sameActiveArtist=!!(search&&(
  norm(search.artist)===norm(input)||
  norm(koreanAlias)===norm(input)||
  activeNames.some(name=>norm(name)===norm(input))
 ));
 const active=sameActiveArtist?[search.artist,...activeNames,koreanAlias]:[];
 const names=[input,...active].filter(Boolean),seen=new Set(),out=[];
 names.forEach(name=>{
  const value=String(name||'').trim(),key=norm(value);
  if(key&&!seen.has(key)){seen.add(key);out.push(value)}
 });
 return out.slice(0,5);
}
function artistNameMatchScore(candidate,artist){
 return Math.max(0,...artistSearchNames(artist).map(name=>artistNameSimilarity(candidate,name)));
}
function artistSameNameScore(candidate,artist){
 const left=String(candidate||'').trim(),leftNorm=norm(left),leftCompact=leftNorm.replace(/\s+/g,'');
 if(!leftNorm)return 0;
 for(const expected of artistSearchNames(artist)){
  const rightNorm=norm(expected),rightCompact=rightNorm.replace(/\s+/g,'');
  if(!rightNorm)continue;
  if(leftNorm===rightNorm||leftCompact===rightCompact)return 100;
  const leftTokens=artistCoreTokens(leftNorm),rightTokens=artistCoreTokens(rightNorm);
  if(leftTokens.length&&leftTokens.length===rightTokens.length){
   const leftSet=new Set(leftTokens),rightSet=new Set(rightTokens);
   if(leftSet.size===rightSet.size&&[...leftSet].every(token=>rightSet.has(token)))return 96;
  }
  const similarity=artistNameSimilarity(left,expected);
  if(similarity>=99)return similarity;
 }
 return 0;
}
function artistCreditMatchScore(credit,artist,includeFeatured=false){
 const values=Array.isArray(credit)?credit:[credit];
 const separator=includeFeatured?/,\s*|\s+(?:feat(?:uring)?\.?|ft\.?|with)\s+/i:/,\s+/;
 let score=0;
 values.forEach(value=>{
  const full=String(value||'').replace(/\s+/g,' ').trim();
  if(!full)return;
  score=Math.max(score,artistSameNameScore(full,artist));
  const parts=full.split(separator).map(part=>part.trim()).filter(Boolean);
  if(parts.length>1)parts.forEach(part=>score=Math.max(score,artistSameNameScore(part,artist)));
 });
 return score;
}
async function resolveArtistIdentity(input){
 const original=String(input||'').trim(),key=norm(original);
 if(!key)return{id:'',canonical:'',names:[]};
 if(artistIdentityCache.has(key))return artistIdentityCache.get(key);
 const fallback={id:'',canonical:original,disambiguation:'',names:[original],aliases:[],aliasDetails:[]};
 try{
  const tokens=artistCoreTokens(original);
  const queries=[original];
  if(tokens.length>=2){
   const firstPair=tokens.slice(0,2);
   queries.push(firstPair.join(' AND '));
   queries.push(firstPair.map(token=>'alias:'+token).join(' AND '));
   queries.push(firstPair.map(token=>'artist:'+token).join(' AND '));
  }
  const uniqueQueries=[...new Set(queries.map(query=>String(query||'').trim()).filter(Boolean))];
  const candidates=new Map();
  for(const query of uniqueQueries){
   let data=null;
   try{data=await mb('artist/?query='+encodeURIComponent(query)+'&limit=25')}
   catch(error){if(!candidates.size)throw error;continue}
   const rows=Array.isArray(data?.artists)?data.artists:[];
   rows.forEach(row=>{
    if(!row?.id)return;
    const similarity=Math.max(
     artistNameSimilarity(row.name,original),
     artistNameSimilarity(row.sortname,original),
     artistNameSimilarity(row.disambiguation,original),
     ...(Array.isArray(row.aliases)?row.aliases.map(alias=>artistNameSimilarity(alias?.name||alias,original)):[0])
    );
    const previous=candidates.get(row.id);
    if(!previous||similarity>previous.similarity||similarity===previous.similarity&&Number(row.score||0)>previous.apiScore){
     candidates.set(row.id,{row,similarity,apiScore:Number(row.score||0)});
    }
   });
   const bestSoFar=[...candidates.values()].sort((a,b)=>b.similarity-a.similarity||b.apiScore-a.apiScore)[0];
   if(bestSoFar?.similarity>=95)break;
  }
  const ranked=[...candidates.values()].filter(x=>x.similarity>=82)
   .sort((a,b)=>b.similarity-a.similarity||b.apiScore-a.apiScore);
  const best=ranked[0];
  if(!best)return fallback;
  let detail=best.row;
  try{
   const full=await mb('artist/'+best.row.id+'?inc=aliases');
   if(full?.id)detail=full;
  }catch(_){}
  const canonical=String(detail.name||best.row.name||original).trim();
  const disambiguation=String(detail.disambiguation||best.row.disambiguation||'').trim();
  const aliasRows=Array.isArray(detail.aliases)?detail.aliases:(Array.isArray(best.row.aliases)?best.row.aliases:[]);
  const relevantAliases=aliasRows.map(alias=>String(alias?.name||alias||'').trim()).filter(Boolean)
   .filter(name=>artistNameSimilarity(name,original)>=78)
   .sort((a,b)=>artistNameSimilarity(b,original)-artistNameSimilarity(a,original)||a.length-b.length);
  const candidatesToKeep=[original,canonical,...relevantAliases,disambiguation];
  const names=[],seen=new Set();
  candidatesToKeep.forEach(name=>{
   const value=String(name||'').trim(),nameKey=norm(value);
   if(!nameKey||seen.has(nameKey))return;
   if(value!==original&&artistNameSimilarity(value,original)<78)return;
   seen.add(nameKey);names.push(value);
  });
  const identity={
   id:String(detail.id||best.row.id),
   canonical,
   disambiguation,
   names:names.length?names:[original],
   aliases:aliasRows.map(alias=>String(alias?.name||alias||'').trim()).filter(Boolean),
    aliasDetails:aliasRows.map(alias=>typeof alias==='string'?{name:alias}:alias).filter(alias=>alias&&alias.name),
   type:detail.type||best.row.type||'',
   area:detail.area?.name||best.row.area?.name||'',
   countryCode:String(detail.area?.['iso-3166-1-codes']?.[0]||best.row.area?.['iso-3166-1-codes']?.[0]||'').toUpperCase()
  };
  artistIdentityCache.set(key,identity);
  return identity;
 }catch(_){
  return fallback;
 }
}


function isKoreanBasedArtist(identity){
 const area=norm(identity?.area||'');
 const code=String(identity?.countryCode||'').trim().toUpperCase();
 return code==='KR'||/^(?:south korea|republic of korea|korea|대한민국|한국)$/.test(area);
}
function musicBrainzKoreanArtistName(identity,fallback=''){
 const hasHangul=value=>/[\u1100-\u11FF\u3130-\u318F\uAC00-\uD7AF]/u.test(String(value||''));
 const choices=[];
 const add=(name,meta={})=>{
  const value=String(name||'').trim();
  if(value&&hasHangul(value)&&!choices.some(item=>norm(item.name)===norm(value)))choices.push({name:value,...meta});
 };
 add(identity?.canonical,{main:true});
 (identity?.aliasDetails||[]).forEach(alias=>add(alias.name,{
  locale:String(alias.locale||'').toLowerCase(),
  primary:alias.primary===true,
  type:String(alias.type||'').toLowerCase()
 }));
 (identity?.aliases||[]).forEach(name=>add(name));
 (identity?.names||[]).forEach(name=>add(name));
 choices.sort((a,b)=>{
  const score=item=>(item.main?30:0)+(item.locale==='ko'||item.locale.startsWith('ko-')?100:0)+(item.primary?20:0)+(item.type.includes('artist name')?12:0)-(item.type.includes('search hint')?25:0);
  return score(b)-score(a)||a.name.length-b.name.length;
 });
 return choices[0]?.name||String(fallback||'').trim();
}

function mbidFromAny(value){
 if(value&&typeof value==='object'){
  const candidates=[
   value.id,value.mbid,value.target,value.resource,value.url,value.href,
   value.release_group,value['release-group'],value.releaseGroup,
   value.entity,value['target-id'],value.target_id
  ];
  for(const candidate of candidates){const found=mbidFromAny(candidate);if(found)return found;}
  return '';
 }
 const text=String(value||'');
 const match=text.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i);
 return match?match[0]:'';
}
function cleanAlbumTitle(value){
 return String(value||'')
  .replace(/\s*\((?:english translation|translated title|translation)\)\s*/ig,' ')
  .replace(/\bPt\.?\s*(\d+)\b/ig,'Part $1')
  .replace(/\s+/g,' ').trim();
}
function isUsableAlbumTitle(value,track='',allowTitleTrack=false){
 const title=cleanAlbumTitle(value),key=norm(title);
 const shortTitleAllowed=/^(?:[\p{Script=Han}\p{Script=Hangul}\p{Script=Hiragana}\p{Script=Katakana}]+|\d+|[ivxlcdm]+)$/iu.test(key);
 if(!title||(!shortTitleAllowed&&key.length<3)||(!allowTitleTrack&&key===norm(track)))return false;
 const placeholders=new Set(['e','single','ep','album','unknown','unknown album','album unknown','unknownalbum','albumunknown','untitled','various artists','no album','not available','n a','none','null','undefined']);
 const compactKey=key.replace(/[\s\p{P}\p{S}]+/gu,'');
 if(placeholders.has(key)||placeholders.has(compactKey)||/(?:^|\s)(?:unknown\s+album|album\s+unknown)(?:\s|$)/.test(key))return false;
 if(/^(?:https?:|[0-9a-f]{8}-[0-9a-f-]{27})/i.test(title))return false;
 return true;
}
function pickAlbumDisplayTitle(detail={},fallback='',track=''){
 const releases=Array.isArray(detail.releases)?detail.releases:[];
 const names=[];
 const add=(value,source='')=>{
  const title=cleanAlbumTitle(value);
  if(isUsableAlbumTitle(title,track)&&!names.some(x=>x.title===title))names.push({title,source});
 };
 releases.forEach(r=>add(r?.title,'release'));
 add(detail.title,'group');
 (detail.aliases||[]).forEach(a=>add(a?.name||a,'alias'));
 add(fallback,'fallback');
 if(!names.length)return '';
 const hasHangul=s=>/[\u1100-\u11ff\u3130-\u318f\uac00-\ud7af]/.test(s);
 const score=item=>{
  const t=item.title;
  let n=0;
  if(!hasHangul(t))n+=40;
  if(/\bpsy\s*6\b/i.test(t))n+=35;
  if(/six\s+rules/i.test(t))n+=30;
  if(/\bpart\s*1\b/i.test(t))n+=8;
  if(item.source==='release')n+=8;
  if(/\b(?:english translation|translated title)\b/i.test(t))n-=5;
  if(/[\u4e00-\u9fff]/.test(t))n-=20;
  return n;
 };
 names.sort((a,b)=>score(b)-score(a));
 return names[0].title;
}
async function getReleaseGroupReleases(groupId,maxPages=10){
 const releaseMap=new Map(),errors=[];
 let detail=null;
 try{detail=await mb('release-group/'+groupId+'?inc=releases')}catch(error){errors.push(error)}
 (detail?.releases||[]).forEach(r=>{if(r?.id&&!releaseMap.has(r.id))releaseMap.set(r.id,r)});
 let offset=0;
 for(let page=0;page<maxPages;page++){
  try{
   const data=await mb('release?release-group='+encodeURIComponent(groupId)+'&limit=100&offset='+offset+'&inc=artist-credits+labels+media+release-groups');
   const rows=data?.releases||[];
   rows.forEach(r=>{if(r?.id&&!releaseMap.has(r.id))releaseMap.set(r.id,r)});
   offset+=rows.length;
   if(rows.length<100)break;
  }catch(error){errors.push(error);break}
 }
 return{...(detail||{}),releases:[...releaseMap.values()],fetchErrors:errors};
}
function isBravoHitsAlbum(value){
 const title=String(value||'').normalize('NFKC').replace(/^[\s\p{P}\p{S}]+/u,'');
 return /^bravo[\s_-]*hits(?:\b|$)/i.test(title);
}
async function findReleases(track,artist,albumTitle='',artistIdentity=null,options={}){
 const errors=[],releaseMap=new Map(),groupMap=new Map(),directAlbumGroups=[],directSeen=new Set(),relatedAlbums=[],recordingCollaborators=new Map();
 const allMatches=!!options.allMatches;
 let recordingWorkQueue=[];
 let processRecordingBatch=async()=>0;
 let recordingCount=0,artistId=String(artistIdentity?.id||''),artistBrowsePages=0,browseResultCount=0,browseSample=[],browseResponseKeys=[],groupSearchResults=0,releaseSearchResults=0,artistPageMatches=0,artistLookupGroupCount=0,artistLookupSample=[];
 const addRelease=r=>{
  const group=r?.['release-group']||r?.releaseGroup||{};
  const groupTitle=group.title||'';
  if(isBravoHitsAlbum(groupTitle)||isBravoHitsAlbum(r?.title))return;
  if(r?.id&&!releaseMap.has(r.id))releaseMap.set(r.id,r);
  if(group.id){const firstReleaseDate=String(group['first-release-date']||'');addGroup({gid:group.id,album:group.title||r.title,primaryType:group['primary-type']||'Album',year:(firstReleaseDate||String(r.date||'')).slice(0,4),firstReleaseDate});}
 };
 const addGroup=(g,direct=false)=>{
  const gid=g?.gid||g?.id,title=String(g?.album||g?.title||'').trim(),primaryType=String(g?.primaryType||g?.['primary-type']||'Album');
  if(!gid||isBravoHitsAlbum(title)||!isUsableAlbumTitle(title,'',true)||!/^(album|ep|single)$/i.test(primaryType))return;
  const previous=groupMap.get(gid)||{};
  const firstReleaseDate=String(g.firstReleaseDate||g['first-release-date']||previous.firstReleaseDate||'');
  const item={...previous,...g,gid,album:title,primaryType,firstReleaseDate,year:(firstReleaseDate||String(g.year||previous.year||'')).slice(0,4)};
  groupMap.set(gid,item);
  if(direct&&!directSeen.has(gid)){directSeen.add(gid);directAlbumGroups.push({...item,directReleaseMatch:true})}
 };
 const targetTitle=isUsableAlbumTitle(albumTitle,'',false)?cleanAlbumTitle(albumTitle):cleanAlbumTitle(track);
 const catalogArtist=String(artistIdentity?.canonical||artist).trim();
 const titleMatches=(candidate,target)=>{
  const a=norm(candidate),b=norm(target);
  return !!a&&!!b&&(a===b||a.startsWith(b+' ')||b.startsWith(a+' '));
 };
 const creditMatches=entity=>{
  const credits=Array.isArray(entity?.['artist-credit'])?entity['artist-credit']:[];
  const ids=credits.map(x=>x?.artist?.id).filter(Boolean);
  const names=credits.map(x=>x?.artist?.name||x?.name).filter(Boolean);
  if(artistId&&ids.includes(artistId))return true;
  // A resolved MBID can occasionally disagree with a credit MBID; allow only a near-exact
  // credited artist-name fallback instead of discarding an otherwise exact artist match.
  if(artistId&&ids.length)return names.some(name=>artistSameNameScore(name,artist)>=99);
  if(names.length)return names.some(name=>artistNameMatchScore(name,artist)>=88);
  const phrase=String(entity?.['artist-credit-phrase']||'');
  return !!phrase&&(artistId?artistSameNameScore(phrase,artist)>=99:artistNameMatchScore(phrase,artist)>=88);
 };
 const collectRecordingCollaborators=credits=>{
  if(!Array.isArray(credits))return;
  const names=credits.map(part=>String(part?.artist?.name||part?.name||'').trim()).filter(Boolean);
  if(!names.some(name=>artistNameMatchScore(name,artist)>=88))return;
  names.forEach(name=>{
   if(artistNameMatchScore(name,artist)>=88)return;
   const key=norm(name);if(key&&!recordingCollaborators.has(key))recordingCollaborators.set(key,name);
  });
 };
 let artistMatch=artistId?{id:artistId,name:artistIdentity?.canonical||artist}:null;
 if(!artistId){
  for(const query of ['artist:'+q(catalogArtist),String(artist||'').trim()]){
   try{
    const data=await mb('artist/?query='+encodeURIComponent(query)+'&limit=20');
    const rows=data?.artists||[];
    artistMatch=rows.map(a=>({artist:a,similarity:Math.max(artistNameSimilarity(a.name,artist),artistNameSimilarity(a.sortname,artist),artistNameSimilarity(a.disambiguation,artist))}))
     .filter(x=>x.artist?.id&&x.similarity>=88)
     .sort((a,b)=>b.similarity-a.similarity)[0]?.artist||null;
    if(artistMatch?.id){artistId=artistMatch.id;break}
   }catch(error){errors.push(error)}
  }
 }
 let exactAlbumGroupFound=false;
 if(artistId){
  try{
   const detail=await mb('artist/'+artistId+'?inc=release-groups');
   const rows=Array.isArray(detail?.['release-groups'])?detail['release-groups']:[];
   artistLookupGroupCount=rows.length;
   artistLookupSample=rows.slice(0,12).map(g=>String(g?.title||''));
   rows.forEach(g=>{
    const title=String(g?.title||'').trim(),type=String(g?.['primary-type']||'');
    if(titleMatches(title,targetTitle)&&/^(album|ep|single)$/i.test(type)){
     addGroup({gid:g.id,album:title,primaryType:type,year:String(g['first-release-date']||'').slice(0,4),artistLookupMatch:true},true);
     if(/^(album|ep)$/i.test(type))exactAlbumGroupFound=true;
    }
   });
  }catch(error){errors.push(error)}
  let offset=0;
  for(let page=0;page<(allMatches?(exactAlbumGroupFound?0:1):10);page++){
   try{
    const data=await mb('release-group?artist='+encodeURIComponent(artistId)+'&release-group-status=all&limit=100&offset='+offset+'&inc=artist-credits');
    const rows=Array.isArray(data?.['release-groups'])?data['release-groups']:[];
    artistBrowsePages++;
    browseResponseKeys=Object.keys(data||{});
    browseResultCount=Math.max(browseResultCount,Number(data?.['release-group-count']||data?.count||0),rows.length);
    if(!browseSample.length)browseSample=rows.slice(0,12).map(g=>String(g?.title||''));
    rows.forEach(g=>{
     const title=String(g?.title||'').trim(),type=String(g?.['primary-type']||'');
     if(titleMatches(title,targetTitle)&&/^(album|ep|single)$/i.test(type)){
      addGroup({gid:g.id,album:title,primaryType:type,year:String(g['first-release-date']||'').slice(0,4),artistBrowseMatch:true},true);
      if(/^(album|ep)$/i.test(type))exactAlbumGroupFound=true;
     }
    });
    offset+=rows.length;
    if((exactAlbumGroupFound&&!allMatches)||rows.length<100)break;
   }catch(error){errors.push(error);break}
  }
 }
 const groupQueries=allMatches
  ?(artistId?[
    {query:'releasegroup:'+q(targetTitle)+' AND arid:'+artistId,strict:true},
    {query:'release:'+q(targetTitle)+' AND arid:'+artistId,strict:true}
   ]:[
    {query:'releasegroup:'+q(targetTitle),strict:false},
    {query:'release:'+q(targetTitle),strict:false}
   ])
  :[];
 if(!allMatches&&artistId){
  groupQueries.push({query:'releasegroup:'+q(targetTitle)+' AND arid:'+artistId,strict:true});
  groupQueries.push({query:'releasegroup:'+q(targetTitle)+' AND artistname:'+q(catalogArtist),strict:true});
  groupQueries.push({query:'releasegroup:'+q(targetTitle)+' AND artist:'+q(catalogArtist),strict:true});
  groupQueries.push({query:'release:'+q(targetTitle)+' AND arid:'+artistId,strict:true});
  groupQueries.push({query:'release:'+q(targetTitle)+' AND artistname:'+q(catalogArtist),strict:true});
  groupQueries.push({query:'releasegroup:'+q(targetTitle),strict:false});
  groupQueries.push({query:'release:'+q(targetTitle),strict:false});
 }
 for(const entry of groupQueries){
  if(exactAlbumGroupFound)break;
  let offset=0;
  for(let page=0;page<(allMatches?Infinity:1);page++){
   try{
    const data=await mb('release-group/?query='+encodeURIComponent(entry.query)+'&limit=100&offset='+offset+'&inc=artist-credits');
    const rows=data?.['release-groups']||[];
    groupSearchResults+=rows.length;
    rows.forEach(g=>{
     const title=String(g?.title||'').trim(),type=String(g?.['primary-type']||'');
     if(!titleMatches(title,targetTitle)||!/^(album|ep|single)$/i.test(type))return;
     if(entry.strict){if(Array.isArray(g?.['artist-credit'])&&!creditMatches(g))return}
     else if(!creditMatches(g))return;
     addGroup({gid:g.id,album:title,primaryType:type,year:String(g['first-release-date']||'').slice(0,4),searchMatch:true},true);
     if(/^(album|ep)$/i.test(type))exactAlbumGroupFound=true;
    });
    offset+=rows.length;
    if(rows.length<100)break;
   }catch(error){errors.push(error);break}
  }
 }
 if(!exactAlbumGroupFound&&artistId){
  const artistPageUrl='https://musicbrainz.org/artist/'+encodeURIComponent(artistId);
  let artistHtml='';
  for(const requestUrl of [artistPageUrl,'https://proxy.cors.dev/'+artistPageUrl,'https://proxy.cors.dev/'+artistPageUrl]){
   try{
    artistHtml=await fetchText(requestUrl,{headers:{Accept:'text/html,application/xhtml+xml,text/plain'}},13000);
    if(artistHtml&&artistHtml.length>500)break;
   }catch(error){errors.push(error)}
  }
  const candidates=[];
  if(artistHtml){
   try{
    if(typeof DOMParser!=='undefined'){
     const doc=new DOMParser().parseFromString(artistHtml,'text/html');
     doc.querySelectorAll('a[href*="/release-group/"]').forEach(link=>{
      if(!titleMatches(link.textContent||'',targetTitle))return;
      const gid=mbidFromAny(link.getAttribute('href')||link.href);
      if(gid&&!candidates.some(x=>x.gid===gid))candidates.push({gid,title:link.textContent.trim()});
     });
    }
   }catch(error){errors.push(error)}
   const markdownLinks=[...artistHtml.matchAll(/\[([^\]]+)\]\((?:https?:\/\/musicbrainz\.org)?\/release-group\/([0-9a-f-]{36})(?:\/[^)]*)?\)/gi)];
   markdownLinks.forEach(match=>{
    if(!titleMatches(match[1],targetTitle))return;
    if(!candidates.some(x=>x.gid===match[2]))candidates.push({gid:match[2],title:match[1]});
   });
  }
  for(const candidate of candidates.slice(0,10)){
   try{
    const detail=await mb('release-group/'+candidate.gid+'?inc=artist-credits');
    const title=String(detail?.title||candidate.title||'').trim(),type=String(detail?.['primary-type']||'');
    if(!titleMatches(title,targetTitle)||!/^(album|ep|single)$/i.test(type)||!creditMatches(detail))continue;
    artistPageMatches++;
    addGroup({gid:candidate.gid,album:title,primaryType:type,year:String(detail?.['first-release-date']||'').slice(0,4),disambiguation:detail?.disambiguation||'',artistPageMatch:true},true);
    if(/^(album|ep)$/i.test(type))exactAlbumGroupFound=true;
   }catch(error){errors.push(error)}
   if(exactAlbumGroupFound&&!allMatches)break;
  }
 }
 if(artistId){
  const releaseQueries=allMatches
   ?['release:'+q(targetTitle)+' AND arid:'+artistId]
   :[
     'release:'+q(targetTitle)+' AND arid:'+artistId,
     'release:'+q(targetTitle)+' AND artistname:'+q(catalogArtist)
    ];
  for(const query of releaseQueries){
   let offset=0;
   for(let page=0;page<(allMatches?Infinity:1);page++){
    try{
     const data=await mb('release/?query='+encodeURIComponent(query)+'&limit=100&offset='+offset+'&inc=artist-credits+labels+media+release-groups');
     const rows=data?.releases||[];
     releaseSearchResults+=rows.length;
     rows.forEach(r=>{
      const g=r?.['release-group']||{},title=String(g.title||r.title||'').trim();
      if(!titleMatches(title,targetTitle))return;
      if(Array.isArray(r?.['artist-credit'])&&!creditMatches(r))return;
      addRelease(r);
      addGroup({gid:g.id,album:g.title||r.title,primaryType:g['primary-type']||'Album',year:String(r.date||'').slice(0,4)},true);
     });
     offset+=rows.length;
     if(rows.length<100)break;
    }catch(error){errors.push(error);break}
   }
  }
 }

 {
  const recordingMap=new Map();
  const targetedQueries=allMatches
   ?[...new Set([
     ...(artistId?['recording:'+q(track)+' AND arid:'+artistId]:[]),
     'recording:'+q(track)+' AND artistname:'+q(catalogArtist)
    ])]
   :[
     ...(artistId?['recording:'+q(track)+' AND arid:'+artistId]:[]),
     ...artistSearchNames(artist).slice(0,3).flatMap(name=>[
      'recording:'+q(track)+' AND artistname:'+q(name),
      'recording:'+q(track)+' AND artist:'+q(name)
     ])
    ];
  const recordingTitleScore=value=>{
   const candidate=norm(value),wanted=norm(track);
   if(!candidate||!wanted)return 0;
   if(candidate===wanted)return 100;
   if(candidate.startsWith(wanted+' ')){
    const suffix=candidate.slice(wanted.length);
    return /\b(?:instrumental|remix|rework|edit|panda hustle version|karaoke|live version)\b/.test(suffix)?72:95;
   }
   if(candidate.includes(wanted)||wanted.includes(candidate))return 88;
   const wantedTokens=wanted.split(/\s+/).filter(Boolean);
   const candidateTokens=new Set(candidate.split(/\s+/).filter(Boolean));
   const hits=wantedTokens.filter(token=>candidateTokens.has(token)).length;
   const ratio=wantedTokens.length?hits/wantedTokens.length:0;
   return ratio>=0.9?84:ratio>=0.75?70:0;
  };
  const recordingArtistScore=recording=>{
   const credits=Array.isArray(recording?.['artist-credit'])?recording['artist-credit']:[];
   const ids=credits.map(part=>part?.artist?.id).filter(Boolean);
   const names=credits.map(part=>String(part?.artist?.name||part?.name||'').trim()).filter(Boolean);
   const phrase=String(recording?.['artist-credit-phrase']||'').trim();
   if(artistId&&ids.includes(artistId))return 100;
   if(artistId&&ids.length){
    const exactName=Math.max(0,...names.map(name=>artistSameNameScore(name,artist)),phrase?artistSameNameScore(phrase,artist):0);
    return exactName>=99?100:0;
   }
   return Math.max(0,...names.map(name=>artistNameMatchScore(name,artist)),phrase?artistNameMatchScore(phrase,artist):0);
  };
  const addRecordingRows=rows=>{
   (Array.isArray(rows)?rows:[]).forEach(recording=>{
    if(recording?.id&&!recordingMap.has(recording.id))recordingMap.set(recording.id,recording);
   });
  };
  let strongTargetedMatch=false;
  for(const query of [...new Set(targetedQueries)]){
   let offset=0;
   for(let page=0;page<1;page++){
    try{
     const limit=allMatches?100:50;
     const data=await mb('recording/?query='+encodeURIComponent(query)+'&limit='+limit+(allMatches?'&offset='+offset:'')+'&inc=artist-credits');
     const rows=data?.recordings||[];
     addRecordingRows(rows);
     strongTargetedMatch=[...recordingMap.values()].some(recording=>
      recordingTitleScore(recording.title)>=82&&recordingArtistScore(recording)>=88
     );
     offset+=rows.length;
     if(rows.length<limit)break;
    }catch(error){errors.push(error);break}
   }
   if(strongTargetedMatch&&!allMatches)break;
  }
  if(!strongTargetedMatch||allMatches){
   let offset=0;
   for(let page=0;page<1;page++){
    try{
     const data=await mb('recording/?query='+encodeURIComponent('recording:'+q(track))+'&limit=100'+(allMatches?'&offset='+offset:'')+'&inc=artist-credits');
     const rows=data?.recordings||[];
     addRecordingRows(rows);
     offset+=rows.length;
     if(rows.length<100)break;
    }catch(error){errors.push(error);break}
   }
  }
  const rankedRecordings=[...recordingMap.values()].map(recording=>({
   recording,
   titleScore:recordingTitleScore(recording.title),
   artistScore:recordingArtistScore(recording)
  })).filter(item=>
   item.titleScore>=82&&item.artistScore>=88
  ).sort((a,b)=>
   (b.titleScore*1.2+b.artistScore)-(a.titleScore*1.2+a.artistScore)
  );
  let recordings=(allMatches?rankedRecordings:rankedRecordings.slice(0,8)).map(item=>item.recording);
  if(!recordings.length){
   recordings=[...recordingMap.values()]
    .filter(recording=>recordingTitleScore(recording.title)>=92&&recordingArtistScore(recording)>=88)
    .slice(0,allMatches?undefined:3);
  }
  recordingCount=recordingMap.size;
  const exactRecordings=recordings.filter(recording=>norm(recording.title||'')===norm(track));
  (exactRecordings.length?exactRecordings:recordings).forEach(recording=>collectRecordingCollaborators(recording['artist-credit']));
  recordingWorkQueue=recordings.map(recording=>({recording,offset:0,page:0}));
  processRecordingBatch=async function(batchSize=8){
   let processed=0;
   while(recordingWorkQueue.length&&(processed<batchSize||!Number.isFinite(batchSize))){
    const task=recordingWorkQueue.shift();
    status('Searching releases attached to matching recordings in MusicBrainz…');
    secondaryProgress('Searching releases attached to matching recordings in MusicBrainz… '+(processed+1)+'/'+(Number.isFinite(batchSize)?batchSize:recordings.length));
    try{
     const data=await mb('release?recording='+encodeURIComponent(task.recording.id)+'&limit=100&offset='+task.offset+'&inc=artist-credits+labels+media+release-groups');
     const rows=data?.releases||[];
     rows.forEach(addRelease);
     if(rows.length===100&&(allMatches||task.page<9))recordingWorkQueue.push({recording:task.recording,offset:task.offset+rows.length,page:task.page+1});
    }catch(error){errors.push(error)}
    processed++;
   }
   return processed;
  };
  if(allMatches)await processRecordingBatch(8);
  else await processRecordingBatch(Infinity);
 }
 if(!allMatches)for(const group of [...directAlbumGroups]){
  try{
   const detail=await getReleaseGroupReleases(group.gid,allMatches?Infinity:10);
   (detail?.releases||[]).forEach(addRelease);
   if(detail?.fetchErrors?.length)errors.push(...detail.fetchErrors);
  }catch(error){errors.push(error)}
 }
 const exactTrackReleases=[...releaseMap.values()].filter(r=>norm(r.title||'')===norm(track)&&!/\b(?:remix|rework|edit|version|instrumental|live)\b/i.test(String(r.title||'')+' '+String(r['release-group']?.title||'')));
 exactTrackReleases.forEach(release=>collectRecordingCollaborators(release['artist-credit']));
 [...releaseMap.values()].forEach(r=>{
  const g=r['release-group']||{};
  if(g.id)addGroup({gid:g.id,album:g.title||r.title,primaryType:g['primary-type']||'',year:String(r.date||'').slice(0,4)});
 });
 const singles=[...groupMap.values()].filter(g=>/^(single|ep)$/i.test(g.primaryType||''));
 const relatedSingles=allMatches?singles.slice(0,3):singles.slice(0,8);
 for(const single of relatedSingles){
  try{
   const detail=await mb('release-group/'+single.gid+'?inc=release-group-rels');
   const relations=detail?.relations||detail?.['release-group-relations']||[];
   for(const rel of relations){
    const relationType=String(rel.type||rel['type-name']||rel.type_name||'').toLowerCase();
    const relationId=String(rel['type-id']||rel.type_id||'').toLowerCase();
    if(relationId!=='fcf680a9-6871-4519-8c4b-8c6549575b35'&&!relationType.includes('single/ep which was taken from'))continue;
    const nested=rel.release_group||rel.releaseGroup||rel['release-group']||rel.target?.release_group||rel.target?.releaseGroup||rel.target?.['release-group']||rel.target||{};
    const targetId=mbidFromAny(nested)||mbidFromAny(rel['target-id'])||mbidFromAny(rel.target)||mbidFromAny(rel);
    if(!targetId||targetId===single.gid)continue;
    const targetDetail=await getReleaseGroupReleases(targetId);
    const targetType=String(targetDetail?.['primary-type']||nested?.['primary-type']||nested?.primary_type||nested?.type||'Album');
    if(targetType&&!/^(album|ep)$/i.test(targetType))continue;
    const title=pickAlbumDisplayTitle(targetDetail,nested?.title||'',track);
    if(!isUsableAlbumTitle(title,track))continue;
    const year=String(targetDetail?.['first-release-date']||nested?.['first-release-date']||'').slice(0,4);
    if(!relatedAlbums.some(x=>x.gid===targetId))relatedAlbums.push({id:targetId,gid:targetId,album:title,title,primaryType:targetType,secondaryTypes:targetDetail?.['secondary-types']||[],year,relatedFromSingle:true,sourceSingle:single.album});
   }
  }catch(error){errors.push(error)}
 }
 const buildResult=()=>{
  const coverArtGroups=new Map();
  [...groupMap.values(),...directAlbumGroups,...relatedAlbums].forEach(g=>{
   const gid=g?.gid||g?.id;
   if(!gid)return;
   const previous=coverArtGroups.get(gid)||{};
   coverArtGroups.set(gid,{...previous,...g,gid,album:g.album||g.title||previous.album||'',directReleaseMatch:!!(previous.directReleaseMatch||g.directReleaseMatch)});
  });
  const unboxingMap=new Map();
  [...directAlbumGroups,...relatedAlbums].forEach(g=>{if(g?.gid&&!unboxingMap.has(g.gid))unboxingMap.set(g.gid,g)});
  const all=[...releaseMap.values()].map(r=>{
   const g=r['release-group']||{},secondaryTypes=g['secondary-types']||[],formats=[...new Set((r.media||[]).map(m=>m.format).filter(Boolean))];
   return{id:r.id,album:g.title||r.album||r.title,title:r.title,gid:g.id||r.gid||'',primaryType:g['primary-type']||r.primaryType||'',secondaryTypes,year:(r.date||r.year||'').slice(0,4),date:r.date||'',firstReleaseDate:g['first-release-date']||'',country:r.country||'',label:[...new Set((r['label-info']||[]).map(l=>l.label?.name).filter(Boolean))].join(' / ')||r.label||'',fmts:formats,vinyl:formats.length>0&&formats.every(f=>/vinyl/i.test(f)),comp:/compilation/i.test(secondaryTypes.join())||/various/i.test((r['artist-credit']||[]).map(a=>a.name).join())};
  });
  const coverArtReleases=new Map();
  all.forEach(r=>{if(r.id&&!coverArtReleases.has(r.id))coverArtReleases.set(r.id,r)});
  const hasData=coverArtGroups.size||coverArtReleases.size;
  const diagnostic={
   artistId,artistLookupGroupCount,artistBrowsePages,browseResultCount,
   groupSearchResults,releaseSearchResults,recordings:recordingCount,
   releaseGroups:coverArtGroups.size,releases:all.length,pendingRecordings:recordingWorkQueue.length,
   errors:errors.map(error=>String(error?.message||error)).slice(0,12)
  };
  return{
   recordings:recordingCount,total:all.length,all,vinyl:all.filter(x=>x.vinyl),
   unboxingAlbums:[...unboxingMap.values()],coverArtGroups:[...coverArtGroups.values()],
   coverArtReleases:[...coverArtReleases.values()],collaborators:[...recordingCollaborators.values()],
   diagnostic,hasMore:allMatches&&recordingWorkQueue.length>0,
   error:!hasData&&errors.length
    ?new Error('MusicBrainz did not return usable album or release data: '+errors.slice(0,3).map(e=>e.message||String(e)).join('; '))
    :null
  };
 };
 const initialResult=buildResult();
 initialResult.loadMore=async()=>{
  if(!allMatches||!recordingWorkQueue.length)return null;
  const processed=await processRecordingBatch(8);
  if(!processed)return null;
  const nextResult=buildResult();
  nextResult.loadMore=initialResult.loadMore;
  return nextResult;
 };
 return initialResult;
}
function isCompilationArtworkTarget(item={}){
 const titleValues=[
  item.album,item.title,item.name,
  item['release-group']?.title,item.releaseGroup?.title,
  item.release_group?.title
 ].filter(Boolean).map(value=>String(value));
 const title=titleValues.join(' ');
 const secondary=Array.isArray(item.secondaryTypes)?item.secondaryTypes:[];
 return !!item.comp||secondary.some(value=>/compilation/i.test(String(value)))||
  titleValues.some(isBravoHitsAlbum)||
  /\b(?:greatest hits|best of|the hits|hits? collection|anthology|compilation|complete collection|essential(?:s)?|definitive collection)\b/i.test(title);
}
async function caaScan(rels,groups=[],maxGroupRequests=6,maxItems=0,maxConcurrent=3){
 const items=[],overflowItems=[],seenImages=new Set(),uniqueReleases=new Map(),uniqueGroups=new Map(),checkedReleaseIds=new Set();
 const groupLimit=Number.isFinite(Number(maxGroupRequests))?Math.max(0,Math.floor(Number(maxGroupRequests))):6;
 (rels||[]).filter(r=>!isBravoHitsAlbum(r.album||r.title||r['release-group']?.title||r.releaseGroup?.title)&&!isCompilationArtworkTarget(r)&&(!r.primaryType||/^(album|ep)$/i.test(r.primaryType))).forEach(r=>{
  if(r?.id&&!uniqueReleases.has(r.id))uniqueReleases.set(r.id,r);
 });
 (groups||[]).filter(g=>!isBravoHitsAlbum(g.album||g.title)&&!isCompilationArtworkTarget(g)&&/^(album|ep)$/i.test(g?.primaryType||'Album')).forEach(g=>{
  const gid=g?.gid||g?.id;
  if(gid&&!uniqueGroups.has(gid)&&(groupLimit===0||uniqueGroups.size<groupLimit))uniqueGroups.set(gid,{...g,gid,album:g.album||g.title||''});
 });
 let done=0,failed=0;
 function collectImages(data,item,kind){
  const entries=[];
  (data?.images||[]).forEach(im=>{
   const types=Array.isArray(im.types)?im.types.map(value=>String(value).trim()):[];
   if(!types.some(type=>norm(type)==='booklet'))return;
   const image=String(im.image||'').replace(/^http:/i,'https:');
   if(!image)return;
   const thumbs=im.thumbnails||{};
   const thumb=String(thumbs['500']||thumbs['1200']||thumbs.large||thumbs['250']||image).replace(/^http:/i,'https:');
   const page=String(data.release||'').trim()||(kind==='group'?'https://musicbrainz.org/release-group/'+item.gid:'https://musicbrainz.org/release/'+item.id);
   entries.push({
    key:image,url:image,thumb,title:item.album||item.title||'Booklet',
    album:item.album||item.title||'',year:item.year||String(item.date||'').slice(0,4),country:item.country||'',
    label:item.label||'',sub:['Booklet',item.year||String(item.date||'').slice(0,4),item.country,item.label,kind==='group'?'Release-group booklet':'Release booklet'].filter(Boolean).join(' · '),
    page,booklet:true,releaseId:item.id||'',releaseGroupId:item.gid||''
   });
  });
  return entries;
 }
 async function request(url,item,kind){
  let data=null,lastError=null;
  const requestUrls=[url,'https://proxy.cors.dev/'+url];
  for(let attempt=0;attempt<3;attempt++){
   for(const requestUrl of requestUrls){
    try{
     const result=await fetchJSON(requestUrl,{headers:{Accept:'application/json'},credentials:'omit'},18000);
     if(result&&Array.isArray(result.images)){data=result;lastError=null;break}
     lastError=new Error('Cover Art Archive returned an unexpected response.');
    }catch(error){lastError=error;if(String(error?.message||error).includes('HTTP 404'))break}
   }
   if(data)break;
   if(String(lastError?.message||lastError).includes('HTTP 404'))break;
   if(attempt<2)await sleep(1800*(attempt+1));
  }
  done++;
  if(kind==='release'&&item?.id&&(data||String(lastError?.message||lastError).includes('HTTP 404')))checkedReleaseIds.add(item.id);
  secondaryProgress('Checking booklet scans only… '+done+'/'+(uniqueGroups.size+uniqueReleases.size)+' checked');
  if(data)return collectImages(data,item,kind);
  if(lastError&&!String(lastError?.message||lastError).includes('HTTP 404'))failed++;
  return [];
 }
 const tasks=[
  ...[...uniqueGroups.values()].map(item=>({url:'https://coverartarchive.org/release-group/'+item.gid,item,kind:'group'})),
  ...[...uniqueReleases.values()].map(item=>({url:'https://coverartarchive.org/release/'+item.id,item,kind:'release'}))
 ];
 const normalizedDate=value=>{
  const match=String(value||'').match(/^(\d{4})(?:-(\d{2}))?(?:-(\d{2}))?/);
  return match?match[1]+'-'+(match[2]||'01')+'-'+(match[3]||'01'):'9999-99-99';
 };
 const taskDate=task=>task.kind==='release'
  ?normalizedDate(task.item.date||task.item.year)
  :normalizedDate(task.item.firstReleaseDate||task.item['first-release-date']||task.item.date||task.item.year);
 // Always scan the earliest edition first, regardless of MusicBrainz API response order.
 tasks.sort((a,b)=>
  taskDate(a).localeCompare(taskDate(b))||
  String(a.item.country||'').localeCompare(String(b.item.country||''))||
  String(a.item.id||a.item.gid||'').localeCompare(String(b.item.id||b.item.gid||''))
 );
 const total=tasks.length,MAX_CONCURRENT=Math.max(1,Math.min(8,Math.floor(Number(maxConcurrent)||3))),START_GAP_MS=250;
 let nextTask=0,nextStartAt=0;
 const orderedResults=new Array(total);
 secondaryProgress('Checking booklet scans only… 0/'+total+' checked ('+Math.min(MAX_CONCURRENT,total)+' parallel)');
 async function worker(){
  while(true){
   const index=nextTask++;
   if(index>=total)return;
   const startAt=Math.max(Date.now(),nextStartAt);
   nextStartAt=startAt+START_GAP_MS;
   const wait=startAt-Date.now();
   if(wait>0)await sleep(wait);
   const task=tasks[index];
   // Store by sorted task index. Network completion order must not change display order.
   orderedResults[index]=await request(task.url,task.item,task.kind);
  }
 }
 await Promise.all(Array.from({length:Math.min(MAX_CONCURRENT,total)},()=>worker()));
 orderedResults.forEach(entries=>{
  (entries||[]).forEach(entry=>{
   const key=String(entry.key||entry.url||'').trim();
   if(!key||seenImages.has(key))return;
   seenImages.add(key);
   if(maxItems>0&&items.length>=maxItems)overflowItems.push(entry);
   else items.push(entry);
  });
 });
 return{items,overflowItems,checkedReleaseIds:[...checkedReleaseIds],failed,checked:done,groups:uniqueGroups.size,releases:uniqueReleases.size};
}
function extractDcardImageUrls(raw,doc=null){
 const found=new Map();
 const add=value=>{
  let candidate=String(value||'').replace(/&amp;/gi,'&').replace(/\\u002f/gi,'/').replace(/\\\//g,'/').trim();
  if(!candidate)return;
  try{
   const url=new URL(candidate,'https://www.dcard.tw');
   const host=url.hostname.toLowerCase();
   if(!/(?:^|\.)megapx-assets\.dcard\.tw$/.test(host)&&!/(?:^|\.)megapx\.dcard\.tw$/.test(host))return;
   if(!/\/images\/[a-z0-9-]+\//i.test(url.pathname))return;
   url.hash='';
   const parts=url.pathname.split('/').filter(Boolean);
   const imageId=parts[1]||url.pathname;
   const priority=/\/(?:1280|original)\.(?:webp|jpe?g|png)$/i.test(url.pathname)?3:/\/(?:1200|1024|960)\./i.test(url.pathname)?2:1;
   const previous=found.get(imageId);
   if(!previous||priority>previous.priority)found.set(imageId,{url:url.href,priority});
  }catch(_){}
 };
 const source=String(raw||'').replace(/\\\//g,'/').replace(/&amp;/gi,'&');
 if(doc){
  doc.querySelectorAll('img,source,a').forEach(node=>{
   ['src','data-src','data-original','data-lazy-src','href','srcset'].forEach(attr=>{
    const value=node.getAttribute(attr);
    if(!value)return;
    if(attr==='srcset')value.split(',').forEach(part=>add(part.trim().split(/\s+/)[0]));
    else add(value);
   });
  });
 }
 const pattern=/https?:\/\/(?:megapx-assets|megapx)\.dcard\.tw\/images\/[a-z0-9-]+\/(?:\d+|original)\.(?:webp|jpe?g|png)(?:\?[^\s"'<>]*)?/gi;
 for(const match of source.matchAll(pattern))add(match[0].replace(/[),.;]+$/,''));
 return[...found.values()].map(item=>item.url);
}
function dcardPageMetadata(raw){
 const source=String(raw||'');
 try{
  const data=JSON.parse(source);
  if(data&&typeof data==='object'&&!Array.isArray(data)){
   const title=providerTextClean(data.title||data.post?.title||data.meta?.title||'');
   const bodyText=providerTextClean([
    data.content,data.contentHtml,data.body,data.text,data.excerpt,
    data.post?.content,data.post?.contentHtml,data.post?.excerpt
   ].filter(Boolean).join('\n'));
   if(title||bodyText)return{title,text:bodyText||title};
  }
 }catch(_){}
 const doc=new DOMParser().parseFromString(source,'text/html');
 const heading=providerTextClean(
  doc.querySelector('h1')?.textContent||
  doc.querySelector('meta[property="og:title"]')?.getAttribute('content')||
  doc.querySelector('title')?.textContent||''
 );
 const clone=doc.body?.cloneNode(true);
 clone?.querySelectorAll('script,style,noscript,svg,nav,footer,header,button').forEach(node=>node.remove());
 const bodyText=providerTextClean(clone?.textContent||descriptionToText(source));
 const markdownHeading=source.match(/^\s*#{1,3}\s+(.+)$/m)?.[1]||'';
 return{title:heading||providerTextClean(markdownHeading),text:bodyText||descriptionToText(source)};
}
function dcardTrackSearchNames(track){
 const original=String(track||'').replace(/\s+/g,' ').trim();
 if(!original)return[];
 const names=[],seen=new Set();
 const add=value=>{
  const text=String(value||'').replace(/\s+/g,' ').trim();
  const key=norm(text);
  if(text&&key.length>=2&&!seen.has(key)){seen.add(key);names.push(text)}
 };
 const base=original.replace(/[\(\[][^)\]]+[)\]]/g,' ').replace(/\s+/g,' ').trim();
 add(base);
 for(const match of original.matchAll(/[\(\[]\s*([^\)\]]+?)\s*[)\]]/g))add(match[1]);
 add(original);
 return names.slice(0,6);
}
function dcardPostRelevant(text,track,artist,albums){
 const source=String(text||'');
 const cardSignal=/歌詞卡|歌詞圖片|歌詞圖|歌詞本|歌詞紙|歌詞海報|歌詞冊|lyrics?\s*card|lyrics?\s*image|lyrics?\s*book|lyric\s*paper|lyric\s*poster|lyric\s*sheet/iu.test(source);
 const lyricLines=source.split(/\r?\n/).map(line=>line.trim()).filter(line=>{
  const hangul=(line.match(/[\uAC00-\uD7AF]/g)||[]).length;
  return hangul>=8&&line.length>=10;
 });
 const lyricSignal=/(?:歌詞|\blyrics?\b)/iu.test(source)&&lyricLines.length>=4;
 if(!cardSignal&&!lyricSignal)return false;
 const folded=norm(source),compact=folded.replace(/\s+/g,'');
 const contains=value=>{
  const key=norm(value),shortKey=key.replace(/\s+/g,'');
  return key.length>=2&&(folded.includes(key)||(shortKey.length>=4&&compact.includes(shortKey)));
 };
 const trackMatches=dcardTrackSearchNames(track).some(contains);
 const artistMatches=artistSearchNames(artist).some(contains);
 const albumMatches=(albums||[]).some(contains);
 // Explicit lyric-card labels are strong enough when the post is clearly by
 // the searched artist or about one of the matched albums; the song name may
 // not appear in a general album unboxing post.
 if(cardSignal&&(artistMatches||albumMatches))return true;
 return lyricSignal&&trackMatches&&(artistMatches||albumMatches);
}
function dcardSearchQueries(track,artist,albums=[]){
 const albumNames=[...new Set((albums||[]).map(value=>String(value||'').trim()).filter(Boolean))].slice(0,4);
 const trackNames=dcardTrackSearchNames(track).slice(0,4);
 const artistNames=artistSearchNames(artist).slice(0,3);
 const queries=[];
 const addQuery=value=>{
  const query=String(value||'').trim();
  if(query&&!queries.includes(query))queries.push(query);
 };
 const cardTerms='(歌詞卡 OR 歌詞本 OR 歌詞紙 OR 歌詞海報 OR 歌詞冊 OR 開箱)';
 const primaryArtist=artistNames[0]||'';
 if(primaryArtist){
  const slug=norm(primaryArtist).replace(/\s+/g,'-');
  if(slug)addQuery('site:dcard.tw/f/'+slug+' "'+primaryArtist+'" '+cardTerms);
  addQuery('site:dcard.tw "'+primaryArtist+'" '+cardTerms);
 }
 if(artistNames[1])addQuery('site:dcard.tw "'+artistNames[1]+'" '+cardTerms);
 albumNames.slice(0,2).forEach(album=>{
  artistNames.slice(0,2).forEach(performer=>{
   addQuery('site:dcard.tw "'+album+'" "'+performer+'" '+cardTerms);
  });
 });
 for(const title of trackNames.slice(0,2)){
  for(const performer of artistNames.slice(0,2)){
   addQuery('site:dcard.tw "'+title+'" "'+performer+'" (歌詞卡 OR 歌詞 OR lyrics)');
  }
 }
 return queries.slice(0,10);
}
function isDcardPostUrl(url){
 if(!url)return false;
 const parts=url.pathname.split('/').filter(Boolean);
 const numericId=value=>!!value&&[...value].every(char=>char>='0'&&char<='9');
 if(parts.length===6&&parts[0]==='f'&&parts[2]==='p'&&numericId(parts[3])&&parts[4]==='b'&&numericId(parts[5])){
  parts.length=4;
  url.pathname='/'+parts.join('/');
 }
 const forumPost=parts.length===4&&parts[0]==='f'&&parts[2]==='p'&&numericId(parts[3]);
 const personaPost=parts.length===3&&parts[0].startsWith('@')&&parts[1]==='post'&&numericId(parts[2]);
 return forumPost||personaPost;
}
function extractDcardPostUrls(raw,base='https://www.dcard.tw'){
 const found=new Map();
 const add=value=>{
  const candidate=String(value||'').replace(/&amp;/gi,'&').trim();
  if(!candidate)return;
  try{
   const url=new URL(candidate,base);
   const host=url.hostname.toLowerCase().replace(/^www\./,'');
   if(host!=='dcard.tw'||!isDcardPostUrl(url))return;
   url.search='';
   url.hash='';
   found.set(url.href,url);
  }catch(_){}
 };
 const source=String(raw||'');
 const doc=new DOMParser().parseFromString(source,'text/html');
 doc.querySelectorAll('a[href]').forEach(anchor=>add(anchor.getAttribute('href')));
 const pattern=/(?:https?:\/\/(?:www\.)?dcard\.tw)?\/f\/[^\s"'<>/?]+\/p\/\d+(?:\/b\/\d+)?\/?/gi;
 for(const match of source.matchAll(pattern))add(match[0]);
 const personaPattern=/(?:https?:\/\/(?:www\.)?dcard\.tw)?\/@[^\s"'<>/?]+\/post\/\d+\/?/gi;
 for(const match of source.matchAll(personaPattern))add(match[0]);
 return[...found.values()];
}
const dcardSearchCache=new Map();
let dcardSearchQueue=Promise.resolve(),dcardSearchLastRequest=0,dcardSearchCooldownUntil=0;
function dcardRetryAfterMs(error){
 const raw=String(error?.retryAfter||'').trim();
 const seconds=Number(raw);
 if(raw&&Number.isFinite(seconds)&&seconds>=0)return Math.max(400,Math.min(12000,seconds*1000));
 const date=Date.parse(raw);
 if(raw&&Number.isFinite(date))return Math.max(400,Math.min(12000,date-Date.now()));
 return 2500;
}
async function dcardSearchFetchText(url,opts={},timeout=22000){
 const task=dcardSearchQueue.then(async()=>{
  const spacing=Math.max(0,800-(Date.now()-dcardSearchLastRequest));
  const cooldown=Math.max(0,dcardSearchCooldownUntil-Date.now());
  const wait=Math.max(spacing,cooldown);
  if(wait)await sleep(wait);
  dcardSearchLastRequest=Date.now();
  try{
   return await fetchText(url,opts,timeout);
  }catch(error){
   if(Number(error?.status)===429||/HTTP 429/.test(String(error?.message||error))){
    dcardSearchCooldownUntil=Math.max(dcardSearchCooldownUntil,Date.now()+dcardRetryAfterMs(error));
   }
   throw error;
  }
 });
 dcardSearchQueue=task.then(()=>undefined,()=>undefined);
 return task;
}
async function dcardSearchIndexedUrls(query,limit=6,artist=''){
 const cacheKey=String(query||'').trim()+'::'+String(limit);
 const cached=dcardSearchCache.get(cacheKey);
 if(cached&&cached.expires>Date.now())return cached.urls.map(value=>new URL(value));
 if(cached)dcardSearchCache.delete(cacheKey);
 const providers=[
  target=>dcardSearchFetchText('https://r.jina.ai/'+target,{headers:{Accept:'text/plain','X-Timeout':'18'}},22000),
  target=>dcardSearchFetchText('https://proxy.cors.dev/'+target,{headers:{Accept:'text/html,application/xhtml+xml'}},14000)
 ];
 let lastError=null;
 for(const fetchSearchPage of providers){
  try{
   const urls=await indexedLyricPageUrls(
    query,'dcard.tw',isDcardPostUrl,limit,fetchSearchPage,
    {
     engines:['https://www.google.com/search?q=','https://www.bing.com/search?q='],
     stopOnRateLimit:true
    }
   );
   if(urls.length){
    dcardSearchCache.set(cacheKey,{urls:urls.map(url=>url.href),expires:Date.now()+6*60*60*1000});
    return urls;
   }
  }catch(error){lastError=error}
 }
 if(lastError)throw lastError;
 dcardSearchCache.set(cacheKey,{urls:[],expires:Date.now()+5*60*1000});
 return[];
}
const estilhacosSearchCache=new Map();
const estilhacosProductPageCache=new Map();
function estilhacosCleanProductAlbum(value){
 return cleanAlbumTitle(String(value||'')
  .replace(/(?:\s*\((?:CD|LP|K7|DVD|VINYL|VINIL|CASSETE|CASSETTE|IMPORTADO|ORIGINAL|REMASTERED|\d{4})\))+\s*$/i,'')
  .replace(/\s+/g,' ').trim());
}
function estilhacosProductTitleMatch(title,artist,albumNames){
 const heading=String(title||'').replace(/\s+/g,' ').trim();
 const separators=[...heading.matchAll(/\s+[-–—]\s+/g)];
 let best=null;
 for(const separator of separators){
  const pageArtist=heading.slice(0,separator.index).trim();
  let pageAlbum=heading.slice(separator.index+separator[0].length).trim();
  pageAlbum=pageAlbum.replace(/\s*[|–—-]\s*Estilhaços Discos.*$/i,'').trim();
  const artistScore=artistNameMatchScore(pageArtist,artist);
  if(artistScore<85)continue;
  for(const wantedAlbum of albumNames){
   const cleanPageAlbum=estilhacosCleanProductAlbum(pageAlbum);
   const albumScore=artistTextSimilarity(cleanPageAlbum,wantedAlbum);
   if(albumScore<84)continue;
   const score=artistScore+albumScore;
   if(!best||score>best.score)best={artist:pageArtist,album:cleanPageAlbum,artistScore,albumScore,score};
  }
 }
 return best;
}
function estilhacosProductArtistMatch(title,artist){
 const heading=String(title||'').replace(/\s+/g,' ').trim();
 const separators=[...heading.matchAll(/\s+[-–—]\s+/g)];
 for(const separator of separators){
  const pageArtist=heading.slice(0,separator.index).trim();
  let pageAlbum=heading.slice(separator.index+separator[0].length).trim();
  pageAlbum=pageAlbum.replace(/\s*[|–—-]\s*Estilhaços Discos.*$/i,'').trim();
  const artistScore=artistNameMatchScore(pageArtist,artist);
  if(artistScore>=95){
   return{artist:pageArtist,album:estilhacosCleanProductAlbum(pageAlbum),artistScore,albumScore:0,score:artistScore,artistOnly:true};
  }
 }
 return null;
}
function estilhacosProductImages(raw,doc,pageUrl){
 const found=new Map();
 const add=(value,priority=1)=>{
  const candidate=String(value||'').replace(/&amp;/gi,'&').trim();
  if(!candidate||/^(?:data:|blob:)/i.test(candidate))return;
  try{
   const url=new URL(candidate,pageUrl);
   if(!/^https?:$/.test(url.protocol))return;
   const host=url.hostname.toLowerCase().replace(/^www\./,'');
   if(host!=='estilhacosdiscos.com.br'&&!/^i[0-2]\.wp\.com$/.test(host))return;
   if(!/\.(?:jpe?g|png|webp)(?:$|\?)/i.test(url.pathname+url.search))return;
   if(/(?:logo|payment|bandeira|placeholder|loader|banner|cookie)/i.test(url.pathname))return;
   url.protocol='https:';
   url.hash='';
   url.pathname=url.pathname.replace(/-\d{2,4}x\d{2,4}(?=\.(?:jpe?g|png|webp)$)/i,'');
   const key=url.href,old=found.get(key);
   if(!old||priority>old.priority)found.set(key,{url:key,priority});
  }catch(_){}
 };
 const gallery=doc.querySelector(
  '.wcgs-woocommerce-product-gallery, .woocommerce-product-gallery, .product .images, .woocommerce-product-gallery__wrapper'
 );
 if(gallery){
  if(gallery.hasAttribute('data-image'))add(gallery.getAttribute('data-image'),8);
  gallery.querySelectorAll('[data-image]').forEach(node=>add(node.getAttribute('data-image'),8));
  gallery.querySelectorAll('img').forEach(img=>{
   add(img.getAttribute('data-large_image'),8);
   add(img.getAttribute('data-image'),8);
   add(img.getAttribute('data-src'),7);
   add(img.getAttribute('data-lazy-src'),7);
   const srcset=img.getAttribute('data-srcset')||img.getAttribute('srcset')||'';
   const choices=srcset.split(',').map(part=>{
    const bits=part.trim().split(/\s+/);
    return{url:bits[0],size:parseFloat(bits[1])||0};
   }).filter(item=>item.url).sort((a,b)=>b.size-a.size);
   if(choices[0])add(choices[0].url,6);
   add(img.getAttribute('src'),4);
  });
  gallery.querySelectorAll('a[href]').forEach(anchor=>{
   add(anchor.getAttribute('href'),anchor.matches('.wcgs-slider-lightbox')?8:6);
  });
 }
 if(!found.size){
  const og=doc.querySelector('meta[property="og:image"], meta[name="twitter:image"]');
  add(og?.getAttribute('content'),5);
  const image=doc.querySelector('img.wp-post-image, img.attachment-woocommerce_single, .product-image img');
  add(image?.getAttribute('data-large_image'),7);
  add(image?.getAttribute('data-src'),6);
  add(image?.getAttribute('src'),4);
 }
 return[...found.values()].sort((a,b)=>b.priority-a.priority).slice(0,6).map(item=>item.url);
}
async function estilhacosFetchProductPage(url){
 const cached=estilhacosProductPageCache.get(url);
 if(cached&&cached.expires>Date.now())return cached.html;
 if(cached)estilhacosProductPageCache.delete(url);
 const attempts=[
  'https://proxy.cors.dev/'+url,
  url
 ];
 let lastError=null;
 for(const target of attempts){
  try{
   const html=await fetchText(target,{headers:{Accept:'text/html,application/xhtml+xml'}},16000);
   if(!html||html.length<500)throw new Error('Product page returned incomplete HTML.');
   estilhacosProductPageCache.set(url,{html,expires:Date.now()+12*60*60*1000});
   return html;
  }catch(error){lastError=error}
 }
 throw lastError||new Error('Could not read Estilhaços Discos product page.');
}
async function findEstilhacosAlbumArtwork(artist,albums=[]){
 const albumNames=[...new Map((albums||[]).map(item=>String(item?.album||item?.title||item||'').trim()).filter(Boolean).map(value=>[norm(value),value])).values()].slice(0,3);
 if(!artist)return{items:[],checked:0,matchedProducts:0,queryCount:0,error:null};
 const cacheKey=norm(artist)+'::'+albumNames.map(norm).join('|');
 const cached=estilhacosSearchCache.get(cacheKey);
 if(cached&&cached.expires>Date.now())return{...cached.result,items:[...cached.result.items]};
 const candidates=new Map();
 let queryCount=0,lastSearchError=null;
 queryCount++;
 try{
  const urls=await estilhacosSearchProductUrls(artist,12);
  urls.forEach(url=>candidates.set(url.href,url));
 }catch(error){lastSearchError=error}
 for(const album of albumNames){
  queryCount++;
  const query='site:estilhacosdiscos.com.br/produto "'+album+'" "'+artist+'"';
  try{
   const urls=await indexedLyricPageUrls(
    query,'estilhacosdiscos.com.br',
    url=>/^\/produto\/[^/]+\/?$/i.test(url.pathname),
    6,
    target=>fetchText('https://proxy.cors.dev/'+target,{headers:{Accept:'application/rss+xml,application/xml,text/html;q=0.9,*/*;q=0.8'}},16000),
    {engines:['https://www.bing.com/search?format=rss&q=']}
   );
   urls.forEach(url=>candidates.set(url.href,url));
  }catch(error){lastSearchError=error}
 }
 queryCount++;
 try{
  const query='site:estilhacosdiscos.com.br/produto "'+artist+'"';
  const urls=await indexedLyricPageUrls(
   query,'estilhacosdiscos.com.br',
   url=>/^\/produto\/[^/]+\/?$/i.test(url.pathname),
   8,
   target=>fetchText('https://proxy.cors.dev/'+target,{headers:{Accept:'application/rss+xml,application/xml,text/html;q=0.9,*/*;q=0.8'}},16000),
   {engines:['https://www.bing.com/search?format=rss&q=']}
  );
  urls.forEach(url=>candidates.set(url.href,url));
 }catch(error){lastSearchError=error}
 const items=[],seenImages=new Set();
 let checked=0,matchedProducts=0,lastPageError=null;
 for(const candidate of [...candidates.values()].slice(0,12)){
  try{
   const html=await estilhacosFetchProductPage(candidate.href);
   checked++;
   const doc=new DOMParser().parseFromString(html,'text/html');
   const heading=String(
    doc.querySelector('.product_title')?.textContent||
    doc.querySelector('h1')?.textContent||
    doc.querySelector('meta[property="og:title"]')?.getAttribute('content')||
    doc.querySelector('title')?.textContent||''
   ).replace(/\s+/g,' ').trim();
   const match=estilhacosProductTitleMatch(heading,artist,albumNames)||estilhacosProductArtistMatch(heading,artist);
   if(!match)continue;
   matchedProducts++;
   const galleryImages=estilhacosProductImages(html,doc,candidate.href);
   if(!galleryImages.length)continue;
   const summary=doc.querySelector('.summary.entry-summary, .summary, .woocommerce-product-details__short-description');
   const summaryLines=summary?[...summary.querySelectorAll('p, li')].map(node=>node.textContent.trim()).filter(Boolean):[];
   const summaryText=descriptionToText(summaryLines.length?summaryLines.join('\n'):summary?.textContent||'');
   const label=(summaryText.match(/(?:selo|label)\s*:\s*([^\n]+?)(?=\s+(?:primeira\s+prensagem|capa|produto|\d+\s+em\s+estoque)\b|$)/i)||[])[1]?.trim()||'';
   const year=(heading.match(/\b(?:19|20)\d{2}\b/)||[])[0]||'';
   const format=(heading.match(/\((?:CD|LP|K7|DVD|Vinyl|Vinil|Cassete|Cassette)\)/i)||[])[0]?.replace(/[()]/g,'')||'';
   galleryImages.forEach((imageUrl,index)=>{
    if(seenImages.has(imageUrl))return;
    seenImages.add(imageUrl);
    items.push({
     key:'estilhacos:'+candidate.href+':'+index,
     url:imageUrl,thumb:imageUrl,
     title:match.artist+' – '+match.album,
     album:match.album,year,label,
     sub:['Estilhaços Discos',format,year,label].filter(Boolean).join(' · '),
     page:candidate.href,source:'Estilhaços Discos',imageAlt:match.artist+' – '+match.album+' album artwork'
    });
   });
  }catch(error){lastPageError=error}
 }
 const result={items,checked,matchedProducts,queryCount,error:!candidates.size?(lastSearchError||null):(!items.length&&lastPageError?lastPageError:null)};
 estilhacosSearchCache.set(cacheKey,{result,expires:Date.now()+6*60*60*1000});
 return result;
}
async function fetchDcardPostPage(url){
 const postId=String(url||'').match(/\/p\/(\d+)/i)?.[1]||String(url||'').match(/\/post\/(\d+)/i)?.[1]||'';
 const apiAttempts=postId?[
  {name:'Dcard public post API',url:'https://www.dcard.tw/service/api/v2/posts/'+postId,opts:{headers:{Accept:'application/json'}},timeout:10000},
  {name:'Dcard public post API proxy',url:'https://proxy.cors.dev/https://www.dcard.tw/service/api/v2/posts/'+postId,opts:{headers:{Accept:'application/json'}},timeout:14000},
  {name:'Dcard legacy post API',url:'https://www.dcard.tw/v2/posts/'+postId,opts:{headers:{Accept:'application/json'}},timeout:10000},
  {name:'Dcard legacy post API proxy',url:'https://proxy.cors.dev/https://www.dcard.tw/v2/posts/'+postId,opts:{headers:{Accept:'application/json'}},timeout:14000}
 ]:[];
 const attempts=[
  ...apiAttempts,
  {name:'Reader browser HTML',url:'https://r.jina.ai/'+url,opts:{headers:{Accept:'text/html','X-Respond-With':'html','X-Engine':'browser','X-No-Cache':'true','X-Timeout':'20'}},timeout:24000},
  {name:'Reader browser Markdown',url:'https://r.jina.ai/'+url,opts:{headers:{Accept:'text/plain','X-Respond-With':'markdown','X-Engine':'browser','X-No-Cache':'true','X-Timeout':'20'}},timeout:24000},
  {name:'direct',url,opts:{headers:{Accept:'text/html,application/xhtml+xml'}},timeout:8000},
  {name:'CORS proxy',url:'https://proxy.cors.dev/'+url,opts:{headers:{Accept:'text/html,application/xhtml+xml'}},timeout:12000}
 ];
 let lastError=null;
 for(const attempt of attempts){
  try{
   const body=await fetchText(attempt.url,attempt.opts,attempt.timeout);
   if(!body||body.trim().length<80)continue;
   const meta=dcardPageMetadata(body);
   const images=extractDcardImageUrls(body,new DOMParser().parseFromString(String(body),'text/html'));
   if(images.length)return{body,title:meta.title,text:meta.text,images};
   if(!lastError)lastError=new Error(attempt.name+': page returned no Dcard image assets');
  }catch(error){lastError=error}
 }
 throw lastError||new Error('No readable public post page was returned.');
}
async function dcardSearchLyricCards(track,artist,albums=[]){
 const albumNames=[...new Set((albums||[]).map(value=>String(value||'').trim()).filter(Boolean))].slice(0,4);
 const queries=dcardSearchQueries(track,artist,albumNames).slice(0,3);
 const candidates=new Map();
 let searchFailures=0,lastSearchError=null,searchCount=0;
 for(const query of queries){
  searchCount++;
  try{
   const urls=await dcardSearchIndexedUrls(query,8,artist);
   urls.forEach(url=>candidates.set(url.href,url));
  }catch(error){searchFailures++;lastSearchError=error}
  if(candidates.size>=16)break;
 }
 const items=[],seenImages=new Set();
 let matchedPosts=0,readablePosts=0,fetchFailures=0;
 for(const candidate of [...candidates.values()].slice(0,16)){
  try{
   const page=await fetchDcardPostPage(candidate.href);
   readablePosts++;
   const combined=page.title+'\n'+page.text;
   if(!dcardPostRelevant(combined,track,artist,albumNames))continue;
   matchedPosts++;
   const rankedImages=page.images
    .map((url,index)=>({url,index,score:/\/(?:1280|original)\.(?:webp|jpe?g|png)$/i.test(url)?3:/\/(?:1200|1024|960)\./i.test(url)?2:1}))
    .sort((a,b)=>b.score-a.score||a.index-b.index);
   for(const entry of rankedImages.slice(0,8)){
    const imageUrl=entry.url;
    if(seenImages.has(imageUrl))continue;
    seenImages.add(imageUrl);
    const imageId=(imageUrl.match(/\/images\/([^/]+)\//i)||[])[1]||imageUrl;
    items.push({
     key:'dcard:'+candidate.href+':'+imageId,
     url:imageUrl,
     thumb:imageUrl,
     title:page.title||track+' — '+artist,
     album:albumNames[0]||'',
     sub:'Dcard lyric-card image',
     page:candidate.href,
     source:'Dcard',
     booklet:true
    });
   }
  }catch(_){fetchFailures++}
 }
 const error=!candidates.size&&queries.length>0&&searchFailures===queries.length?lastSearchError:null;
 return{items,checked:candidates.size,readablePosts,matchedPosts,fetchFailures,queryCount:searchCount,error};
}

const discogsPageCache=new Map();
let discogsRequestQueue=Promise.resolve(),discogsLastRequestAt=0,discogsRetryAfterAt=0;
function discogsRetryAfterMs(error){
 const value=String(error?.retryAfter||'').trim();
 if(!value)return 0;
 const seconds=Number(value);
 if(Number.isFinite(seconds)&&seconds>=0)return Math.min(seconds*1000,120000);
 const date=Date.parse(value);
 return Number.isFinite(date)?Math.max(0,Math.min(date-Date.now(),120000)):0;
}
async function discogsWaitForRequest(){
 const wait=Math.max(0,1500-(Date.now()-discogsLastRequestAt),discogsRetryAfterAt-Date.now());
 if(wait>0)await sleep(wait);
 discogsLastRequestAt=Date.now();
}
function discogsStripExternalResources(raw){
 return String(raw||'')
  .replace(/<link\b[^>]*>/gi,'')
  .replace(/<script\b(?=[^>]*\bsrc\s*=)[^>]*>[\s\S]*?<\/script\s*>/gi,'')
  .replace(/<style\b[^>]*>[\s\S]*?<\/style\s*>/gi,'')
  .replace(/<iframe\b[\s\S]*?<\/iframe\s*>/gi,'')
  .replace(/<base\b[^>]*>/gi,'')
  .replace(/<meta\b(?=[^>]*http-equiv\s*=\s*["']?refresh\b)[^>]*>/gi,'');
}
async function discogsFetchHtml(url){
 const cached=discogsPageCache.get(url);
 if(cached&&cached.expires>Date.now())return cached.html;
 if(cached)discogsPageCache.delete(url);
 const task=discogsRequestQueue.then(async()=>{
  await discogsWaitForRequest();
  const attempts=[
   {name:'Jina Reader HTML',url:'https://r.jina.ai/'+url,opts:{headers:{Accept:'text/html','X-Respond-With':'html','X-Timeout':'15'}},timeout:18000},
   {name:'CORS proxy',url:'https://proxy.cors.dev/'+url,opts:{headers:{Accept:'text/html,application/xhtml+xml'}},timeout:16000},
   {name:'Jina Reader Markdown',url:'https://r.jina.ai/'+url,opts:{headers:{Accept:'text/plain','X-Respond-With':'markdown','X-Timeout':'15'}},timeout:18000}
  ];
  const failures=[];
  for(const attempt of attempts){
   try{
    const response=await fetchText(attempt.url,attempt.opts,attempt.timeout);
    if(!response||response.length<100)throw new Error('The page returned incomplete HTML/text.');
    if(/<title>\s*just a moment(?:\.\.\.)?\s*<\/title>|cf-browser-verification/i.test(response))throw new Error('Discogs returned an anti-bot challenge.');
    const html=discogsStripExternalResources(response);
    discogsPageCache.set(url,{html,expires:Date.now()+6*60*60*1000});
    return html;
   }catch(error){
    if(error?.name==='AbortError'||error?.message==='Search stopped')throw error;
    if(Number(error?.status)===429){
     const cooldown=discogsRetryAfterMs(error)||15000;
     discogsRetryAfterAt=Math.max(discogsRetryAfterAt,Date.now()+cooldown);
    }
    failures.push(attempt.name+': '+(error?.message||String(error)));
   }
  }
  throw new Error('Could not load Discogs HTML/text. '+(failures.join(' | ').slice(0,520)||'All routes failed.'));
 });
 discogsRequestQueue=task.then(()=>undefined,()=>undefined);
 return task;
}
function discogsSearchResultUrls(raw,type){
 const found=new Map();
 const add=value=>{
  try{
   const url=new URL(String(value||''),'https://www.discogs.com');
   if(!/(?:^|\.)discogs\.com$/i.test(url.hostname))return;
   const match=url.pathname.match(/^\/(master|release)\/(\d+)(?:[-/]|$)/i);
   if(!match||match[1].toLowerCase()!==type)return;
   url.search='';url.hash='';
   if(!found.has(url.href))found.set(url.href,url.href);
  }catch(_){}
 };
 const source=String(raw||'').replace(/\\u002f/gi,'/').replace(/\\\//g,'/');
 const doc=new DOMParser().parseFromString(source,'text/html');
 doc.querySelectorAll('a[href]').forEach(anchor=>add(anchor.getAttribute('href')));
 const absolute=/https?:\/\/(?:www\.)?discogs\.com\/(?:master|release)\/\d+(?:-[^\s"'<>)}\]]*)?/gi;
 for(const match of source.matchAll(absolute))add(match[0].replace(/[.,;]+$/,''));
 const relative=/\/(?:master|release)\/\d+(?:-[^\s"'<>)}\]]*)?/gi;
 for(const match of source.matchAll(relative))add(match[0].replace(/[.,;]+$/,''));
 return [...found.values()];
}
function discogsStructuredAlbum(doc){
 const albums=[];
 const visit=value=>{
  if(Array.isArray(value)){value.forEach(visit);return}
  if(!value||typeof value!=='object')return;
  const types=Array.isArray(value['@type'])?value['@type']:[value['@type']];
  if(types.some(type=>String(type||'').toLowerCase()==='musicalbum'))albums.push(value);
  if(value['@graph'])visit(value['@graph']);
  if(value.itemListElement)visit(value.itemListElement);
 };
 doc.querySelectorAll('script[type="application/ld+json"]').forEach(script=>{
  try{visit(JSON.parse(script.textContent||''))}catch(_){}
 });
 return albums.find(item=>item.name)||albums[0]||null;
}
function discogsPageTracklist(doc){
 const titles=[],seen=new Set();
 const rows=[...doc.querySelectorAll(
  'tr[data-track-position], table[class*="tracklist"] tr, #tracklist tr, [data-track-position]'
 )];
 rows.forEach(row=>{
  const cell=row.matches('td[class*="trackTitle"]')
   ?row
   :row.querySelector('td[class*="trackTitle"], td:nth-child(3)');
  const title=String(cell?.textContent||'').replace(/\s+/g,' ').trim();
  const key=norm(title);
  if(title&&key&&!seen.has(key)){seen.add(key);titles.push(title)}
 });
 return titles;
}

function discogsReaderTracklist(raw){
 const text=descriptionToText(String(raw||''));
 if(!text)return[];
 const lines=text.split(/\r?\n/).map(line=>line.replace(/^\s*(?:[-*]\s*)?/,'').trim());
 const clean=line=>String(line||'').replace(/^\s*\\+/,'').replace(/^#{1,6}\s*/,'').trim();
 const start=lines.findIndex(line=>/^tracklist\s*$/i.test(clean(line)));
 if(start<0)return[];
 const out=[],seen=new Set();
 const footer=/^(?:companies|credits|notes|barcode|other versions|versions|release notes|external links|videos|have|want|marketplace|reviews|ratings|identifiers|format|released|genre|style|community|statistics)$/i;
 for(let i=start+1;i<lines.length;i++){
  const original=lines[i],line=clean(original);
  if(!line)continue;
  if(/^#{1,3}\s+/.test(original)||footer.test(line))break;
  if(/^!\s*[\[(]/.test(line)||/^(?:https?:\/\/|www\.)/i.test(line))continue;
  const title=line.replace(/^\[[^\]]+\]\([^)]*\)\s*/,'')
   .replace(/^(?:[A-Z]\d{1,2}(?:[-.]\d+)?|\d{1,2}(?:[-.]\d+)?)\s*[.)-]?\s+/i,'')
   .replace(/\s+\d{1,2}:\d{2}(?:\s+\d{1,2}:\d{2})?$/,'').trim();
  const key=norm(title);
  if(title&&key&&!seen.has(key)){seen.add(key);out.push(title)}
 }
 return out;
}

function discogsTracklistMatches(tracklist,track){
 const wanted=norm(track);
 if(!wanted)return false;
 return(tracklist||[]).some(value=>{
  if(titleEquivalent(value,track))return true;
  const candidate=norm(value);
  if(!candidate.startsWith(wanted+' '))return false;
  const suffix=candidate.slice(wanted.length).trim();
  return /^(?:feat|ft|featuring)\b/.test(suffix);
 });
}
function discogsCleanArtistCreditPart(value){return String(value||'').replace(/\s+/g,' ').trim().replace(/\s*\*\s*$/,'').replace(/\s+\(\d+\)\s*$/,'').trim()}
function discogsArtistCreditMatchScore(credit,artist){
 const values=Array.isArray(credit)?credit:[credit];let score=0;
 values.forEach(value=>{
  const full=discogsCleanArtistCreditPart(value);if(!full)return;
  score=Math.max(score,artistSameNameScore(full,artist));
  const parts=full.split(/,\s+/).map(discogsCleanArtistCreditPart).filter(Boolean);
  if(parts.length>1)parts.forEach(part=>score=Math.max(score,artistSameNameScore(part,artist)));
 });return score;
}
function discogsMetadataArtistMatchScore(metadata,artist){
 return discogsArtistCreditMatchScore([...(Array.isArray(metadata?.artists)?metadata.artists:[]),metadata?.artist,metadata?.headingArtist],artist);
}
function discogsHeadingArtistAndAlbum(heading,artist,requestedAlbum,tracklist,track){
 const source=String(heading||'').replace(/\s+/g,' ').trim(),separators=[' - ',' – ',' — '],candidates=[];
 separators.forEach(separator=>{
  let from=0,index=-1;
  while((index=source.indexOf(separator,from))>=0){
   const artistPart=source.slice(0,index).trim(),albumPart=source.slice(index+separator.length).trim();
   if(artistPart&&albumPart){
    const artistScore=discogsArtistCreditMatchScore(artistPart,artist),albumExact=titleEquivalent(albumPart,requestedAlbum);
    const candidateTitle=titleIdentityParts(albumPart),requestedTitle=titleIdentityParts(requestedAlbum);
    const qualifierCompatible=candidateTitle.qualifier===requestedTitle.qualifier;
    const albumScore=albumExact?100:qualifierCompatible?artistTextSimilarity(albumPart,requestedAlbum):0;
    const trackMatch=discogsTracklistMatches(tracklist,track);
    candidates.push({artist:artistPart,album:albumPart,artistScore,albumScore,albumExact,trackMatch});
   }
   from=index+separator.length;
  }
 });
 candidates.sort((a,b)=>Number(b.albumExact)-Number(a.albumExact)||b.albumScore-a.albumScore||Number(b.trackMatch)-Number(a.trackMatch)||b.artistScore-a.artistScore);
 return candidates.find(item=>item.artistScore>=95)||null;
}
function discogsPageMetadata(raw,requestedArtist='',requestedAlbum='',track=''){
 const source=String(raw||'');
 const doc=new DOMParser().parseFromString(source,'text/html');
 const structured=discogsStructuredAlbum(doc)||{};
 const headingNode=doc.querySelector('main h1, h1');
 const readerText=descriptionToText(source);
 const readerLines=readerText.split(/\r?\n/).map(line=>line.replace(/^\s*\\?#{1,6}\s*/,'').replace(/^\s*\\+/,'').trim()).filter(Boolean);
 const htmlTracklist=discogsPageTracklist(doc);
 const tracklist=htmlTracklist.length?htmlTracklist:discogsReaderTracklist(source);
 const heading=String(headingNode?.textContent||readerLines.slice(0,24).find(line=>
  discogsHeadingArtistAndAlbum(line,requestedArtist,requestedAlbum,tracklist,track)
 )||'').replace(/\s+/g,' ').trim();
 const headingParts=discogsHeadingArtistAndAlbum(heading,requestedArtist,requestedAlbum,tracklist,track);
 const linkedArtists=[...new Set(
  [...doc.querySelectorAll('a[href*="/artist/"], [itemprop="byArtist"] a, [data-testid*="artist"] a')]
   .map(anchor=>String(anchor.textContent||'').replace(/\s+/g,' ').trim())
   .filter(Boolean)
 )];
 const artistNames=[],artistKeys=new Set();
 const addArtist=value=>{
  const name=String(value||'').replace(/\s+/g,' ').trim(),key=norm(name);
  if(name&&key&&!artistKeys.has(key)){artistKeys.add(key);artistNames.push(name)}
 };
 const addStructuredArtist=value=>{
  if(Array.isArray(value)){value.forEach(addStructuredArtist);return}
  if(typeof value==='string'){addArtist(value);return}
  if(!value||typeof value!=='object')return;
  if(value.name)addArtist(value.name);
  else if(value['@id']&&value['@id']!==value.url)addArtist(value['@id']);
 };
 [structured.byArtist,structured.artist,structured.author].forEach(addStructuredArtist);
 linkedArtists.forEach(addArtist);
 // Some pages render a two-part artist credit as two adjacent links.
 for(let i=0;i<linkedArtists.length-1;i++){
  addArtist(linkedArtists[i]+' & '+linkedArtists[i+1]);
 }
 if(headingParts?.artist)addArtist(headingParts.artist);
 [
  'meta[name="author"]',
  'meta[property="music:musician"]',
  'meta[property="og:audio:artist"]',
  'meta[name="twitter:creator"]',
  'meta[itemprop="byArtist"]'
 ].forEach(selector=>{
  const value=doc.querySelector(selector)?.getAttribute('content');
  if(value)addArtist(value);
 });
 doc.querySelectorAll('[itemprop="byArtist"], [data-testid*="artist"], [class*="artist"] a').forEach(node=>{
  const value=String(node.textContent||'').replace(/\s+/g,' ').trim();
  if(value)addArtist(value);
 });
 // When Discogs exposes a credit in page text but omits its link/structured field, use exact artist tokens.
 const bodyText=norm(doc.body?.textContent||'');
 const bodyTokens=new Set(bodyText.split(/\s+/).filter(Boolean));
 const hasRequestedArtist=artistNames.some(name=>discogsArtistCreditMatchScore(name,requestedArtist)>=95);
 if(!hasRequestedArtist&&bodyText){
  const bodyMention=artistSearchNames(requestedArtist).find(name=>{
   const key=norm(name);
   if(!key)return false;
   if((' '+bodyText+' ').includes(' '+key+' '))return true;
   const tokens=artistCoreTokens(key);
   return tokens.length>=2&&tokens.every(token=>bodyTokens.has(token));
  });
  if(bodyMention)addArtist(bodyMention);
 }
 const artist=artistNames.join(' & ');
 const openGraphTitle=String(
  doc.querySelector('meta[property="og:title"]')?.getAttribute('content')||
  doc.querySelector('meta[name="twitter:title"]')?.getAttribute('content')||
  doc.querySelector('title')?.textContent||''
 ).replace(/\s+[|–—-]\s+Discogs.*$/i,'').trim();
 const headingAlbum=headingParts?.album||
  (heading&&!artist?heading:'');
 const album=cleanAlbumTitle(String(
  structured.name||
  (headingAlbum&&norm(headingAlbum)!==norm(artist)?headingAlbum:'')||
  openGraphTitle||
  headingAlbum||''
 ).replace(/\s+[|–—-]\s+Discogs.*$/i,''));
 const date=String(structured.datePublished||doc.querySelector('time[datetime]')?.getAttribute('datetime')||'');
 const label=String(doc.querySelector('a[href*="/label/"]')?.textContent||'').replace(/\s+/g,' ').trim();
 return{doc,raw:source,heading,headingArtist:headingParts?.artist||'',headingAlbum,album,artist,artists:artistNames,tracklist,year:date.slice(0,4),label};
}
function discogsImageUrl(value){
 let candidate=String(value||'').replace(/&amp;/gi,'&').replace(/\\u002f/gi,'/').replace(/\\\//g,'/').trim();
 if(candidate.startsWith('//'))candidate='https:'+candidate;
 try{
  const url=new URL(candidate);
  if(url.hostname.toLowerCase()!=='i.discogs.com')return'';
  if(!/\.(?:jpe?g|png|webp)(?:$|\?)/i.test(url.pathname+url.search))return'';
  if(/(?:logo|avatar|placeholder|loader|banner|payment)/i.test(url.pathname))return'';
  url.protocol='https:';
  url.hash='';
  // Keep Discogs CDN transform paths intact; rewriting them can invalidate image URLs.
  return url.href;
 }catch(_){return''}
}
function discogsPageImages(metadata,pageUrl){
 const found=new Map();
 const add=(raw,priority=1)=>{
  const imageUrl=discogsImageUrl(raw);
  if(!imageUrl)return;
  let parsed;
  try{parsed=new URL(imageUrl)}catch(_){return}
  const key=parsed.pathname.split('/').filter(Boolean).pop()||imageUrl;
  const previous=found.get(key);
  if(!previous||priority>previous.priority)found.set(key,{url:imageUrl,priority});
 };
 const collectValue=value=>{
  if(Array.isArray(value)){value.forEach(collectValue);return}
  if(typeof value==='string'){add(value,7);return}
  if(value&&typeof value==='object')add(value.url||value.contentUrl||value['@id'],7);
 };
 const rawSource=String(metadata.raw||'').replace(/\\u002f/gi,'/').replace(/\\\//g,'/');
 for(const match of rawSource.matchAll(/https?:\/\/i\.discogs\.com\/[^\s"'<>)}\]]+/gi)){
  add(match[0].replace(/[.,;]+$/,''),5);
 }
 const structured=discogsStructuredAlbum(metadata.doc);
 if(structured?.image)collectValue(structured.image);
 ['meta[property="og:image"]','meta[name="twitter:image"]','meta[itemprop="image"]'].forEach(selector=>{
  const image=metadata.doc.querySelector(selector)?.getAttribute('content');
  if(image)add(image,6);
 });
 metadata.doc.querySelectorAll('main article header img, main article img, #versions img, #release-tracklist img').forEach(img=>{
  ['src','data-src','data-lazy-src','data-original','data-image','data-image-url'].forEach(attribute=>{
   add(img.getAttribute(attribute),attribute==='src'?4:3);
  });
  const srcset=img.getAttribute('srcset')||img.getAttribute('data-srcset')||'';
  srcset.split(',').forEach(part=>add(part.trim().split(/\s+/)[0],5));
 });
 if(!found.size){
  metadata.doc.querySelectorAll('img,source').forEach(img=>{
   ['src','data-src','data-lazy-src','data-original','data-image','data-image-url'].forEach(attribute=>add(img.getAttribute(attribute),2));
   const srcset=img.getAttribute('srcset')||img.getAttribute('data-srcset')||'';
   srcset.split(',').forEach(part=>add(part.trim().split(/\s+/)[0],1));
  });
 }
 return[...found.values()].sort((a,b)=>b.priority-a.priority).slice(0,8).map(item=>item.url);
}
async function discogsIndexedSearchUrls(artist,title,type){
 if(typeof indexedLyricPageUrls!=='function')return[];
 const needle=String(title||'').trim();
 if(!needle)return[];
 const query='site:discogs.com/'+type+' "'+needle+'" "'+artist+'"';
 const fetchSearchPage=target=>fetchFirstSuccessfulText([
  {name:'CORS proxy',url:'https://proxy.cors.dev/'+target,opts:{headers:{Accept:'text/html,application/xhtml+xml'}},timeout:12000},
  {name:'Reader',url:'https://r.jina.ai/'+target,opts:{headers:{Accept:'text/plain','X-Timeout':'15'}},timeout:18000}
 ],100,'Discogs indexed search page was not readable.');
 return indexedLyricPageUrls(query,'discogs.com',
  url=>new RegExp('^/'+type+'/\\d+(?:[-/]|$)','i').test(url.pathname),
  10,fetchSearchPage,
  {engines:['https://www.google.com/search?q=','https://www.bing.com/search?q=']}
 );
}
async function findDiscogsAlbumArtwork(artist,albums=[],track=''){
 const discogsIndexedQueries=new Set();
 const albumNames=[],seenNames=new Set();
 (albums||[]).forEach(item=>{
  const source=typeof item==='string'?{album:item}:(item||{});
  const album=cleanAlbumTitle(String(source.album||source.title||'').trim());
  const key=norm(album);
  if(!album||!key||seenNames.has(key)||!isUsableAlbumTitle(album,'',true)||isCompilationArtworkTarget(source))return;
  if(source.primaryType&&!/^(album|ep|single)$/i.test(source.primaryType))return;
  const metadataOnly=/album metadata|lrclib album fallback/i.test(String(source.source||''));
  if(metadataOnly&&artistNameMatchScore(album,artist)>=95)return;
  seenNames.add(key);albumNames.push(album);
 });
 const trackTitle=cleanAlbumTitle(String(track||'').trim());
 if(isUsableAlbumTitle(trackTitle,'',true)&&!albumNames.some(name=>norm(name)===norm(trackTitle)))albumNames.push(trackTitle);
 const names=albumNames.slice(0,6);
 if(!artist||!names.length)return{
  items:[],checked:0,matchedAlbums:0,queryCount:0,candidates:0,
  artistMatches:0,tracklists:0,tracklistMatches:0,imagePages:0,artistRejected:0,titleRejected:0
 };
 const cacheKey=norm(artist)+'::'+names.map(norm).join('|');
 const cached=discogsPageCache.get('result:'+cacheKey);
 if(cached&&cached.expires>Date.now())return{...cached.result,items:[...cached.result.items]};
 const items=[],seenImages=new Set(),checkedPages=new Set();
 let checked=0,matchedAlbums=0,queryCount=0,lastError=null;
 let candidatesFound=0,artistMatches=0,tracklists=0,tracklistMatches=0,imagePages=0,artistRejected=0,titleRejected=0;
 for(const album of names){
  let matchedThisAlbum=false;
  for(const type of ['master','release']){
   queryCount++;
   const searchUrl=new URL('https://www.discogs.com/search/');
   searchUrl.searchParams.set('q',artist+' '+album);
   searchUrl.searchParams.set('type',type);
   let candidates=[];
   try{
    const searchHtml=await discogsFetchHtml(searchUrl.href);
    candidates=discogsSearchResultUrls(searchHtml,type).slice(0,10);
   }catch(error){lastError=error}
   if(!candidates.length){
    const indexTitle=track||album;
    const fallbackKey=type+'|'+norm(indexTitle);
    if(indexTitle&&!discogsIndexedQueries.has(fallbackKey)){
     discogsIndexedQueries.add(fallbackKey);
     const indexed=await discogsIndexedSearchUrls(artist,indexTitle,type).catch(error=>{lastError=error;return[]});
     candidates=indexed.map(url=>url.href).slice(0,10);
    }
   }
   candidatesFound+=candidates.length;
   for(const pageUrl of candidates){
    if(checkedPages.has(pageUrl))continue;
    checkedPages.add(pageUrl);
    checked++;
    try{
     const raw=await discogsFetchHtml(pageUrl);
     const metadata=discogsPageMetadata(raw,artist,album,track);
     const artistScore=discogsMetadataArtistMatchScore(metadata,artist);
     const albumScore=artistTextSimilarity(metadata.album,album);
     const tracklistMatch=discogsTracklistMatches(metadata.tracklist,track);
     if(metadata.tracklist.length)tracklists++;
     if(artistScore>=82)artistMatches++;
     if(tracklistMatch)tracklistMatches++;
     if(artistScore<82){artistRejected++;continue}
     const albumParts=titleIdentityParts(metadata.album),requestedParts=titleIdentityParts(album);
     const albumTitleMatch=albumParts.qualifier===requestedParts.qualifier&&albumScore>=84&&isUsableAlbumTitle(metadata.album,'',true);
     if(!tracklistMatch&&!albumTitleMatch){titleRejected++;continue}
     if(isCompilationArtworkTarget({album:metadata.album})){titleRejected++;continue}
     const displayAlbum=isUsableAlbumTitle(metadata.album,'',true)?metadata.album:album;
     const images=discogsPageImages(metadata,pageUrl);
     if(!images.length)continue;
     imagePages++;
     matchedAlbums++;
     for(const image of images){
      if(seenImages.has(image))continue;
      seenImages.add(image);
      items.push({
       key:image,url:image,thumb:image,title:displayAlbum,album:displayAlbum,
       year:metadata.year,label:metadata.label,
       sub:['Album artwork',tracklistMatch?'Tracklist match':'Album title match',metadata.year,metadata.label,'Discogs'].filter(Boolean).join(' · '),
       page:pageUrl,booklet:false,source:'Discogs'
      });
      if(items.length>=8)break;
     }
     matchedThisAlbum=true;
     break;
    }catch(error){lastError=error}
    if(items.length>=8)break;
   }
   if(matchedThisAlbum||items.length>=8)break;
  }
  if(items.length>=8)break;
 }
 const result={items,checked,matchedAlbums,queryCount,candidates:candidatesFound,artistMatches,tracklists,tracklistMatches,imagePages,artistRejected,titleRejected,error:items.length?null:lastError};
 // Do not cache transient transport failures; a new search must be able to retry them.
 if(items.length||!lastError)discogsPageCache.set('result:'+cacheKey,{result,expires:Date.now()+6*60*60*1000});
 return result;
}
function renderAlbums(albums){
 const unique=new Map();
 (albums||[]).forEach(g=>{
  const name=String(g?.album||g?.title||'').trim(),key=norm(name);
  if(name&&isUsableAlbumTitle(name,'',true)&&!unique.has(key))unique.set(key,{...g,album:name});
 });
 const list=[...unique.values()].slice(0,5);
 if(!list.length)return null;
 const box=E('div','album-inline');box.appendChild(E('strong','','Found in album: '));
 list.forEach((g,i)=>{if(i)box.appendChild(document.createTextNode(' · '));if(g.gid)box.appendChild(A('https://musicbrainz.org/release-group/'+g.gid,g.album));else box.appendChild(document.createTextNode(g.album));if(g.year)box.appendChild(document.createTextNode(' ('+g.year+')'))});
 return box;
}async function estilhacosSearchProductUrls(query,limit=12){
 const bases=['https://estilhacosdiscos.com.br/','https://estilhacosdiscos.com.br/loja/'];
 let lastError=null;
 for(const base of bases){
  const searchUrl=new URL(base);
  searchUrl.searchParams.set('s',String(query||'').trim());
  searchUrl.searchParams.set('post_type','product');
  for(const target of ['https://proxy.cors.dev/'+searchUrl.href,searchUrl.href]){
   try{
    const html=await fetchText(target,{headers:{Accept:'text/html,application/xhtml+xml'}},16000);
    if(!html||html.length<200)throw new Error('Estilhaços Discos product search returned incomplete HTML.');
    const doc=new DOMParser().parseFromString(html,'text/html');
    const found=new Map();
    const add=value=>{
     try{
      const url=new URL(String(value||''),searchUrl.href);
      if(url.hostname.toLowerCase().replace(/^www\./,'')!=='estilhacosdiscos.com.br')return;
      if(!/^\/produto\/[^/]+\/?$/i.test(url.pathname))return;
      url.search='';url.hash='';
      if(!found.has(url.href))found.set(url.href,url);
     }catch(_){}
    };
    doc.querySelectorAll('a[href]').forEach(anchor=>add(anchor.getAttribute('href')));
    for(const match of html.matchAll(/https?:\/\/estilhacosdiscos\.com\.br\/produto\/[^\s"'<>]+/gi)){
     add(match[0].replace(/[.,;]+$/,'').replace(/[)\]]+$/,''));
    }
    if(found.size)return[...found.values()].slice(0,limit);
    lastError=new Error('No product links were found on the Estilhaços Discos search page.');
   }catch(error){lastError=error}
  }
 }
 throw lastError||new Error('Could not search the Estilhaços Discos product catalogue.');
}
async function estilhacosFetchProductPage(url){
 const cached=estilhacosProductPageCache.get(url);
 if(cached&&cached.expires>Date.now())return cached.html;
 if(cached)estilhacosProductPageCache.delete(url);
 const attempts=[
  'https://proxy.cors.dev/'+url,
  url
 ];
 let lastError=null;
 for(const target of attempts){
  try{
   const html=await fetchText(target,{headers:{Accept:'text/html,application/xhtml+xml'}},16000);
   if(!html||html.length<500)throw new Error('Product page returned incomplete HTML.');
   estilhacosProductPageCache.set(url,{html,expires:Date.now()+12*60*60*1000});
   return html;
  }catch(error){lastError=error}
 }
 throw lastError||new Error('Could not read Estilhaços Discos product page.');
}
async function findEstilhacosAlbumArtwork(artist,albums=[]){
 const albumNames=[...new Map((albums||[]).map(item=>String(item?.album||item?.title||item||'').trim()).filter(Boolean).map(value=>[norm(value),value])).values()].slice(0,3);
 if(!artist)return{items:[],checked:0,matchedProducts:0,queryCount:0,error:null};
 const cacheKey=norm(artist)+'::'+albumNames.map(norm).join('|');
 const cached=estilhacosSearchCache.get(cacheKey);
 if(cached&&cached.expires>Date.now())return{...cached.result,items:[...cached.result.items]};
 const candidates=new Map();
 let queryCount=0,lastSearchError=null;
 queryCount++;
 try{
  const urls=await estilhacosSearchProductUrls(artist,12);
  urls.forEach(url=>candidates.set(url.href,url));
 }catch(error){lastSearchError=error}
 for(const album of albumNames){
  queryCount++;
  const query='site:estilhacosdiscos.com.br/produto "'+album+'" "'+artist+'"';
  try{
   const urls=await indexedLyricPageUrls(
    query,'estilhacosdiscos.com.br',
    url=>/^\/produto\/[^/]+\/?$/i.test(url.pathname),
    6,
    target=>fetchText('https://proxy.cors.dev/'+target,{headers:{Accept:'application/rss+xml,application/xml,text/html;q=0.9,*/*;q=0.8'}},16000),
    {engines:['https://www.bing.com/search?format=rss&q=']}
   );
   urls.forEach(url=>candidates.set(url.href,url));
  }catch(error){lastSearchError=error}
 }
 queryCount++;
 try{
  const query='site:estilhacosdiscos.com.br/produto "'+artist+'"';
  const urls=await indexedLyricPageUrls(
   query,'estilhacosdiscos.com.br',
   url=>/^\/produto\/[^/]+\/?$/i.test(url.pathname),
   8,
   target=>fetchText('https://proxy.cors.dev/'+target,{headers:{Accept:'application/rss+xml,application/xml,text/html;q=0.9,*/*;q=0.8'}},16000),
   {engines:['https://www.bing.com/search?format=rss&q=']}
  );
  urls.forEach(url=>candidates.set(url.href,url));
 }catch(error){lastSearchError=error}
 const items=[],seenImages=new Set();
 let checked=0,matchedProducts=0,lastPageError=null;
 for(const candidate of [...candidates.values()].slice(0,12)){
  try{
   const html=await estilhacosFetchProductPage(candidate.href);
   checked++;
   const doc=new DOMParser().parseFromString(html,'text/html');
   const heading=String(
    doc.querySelector('.product_title')?.textContent||
    doc.querySelector('h1')?.textContent||
    doc.querySelector('meta[property="og:title"]')?.getAttribute('content')||
    doc.querySelector('title')?.textContent||''
   ).replace(/\s+/g,' ').trim();
   const match=estilhacosProductTitleMatch(heading,artist,albumNames)||estilhacosProductArtistMatch(heading,artist);
   if(!match)continue;
   matchedProducts++;
   const galleryImages=estilhacosProductImages(html,doc,candidate.href);
   if(!galleryImages.length)continue;
   const summary=doc.querySelector('.summary.entry-summary, .summary, .woocommerce-product-details__short-description');
   const summaryLines=summary?[...summary.querySelectorAll('p, li')].map(node=>node.textContent.trim()).filter(Boolean):[];
   const summaryText=descriptionToText(summaryLines.length?summaryLines.join('\n'):summary?.textContent||'');
   const label=(summaryText.match(/(?:selo|label)\s*:\s*([^\n]+?)(?=\s+(?:primeira\s+prensagem|capa|produto|\d+\s+em\s+estoque)\b|$)/i)||[])[1]?.trim()||'';
   const year=(heading.match(/\b(?:19|20)\d{2}\b/)||[])[0]||'';
   const format=(heading.match(/\((?:CD|LP|K7|DVD|Vinyl|Vinil|Cassete|Cassette)\)/i)||[])[0]?.replace(/[()]/g,'')||'';
   galleryImages.forEach((imageUrl,index)=>{
    if(seenImages.has(imageUrl))return;
    seenImages.add(imageUrl);
    items.push({
     key:'estilhacos:'+candidate.href+':'+index,
     url:imageUrl,thumb:imageUrl,
     title:match.artist+' – '+match.album,
     album:match.album,year,label,
     sub:['Estilhaços Discos',format,year,label].filter(Boolean).join(' · '),
     page:candidate.href,source:'Estilhaços Discos',imageAlt:match.artist+' – '+match.album+' album artwork'
    });
   });
  }catch(error){lastPageError=error}
 }
 const result={items,checked,matchedProducts,queryCount,error:!candidates.size?(lastSearchError||null):(!items.length&&lastPageError?lastPageError:null)};
 estilhacosSearchCache.set(cacheKey,{result,expires:Date.now()+6*60*60*1000});
 return result;
}
async function fetchDcardPostPage(url){
 const postId=String(url||'').match(/\/p\/(\d+)/i)?.[1]||String(url||'').match(/\/post\/(\d+)/i)?.[1]||'';
 const apiAttempts=postId?[
  {name:'Dcard public post API',url:'https://www.dcard.tw/service/api/v2/posts/'+postId,opts:{headers:{Accept:'application/json'}},timeout:10000},
  {name:'Dcard public post API proxy',url:'https://proxy.cors.dev/https://www.dcard.tw/service/api/v2/posts/'+postId,opts:{headers:{Accept:'application/json'}},timeout:14000},
  {name:'Dcard legacy post API',url:'https://www.dcard.tw/v2/posts/'+postId,opts:{headers:{Accept:'application/json'}},timeout:10000},
  {name:'Dcard legacy post API proxy',url:'https://proxy.cors.dev/https://www.dcard.tw/v2/posts/'+postId,opts:{headers:{Accept:'application/json'}},timeout:14000}
 ]:[];
 const attempts=[
  ...apiAttempts,
  {name:'Reader browser HTML',url:'https://r.jina.ai/'+url,opts:{headers:{Accept:'text/html','X-Respond-With':'html','X-Engine':'browser','X-No-Cache':'true','X-Timeout':'20'}},timeout:24000},
  {name:'Reader browser Markdown',url:'https://r.jina.ai/'+url,opts:{headers:{Accept:'text/plain','X-Respond-With':'markdown','X-Engine':'browser','X-No-Cache':'true','X-Timeout':'20'}},timeout:24000},
  {name:'direct',url,opts:{headers:{Accept:'text/html,application/xhtml+xml'}},timeout:8000},
  {name:'CORS proxy',url:'https://proxy.cors.dev/'+url,opts:{headers:{Accept:'text/html,application/xhtml+xml'}},timeout:12000}
 ];
 let lastError=null;
 for(const attempt of attempts){
  try{
   const body=await fetchText(attempt.url,attempt.opts,attempt.timeout);
   if(!body||body.trim().length<80)continue;
   const meta=dcardPageMetadata(body);
   const images=extractDcardImageUrls(body,new DOMParser().parseFromString(String(body),'text/html'));
   if(images.length)return{body,title:meta.title,text:meta.text,images};
   if(!lastError)lastError=new Error(attempt.name+': page returned no Dcard image assets');
  }catch(error){lastError=error}
 }
 throw lastError||new Error('No readable public post page was returned.');
}
async function dcardSearchLyricCards(track,artist,albums=[]){
 const albumNames=[...new Set((albums||[]).map(value=>String(value||'').trim()).filter(Boolean))].slice(0,4);
 const queries=dcardSearchQueries(track,artist,albumNames).slice(0,3);
 const candidates=new Map();
 let searchFailures=0,lastSearchError=null,searchCount=0;
 for(const query of queries){
  searchCount++;
  try{
   const urls=await dcardSearchIndexedUrls(query,8,artist);
   urls.forEach(url=>candidates.set(url.href,url));
  }catch(error){searchFailures++;lastSearchError=error}
  if(candidates.size>=16)break;
 }
 const items=[],seenImages=new Set();
 let matchedPosts=0,readablePosts=0,fetchFailures=0;
 for(const candidate of [...candidates.values()].slice(0,16)){
  try{
   const page=await fetchDcardPostPage(candidate.href);
   readablePosts++;
   const combined=page.title+'\n'+page.text;
   if(!dcardPostRelevant(combined,track,artist,albumNames))continue;
   matchedPosts++;
   const rankedImages=page.images
    .map((url,index)=>({url,index,score:/\/(?:1280|original)\.(?:webp|jpe?g|png)$/i.test(url)?3:/\/(?:1200|1024|960)\./i.test(url)?2:1}))
    .sort((a,b)=>b.score-a.score||a.index-b.index);
   for(const entry of rankedImages.slice(0,8)){
    const imageUrl=entry.url;
    if(seenImages.has(imageUrl))continue;
    seenImages.add(imageUrl);
    const imageId=(imageUrl.match(/\/images\/([^/]+)\//i)||[])[1]||imageUrl;
    items.push({
     key:'dcard:'+candidate.href+':'+imageId,
     url:imageUrl,
     thumb:imageUrl,
     title:page.title||track+' — '+artist,
     album:albumNames[0]||'',
     sub:'Dcard lyric-card image',
     page:candidate.href,
     source:'Dcard',
     booklet:true
    });
   }
  }catch(_){fetchFailures++}
 }
 const error=!candidates.size&&queries.length>0&&searchFailures===queries.length?lastSearchError:null;
 return{items,checked:candidates.size,readablePosts,matchedPosts,fetchFailures,queryCount:searchCount,error};
}
function renderAlbums(albums){
 const unique=new Map();
 (albums||[]).forEach(g=>{
  const name=String(g?.album||g?.title||'').trim(),key=norm(name);
  if(name&&isUsableAlbumTitle(name,'',true)&&!unique.has(key))unique.set(key,{...g,album:name});
 });
 const list=[...unique.values()].slice(0,5);
 if(!list.length)return null;
 const box=E('div','album-inline');box.appendChild(E('strong','','Found in album: '));
 list.forEach((g,i)=>{if(i)box.appendChild(document.createTextNode(' · '));if(g.gid)box.appendChild(A('https://musicbrainz.org/release-group/'+g.gid,g.album));else box.appendChild(document.createTextNode(g.album));if(g.year)box.appendChild(document.createTextNode(' ('+g.year+')'))});
 return box;
}
