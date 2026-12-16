'use strict';
async function run(){
 const track=$('#track').value.trim(),artist=$('#artist').value.trim();
 if(track.length>50||artist.length>50){status('Track and artist names must be 50 characters or fewer.');return}
 const language=$('#language').value;
 const languageLabel=$('#language').selectedOptions[0]?.textContent||language;
 const queryTrack=searchFold(track),queryArtist=searchFold(artist);
 if(!track||!artist){status('Enter both a track name and an artist name.');return}
 if(runningSearch)return;
 const session={controller:new AbortController(),stopped:false};
 runningSearch=session;
 const button=$('#go');
 button.disabled=false;button.textContent='Stop search';button.classList.add('stop');
 const out=$('#out');out.replaceChildren();activeSearch={track,artist,albums:[],albumNames:[],artistNames:[artist],artistIdentity:null};activeLrclibSyncedLyrics='';
 try{
  assertSearchActive(session);
  status('Resolving artist name and aliases…');
  activeSearch.artistIdentity=await resolveArtistIdentity(queryArtist).catch(error=>{if(session.stopped)throw error;return{id:'',canonical:artist,names:[artist],aliases:[]}});
  assertSearchActive(session);
  activeSearch.artistNames=activeSearch.artistIdentity?.names?.length?activeSearch.artistIdentity.names:[artist];
  status('Searching LRCLIB…');
  const lrclibResult=await lrclibSearch(queryTrack,queryArtist).catch(error=>{if(session.stopped)throw error;return{error}});
  assertSearchActive(session);
  const lyricRows=Array.isArray(lrclibResult)?lrclibResult:[];
  const selectedLyric=bestLrclib(lyricRows);
  activeLrclibSyncedLyrics=String(selectedLyric?.syncedLyrics||'');
  const lyrics=renderLyrics(lyricRows,track,artist);if(lyrics.box)out.appendChild(lyrics.box);
  if(lrclibResult?.error)out.appendChild(E('div','note','LRCLIB could not be reached: '+(lrclibResult.error.message||'request failed')+'. Other lyric sources will still be searched.'));

  const additionalLyricsSlot=E('section');additionalLyricsSlot.id='additionalLyricsSlot';out.appendChild(additionalLyricsSlot);
  const additionalLyricsPromise=searchAdditionalLyrics(queryTrack,queryArtist,language).then(result=>{
   assertSearchActive(session);
   if(result.box)additionalLyricsSlot.appendChild(result.box);
   return result;
  }).catch(error=>{
   if(session.stopped)throw error;
   return{box:null,lyrics:[],results:[],checks:[],geniusRows:[]};
  });
  const youtubeSlot=E('section');youtubeSlot.id='youtubeResultsSlot';out.appendChild(youtubeSlot);
  const shsSlot=E('section');shsSlot.id='secondHandSongsSlot';out.appendChild(shsSlot);
  const bookletSlot=E('section');bookletSlot.id='bookletResultsSlot';out.appendChild(bookletSlot);



  status('Searching Genius, Letras and primary lyric sources…');
  const additionalLyrics=await additionalLyricsPromise;
  assertSearchActive(session);
  let regionalLyricsPromise=null;
  if(language==='pt'||language==='es'){
   status('Primary lyric sources finished. Searching CifraClub…');
   regionalLyricsPromise=searchLanguageSpecificLyrics(queryTrack,queryArtist,language,queryArtist,[])
    .then(results=>{
     assertSearchActive(session);
     const box=renderAdditionalLyrics(results,[],'CifraClub');
     if(box)additionalLyricsSlot.appendChild(box);
     else additionalLyricsSlot.appendChild(E('div','muted','CifraClub search finished without a matching lyric.'));
     return results;
    })
    .catch(error=>{
     if(session.stopped)throw error;
     additionalLyricsSlot.appendChild(E('div','note','CifraClub search could not be completed: '+(error.message||'request failed')));
     return[];
    });
  }
  if(regionalLyricsPromise)await regionalLyricsPromise;
  status('Searching YouTube…');
  const youtubePromise=renderYoutubeLyrics(queryTrack,queryArtist,language).catch(error=>{
   if(session.stopped)throw error;
   const b=E('div');b.appendChild(H2('YouTube'));b.appendChild(E('div','note','YouTube search could not be completed: '+(error.message||'request failed')));
   return{error,box:b,found:false,lyricsTexts:[],videoTitles:[]};
  });
  const ytResult=await youtubePromise;
  assertSearchActive(session);
  youtubeSlot.appendChild(ytResult.box);
  // SecondHandSongs runs in parallel with the main lyric searches.
  const koreanArtistCountryMatch=language==='ko'&&isKoreanBasedArtist(activeSearch.artistIdentity);
  const koreanArtistName=koreanArtistCountryMatch?musicBrainzKoreanArtistName(activeSearch.artistIdentity,queryArtist):queryArtist;
  const regionalStatus={
   hi:'Adding HindiTracks to the regular Genius/Letras lyric results…',
   ko:'Adding Genie and Bugs using the MusicBrainz Korean artist name…',
   fr:'Adding Paroles.net for French lyrics…'
  };
  if(regionalStatus[language])status(regionalStatus[language]);
  const regionalResults=[];
  if(language!=='pt'&&language!=='es'){
   regionalResults.push(...await searchLanguageSpecificLyrics(queryTrack,queryArtist,language,koreanArtistName,ytResult.videoTitles||[]));
   assertSearchActive(session);
   const regionalBox=renderAdditionalLyrics(regionalResults,[]);
   if(regionalBox)additionalLyricsSlot.appendChild(regionalBox);
  }

  const mbPromise=findReleases(queryTrack,queryArtist,selectedLyric?.albumName||'',activeSearch.artistIdentity).catch(error=>{
   if(session.stopped)throw error;
   return{error};
  });

  const extra=E('section');extra.id='additionalSearch';extra.appendChild(H2('Additional sources · Albums, credits and editions'));
  const progress=E('div','muted');progress.id='secondaryStatus';progress.textContent='Preparing booklet scan lookup…';
  const extraResults=E('div');extraResults.id='secondaryResults';extra.append(progress,extraResults);out.appendChild(extra);
  const appendExtra=node=>{if(node)extraResults.appendChild(node)};
  secondaryProgress('Searching MusicBrainz releases…');
  const mbResult=await mbPromise;
  assertSearchActive(session);
  const mbData=mbResult?.error?{...mbResult,all:[],vinyl:[]}:mbResult;
  if(mbData?.error){
   const note=E('div','note');
   const diagnostic=mbData.diagnostic||{};
   note.textContent='MusicBrainz album groups were matched, but release editions could not be retrieved. '+(mbData.error.message||'Request failed')+
    (diagnostic.releaseGroups!==undefined?' · Groups: '+diagnostic.releaseGroups+' · Release editions: '+(diagnostic.releases||0)+' · Recordings checked: '+(diagnostic.recordings||0):'');
   appendExtra(note);
  }
  secondaryProgress('Searching SecondHandSongs for the original recording and songwriting credits…');
  const shsResult=await secondHandSearch(queryTrack,queryArtist).catch(error=>{
   if(session.stopped)throw error;
   return null;
  });
  assertSearchActive(session);
  if(shsResult?.box)shsSlot.appendChild(shsResult.box);else shsSlot.remove();
  let musicBrainzBookletsFound=false;

  for(const originalArtist of (shsResult?.originalArtists||[])){
   const coverHeading='Cover track detected — searching with original recording: '+originalArtist;
   secondaryProgress('Cover track detected — searching YouTube with '+originalArtist+'…');
   const originalYoutube=await renderYoutubeLyrics(queryTrack,originalArtist,language,coverHeading+' · YouTube lyrics',{excludeArtists:[queryArtist],prioritizeArtist:true}).catch(error=>{
    if(session.stopped)throw error;
    const box=E('div');box.appendChild(H2(coverHeading+' · YouTube lyrics'));
    box.appendChild(E('div','note','Original-recording YouTube search failed: '+(error.message||'request failed')));
    return{box,found:false,videoTitles:[]};
   });
   assertSearchActive(session);
   secondaryProgress('Searching MusicBrainz for the original recording by '+originalArtist+'…');
   const originalMbResult=await findReleases(queryTrack,originalArtist,'',null).catch(error=>{
    if(session.stopped)throw error;
    return{error};
   });
   assertSearchActive(session);
   if((originalYoutube.videoTitles||[]).length)youtubeSlot.appendChild(originalYoutube.box);

   const originalMb=originalMbResult?.error?{...originalMbResult,all:[],coverArtReleases:[],coverArtGroups:[]}:originalMbResult;
   const originalReleaseMap=new Map();
   [...(originalMb?.coverArtReleases||[]),...(originalMb?.all||[])].forEach(release=>{
    if(release?.id&&!originalReleaseMap.has(release.id))originalReleaseMap.set(release.id,release);
   });
   const originalReleases=[...originalReleaseMap.values()].filter(release=>!isCompilationArtworkTarget(release)&&(!release.primaryType||/^(album|ep)$/i.test(release.primaryType)));
   const originalGroups=[...(originalMb?.coverArtGroups||[])].filter(group=>!isCompilationArtworkTarget(group)&&/^(album|ep)$/i.test(group.primaryType||'Album')).slice(0,6);
   let originalCaa={items:[],failed:0,checked:0};
   try{originalCaa=await caaScan(originalReleases,originalGroups)}
   catch(error){if(session.stopped)throw error}
   assertSearchActive(session);
   const originalItems=originalCaa.items||[];
   if(originalItems.length)musicBrainzBookletsFound=true;
   if(originalItems.length){
    const originalSection=E('section');
    originalSection.appendChild(H2(coverHeading+' · MusicBrainz booklet scans'));
    const grid=E('div','grid');originalItems.forEach(item=>grid.appendChild(bookletCard(item)));
    originalSection.appendChild(grid);
    bookletSlot.appendChild(originalSection);
   }
  }



  const editions=mbData.all||[];
  const groups=new Map();
  editions.forEach(r=>{const k=r.gid||norm(r.album);const g=groups.get(k)||{album:r.album,gid:r.gid,years:new Set(),countries:new Set(),labels:new Set(),formats:new Set(),n:0,source:'MusicBrainz release edition'};if(r.year)g.years.add(r.year);if(r.country)g.countries.add(r.country);if(r.label)g.labels.add(r.label);(r.fmts||[]).forEach(format=>g.formats.add(format));g.n++;groups.set(k,g)});
  const albumRows=[...groups.values()].map(g=>({...g,years:[...g.years].sort(),year:[...g.years].sort().join('–'),country:[...g.countries].join(', '),label:[...g.labels].join(', '),formats:[...g.formats].sort()})).sort((a,b)=>(a.years[0]||'9999').localeCompare(b.years[0]||'9999'));
  if(albumRows.length){
   const editionSection=E('section');
   editionSection.appendChild(H2('MusicBrainz release editions ('+editions.length+')'));
   const grid=E('div','grid');
   albumRows.slice(0,18).forEach(group=>{
    const row=E('div','note');
    const heading=E('div');
    if(group.gid)heading.appendChild(A('https://musicbrainz.org/release-group/'+group.gid,group.album));
    else heading.textContent=group.album;
    row.appendChild(heading);
    const details=[
     group.n+' release edition(s)',
     group.year,
     group.country,
     group.label,
     group.formats.join(' / ')
    ].filter(Boolean);
    row.appendChild(E('div','muted',details.join(' · ')));
    grid.appendChild(row);
   });
   editionSection.appendChild(grid);
   if(albumRows.length>18)editionSection.appendChild(E('div','muted','Showing 18 of '+albumRows.length+' album groups.'));
   appendExtra(editionSection);
  }else if(!mbData?.error){
   const note=E('div','note');
   note.textContent=mbData?.coverArtGroups?.length
    ?'MusicBrainz matched '+mbData.coverArtGroups.length+' album group(s), but returned no release editions.'
    :'MusicBrainz did not return any release editions for this track.';
   appendExtra(note);
  }
  const albumNames=[],albumKeys=new Set();
  const addMatchAlbum=name=>{const value=String(name||'').trim(),key=norm(value);if(isUsableAlbumTitle(value,'',true)&&key&&!albumKeys.has(key)){albumKeys.add(key);albumNames.push(value)}};

  (mbData.all||[]).forEach(r=>addMatchAlbum(r.album||r.title));
  albumRows.forEach(r=>addMatchAlbum(r.album));
  activeSearch.albumNames=albumNames;

  const byGroup=new Map();
  (mbData.all||[]).forEach(r=>{
   const album=String(r.album||r.title||'').trim();if(!album)return;
   const key=r.gid||norm(album);const current=byGroup.get(key)||{album,gid:r.gid||'',primaryType:r.primaryType||'',secondaryTypes:r.secondaryTypes||[],comp:!!r.comp,editions:0};
   current.editions++;if(!current.primaryType&&r.primaryType)current.primaryType=r.primaryType;
   byGroup.set(key,current);
  });
  const musicBrainzAlbums=[...byGroup.values()].sort((a,b)=>{
   const score=x=>(x.primaryType==='Album'?12:x.primaryType==='EP'?9:x.primaryType==='Single'?-5:0)+(x.comp?-10:0)+(/soundtrack|spoken/i.test((x.secondaryTypes||[]).join(' '))?-4:0)+Math.min(x.editions,4);
   return score(b)-score(a);
  });
  const candidates=[],seenAlbums=new Set();
  const addAlbum=(entry,source='',allowTitleTrack=false)=>{
   const item=typeof entry==='string'?{album:entry}:(entry||{});
   const name=item.album||item.title||'';
   const value=cleanAlbumTitle(name).replace(/\s+/g,' ').trim(),key=norm(value);
   const albumSource=source||item.source||'';
   const metadataOnly=/album metadata|lrclib album fallback/i.test(String(albumSource));
   if(metadataOnly&&artistNameMatchScore(value,queryArtist)>=95)return;
   if(!isUsableAlbumTitle(value,track,allowTitleTrack)||!key||seenAlbums.has(key))return;
   seenAlbums.add(key);candidates.push({...item,album:value,source:albumSource});
  };
  (mbData.unboxingAlbums||[]).forEach(x=>addAlbum(x,x.directReleaseMatch?'MusicBrainz release match':'MusicBrainz parent album',!!x.directReleaseMatch||!!x.relatedFromSingle));
  musicBrainzAlbums.filter(x=>/^(album|ep)$/i.test(x.primaryType||'')&&!x.comp&&!/soundtrack|spoken/i.test((x.secondaryTypes||[]).join(' '))).forEach(x=>addAlbum(x,'MusicBrainz album'));
  if(selectedLyric?.albumName&&isUsableAlbumTitle(selectedLyric.albumName,track,false))addAlbum(selectedLyric.albumName,'LRCLIB album fallback');
  [...(additionalLyrics.results||[]),...regionalResults]
   .filter(item=>item?.album&&isUsableAlbumTitle(item.album,track,false))
   .forEach(item=>addAlbum(item.album,(item.provider||'Lyrics')+' album metadata'));
  activeSearch.albums=candidates.slice(0,5);
  appendExtra(renderAlbums(activeSearch.albums,[]));
  const unboxingPromise=(language==='en'||language==='ko')
   ?findUnboxings([...(selectedLyric?.albumName?[{album:selectedLyric.albumName}]:[]),...activeSearch.albums],queryArtist,queryTrack).catch(error=>{
    if(session.stopped)throw error;
    const box=E('section');box.appendChild(H2('Album unboxings · YouTube'));box.appendChild(E('div','note','YouTube unboxing search failed: '+(error.message||'request failed')));
    return box;
   })
   :Promise.resolve(null);
  secondaryProgress('Checking Cover Art Archive for booklet scans only…');
  const releaseMap=new Map();
  [...(mbData.coverArtReleases||[]),...(mbData.all||[])].forEach(r=>{if(r?.id&&!releaseMap.has(r.id))releaseMap.set(r.id,r)});
  const preferredAlbumNames=activeSearch.albums.map(x=>norm(x.album)).filter(Boolean);
  const preferredGroupIds=new Set(activeSearch.albums.map(x=>x.gid||x.id).filter(Boolean));
  const albumMatchRank=item=>{
   const values=[norm(item.album||''),norm(item.title||'')].filter(Boolean);
   return preferredAlbumNames.findIndex(name=>values.includes(name));
  };
  const releasePriority=r=>{
   const rank=albumMatchRank(r);
   const formats=(r.fmts||[]).join(' ').toLowerCase();
   const formatPriority=/\bcd\b/i.test(formats)?120:/\b(?:blu[ -]?ray|dvd)\b/i.test(formats)?100:/\bvinyl\b/i.test(formats)?60:/\bcassette\b/i.test(formats)?30:/\b(?:digital media|file|streaming)\b/i.test(formats)?-40:0;
   return (rank>=0?1200-rank*100:0)+(preferredGroupIds.has(r.gid)?500:0)+formatPriority;
  };
  const rels=[...releaseMap.values()].filter(r=>!isCompilationArtworkTarget(r)&&(!r.primaryType||/^(album|ep)$/i.test(r.primaryType))).sort((a,b)=>releasePriority(b)-releasePriority(a));
  const groupPriority=g=>{
   const rank=albumMatchRank(g);
   return (rank>=0?1200-rank*100:0)+(preferredGroupIds.has(g.gid||g.id)?500:0)+(g.directReleaseMatch?80:0)+(/^(album)$/i.test(g.primaryType||'')?30:20);
  };
  const artGroups=[...(mbData.coverArtGroups||[])].filter(g=>!isCompilationArtworkTarget(g)&&/^(album|ep)$/i.test(g.primaryType||'')).sort((a,b)=>groupPriority(b)-groupPriority(a)).slice(0,6);
  let caaResult={items:[],failed:0,checked:0};
  try{caaResult=await caaScan(rels,artGroups)}catch(error){if(session.stopped)throw error;secondaryProgress('Booklet scan lookup could not be completed: '+error.message)}
  assertSearchActive(session);
  const mergedBooklets=new Map();
  (caaResult.items||[]).forEach(item=>{
   const key=String(item.key||item.url||'').trim();
   if(key)mergedBooklets.set(key,{...item,key});
  });
  const sorted=[...mergedBooklets.values()].sort((a,b)=>
   (Number(!!b.booklet)-Number(!!a.booklet))||
   String(a.title||'').localeCompare(String(b.title||''))
  );
  if(sorted.length){
   musicBrainzBookletsFound=true;
   const art=E('div');art.appendChild(H2(`Booklet scans · Cover Art Archive (${sorted.length})`));
   const grid=E('div','grid');sorted.forEach(i=>grid.appendChild(bookletCard(i)));art.appendChild(grid);bookletSlot.appendChild(art);
  }

  if(language==='pt'){
   secondaryProgress('Searching Estilhaços Discos for matching Portuguese album artwork…');
   let estilhacosResult={items:[],checked:0,matchedProducts:0,queryCount:0,error:null};
   try{
    estilhacosResult=await findEstilhacosAlbumArtwork(queryArtist,activeSearch.albums);
    assertSearchActive(session);
   }catch(error){
    if(session.stopped)throw error;
    estilhacosResult={items:[],checked:0,matchedProducts:0,queryCount:0,error};
   }
   if(estilhacosResult.items.length){
    const section=E('section');
    section.appendChild(H2('Estilhaços Discos · Album artwork ('+estilhacosResult.items.length+')'));
    const grid=E('div','grid');
    estilhacosResult.items.forEach(item=>grid.appendChild(bookletCard(item)));
    section.appendChild(grid);
    bookletSlot.appendChild(section);
   }
  }

  let dcardResult={items:[],checked:0,matchedPosts:0,error:null};
  if(language==='ko'){
   secondaryProgress('Searching Dcard for Korean lyric-card images…');
   try{
    dcardResult=await dcardSearchLyricCards(queryTrack,queryArtist,activeSearch.albums.map(item=>item.album));
    assertSearchActive(session);
   }catch(error){
    if(session.stopped)throw error;
    dcardResult={items:[],checked:0,matchedPosts:0,error};
   }
   const section=E('section');
   section.appendChild(H2(dcardResult.items.length
    ?`Dcard lyric-card images (${dcardResult.items.length})`
    :'Dcard lyric-card images'));
   if(dcardResult.items.length){
    const grid=E('div','grid');
    dcardResult.items.forEach(item=>grid.appendChild(bookletCard(item)));
    section.appendChild(grid);
   }else{
    const rateLimited=Number(dcardResult.error?.status)===429||/HTTP 429/.test(String(dcardResult.error?.message||''));
    const message=dcardResult.error
     ?rateLimited
      ?'Dcard search providers are temporarily rate-limiting requests (HTTP 429). Requests are now spaced out and cached; try again shortly.'
      :'Dcard search could not be completed: '+(dcardResult.error.message||'the search providers were unavailable')+'.'
     :!dcardResult.checked
      ?'Dcard search and public indexes did not return any post URLs.'
      :!dcardResult.readablePosts
       ?`Found ${dcardResult.checked} Dcard post URL(s), but could not read their image content.`
       :dcardResult.matchedPosts
        ?`Matched ${dcardResult.matchedPosts} Dcard post(s), but no usable image URLs were extracted.`
        :`Searched ${dcardResult.queryCount||0} query variants and read ${dcardResult.readablePosts} Dcard posts; none matched this artist's lyric-card criteria.`;
    section.appendChild(E('div','empty',message));
   }
   bookletSlot.appendChild(section);
  }

  secondaryProgress('Adding English and Korean YouTube unboxings…');
  const unboxings=await unboxingPromise;
  assertSearchActive(session);
  appendExtra(unboxings);
  if(language==='id'){
   secondaryProgress('Indonesian selected — searching Irama Nusantara…');
   try{const iramaResults=await findIramaNusantara(queryTrack,queryArtist);assertSearchActive(session);appendExtra(iramaBox(iramaResults,track,artist))}
   catch(e){if(session.stopped)throw e;appendExtra(iramaBox([],track,artist,e))}
  }
  const collectorLanguage=COLLECTOR_LANGUAGE_KEYS[language];
  if(collectorLanguage){
   secondaryProgress('Checking '+collectorLanguage+' collector archives for exact matches…');
   try{const collectorMatches=await findCollectorSourceMatches(queryTrack,queryArtist,language);assertSearchActive(session);appendExtra(collectorSourcesBox(collectorMatches))}catch(e){if(session.stopped)throw e}
  }else{
   secondaryProgress('No regional collector archive list is configured for '+languageLabel+'.');
  }

  if(!musicBrainzBookletsFound&&(activeSearch.albums.length||queryTrack)){
   secondaryProgress('Searching artwork for the matched album titles…');
   let discogsResult={items:[],checked:0,matchedAlbums:0,queryCount:0,error:null};
   try{
    discogsResult=await findDiscogsAlbumArtwork(queryArtist,activeSearch.albums,queryTrack);
    assertSearchActive(session);
   }catch(error){
    if(session.stopped)throw error;
    discogsResult={items:[],checked:0,matchedAlbums:0,queryCount:0,error};
   }
   const section=E('section');
   if(discogsResult.items.length){
    section.appendChild(H2('Discogs album artwork ('+discogsResult.items.length+')'));
    const grid=E('div','grid');
    discogsResult.items.forEach(item=>grid.appendChild(bookletCard(item)));
    section.appendChild(grid);
   }else{
    const note=E('div','note');
    note.textContent=discogsResult.error
     ?'Discogs artwork search could not be completed: '+(discogsResult.error.message||'request failed')
     :discogsResult.checked
      ?'Discogs checked '+discogsResult.checked+' release page(s) from '+discogsResult.candidates+' result links across '+discogsResult.queryCount+' title searches. Artist matches: '+discogsResult.artistMatches+'; pages with tracklists: '+discogsResult.tracklists+'; tracklist matches: '+discogsResult.tracklistMatches+'; pages with images: '+discogsResult.imagePages+'.'
      :'Discogs ran '+discogsResult.queryCount+' title searches but found no release-page links.';
    section.appendChild(note);
   }
   bookletSlot.appendChild(section);
  }


  if(!extraResults.childElementCount)extra.remove();
  progress.textContent='';
  status('');
 }catch(e){if(!session.stopped){const message=String(e?.message||e||'Unknown error').slice(0,240);status('Search failed: '+message);out.appendChild(E('div','note error',message))}}
 finally{
  if(runningSearch===session){
   runningSearch=null;button.disabled=false;button.textContent='Search';button.classList.remove('stop');
  }
 }
}
function stopSearch(){
 const session=runningSearch;
 if(!session||session.stopped)return;
 session.stopped=true;
 $('#status').textContent='Search stopped. Results and page state have been kept as they were.';
 $('#go').textContent='Stopping…';
 $('#go').disabled=true;
 session.controller.abort();
}
let imeEnterPending=false;
['track','artist'].forEach(id=>$('#'+id).addEventListener('keydown',event=>{
 if(event.key==='Enter'&&(event.isComposing||event.keyCode===229)){
  imeEnterPending=true;
  setTimeout(()=>{imeEnterPending=false},0);
 }
}));
function submitSearch(event){
 if(event)event.preventDefault();
 if(imeEnterPending||event?.isComposing)return;
 if(runningSearch){if(!runningSearch.stopped)stopSearch();return}
 run();
}
$('#go').addEventListener('click',submitSearch);
$('#clean').addEventListener('click',()=>window.location.reload());
['track','artist'].forEach(id=>$('#'+id).addEventListener('keydown',event=>{
 if(event.key!=='Enter')return;
 if(event.isComposing||event.keyCode===229){imeEnterPending=true;setTimeout(()=>{imeEnterPending=false},0);return}
 event.preventDefault();
 submitSearch(event);
}));
$('#home').addEventListener('click',e=>{
 e.preventDefault();
 stopSearch();
 $('#track').value='';$('#artist').value='';
 $('#out').replaceChildren();$('#status').textContent='';
 activeSearch={track:'',artist:'',albums:[],albumNames:[]};
 window.scrollTo({top:0,behavior:'smooth'});
});
