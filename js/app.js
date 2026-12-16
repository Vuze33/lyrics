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
  status('Searching LRCLIB…');
  const artistIdentityPromise=resolveArtistIdentity(queryArtist)
   .catch(error=>({id:'',canonical:artist,names:[artist],aliases:[]}));
  const lrclibResult=await lrclibSearch(queryTrack,queryArtist).catch(error=>({error}));
  assertSearchActive(session);
  const lyricRows=Array.isArray(lrclibResult)?lrclibResult:[];
  const selectedLyric=bestLrclib(lyricRows);
  activeLrclibSyncedLyrics=String(selectedLyric?.syncedLyrics||'');
  const lrclibSlot=E('section');lrclibSlot.id='lrclibResultsSlot';out.appendChild(lrclibSlot);
  const lyrics=renderLyrics(lyricRows,track,artist);
  if(lyrics.box)lrclibSlot.appendChild(lyrics.box);
  if(lrclibResult?.error)lrclibSlot.appendChild(E('div','note','LRCLIB could not be reached: '+(lrclibResult.error.message||'request failed')+'. Other lyric sources will still be searched.'));

  const additionalLyricsSlot=E('section');additionalLyricsSlot.id='additionalLyricsSlot';out.appendChild(additionalLyricsSlot);
  status('Searching Genius, Letras, Musica and configured lyric sources…');
  const additionalLyrics=await searchAdditionalLyrics(queryTrack,queryArtist,language)
   .catch(error=>({box:null,lyrics:[],results:[],checks:[],geniusRows:[],error}));
  assertSearchActive(session);
  if(additionalLyrics.box)additionalLyricsSlot.appendChild(additionalLyrics.box);
  else if(additionalLyrics.error)additionalLyricsSlot.appendChild(E('div','note','Additional lyric source searches could not be completed: '+(additionalLyrics.error.message||'request failed')));
  const youtubeSlot=E('section');youtubeSlot.id='youtubeResultsSlot';out.appendChild(youtubeSlot);
  const shsSlot=E('section');shsSlot.id='secondHandSongsSlot';out.appendChild(shsSlot);
  const bookletSlot=E('section');bookletSlot.id='bookletResultsSlot';out.appendChild(bookletSlot);



  status('Searching YouTube…');
  const youtubePromise=renderYoutubeLyrics(queryTrack,queryArtist,language).catch(error=>{
   if(session.stopped)throw error;
   const b=E('div');b.appendChild(H2('YouTube'));b.appendChild(E('div','note','YouTube search could not be completed: '+(error.message||'request failed')));
   return{error,box:b,found:false,lyricsTexts:[],videoTitles:[]};
  });
  const ytResult=await youtubePromise;
  assertSearchActive(session);
  youtubeSlot.appendChild(ytResult.box);
  const artistIdentity=await artistIdentityPromise;
  assertSearchActive(session);
  activeSearch.artistIdentity=artistIdentity||{id:'',canonical:artist,names:[artist],aliases:[]};
  activeSearch.artistNames=activeSearch.artistIdentity?.names?.length?activeSearch.artistIdentity.names:[artist];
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

  const extra=E('section');extra.id='additionalSearch';extra.appendChild(H2('Additional sources · Albums, credits and editions'));
  const progress=E('div','muted');progress.id='secondaryStatus';progress.textContent='Preparing booklet scan lookup…';
  const extraResults=E('div');extraResults.id='secondaryResults';extra.append(progress,extraResults);out.appendChild(extra);
  const appendExtra=node=>{if(node)extraResults.appendChild(node)};
  const mbPromise=findReleases(queryTrack,queryArtist,selectedLyric?.albumName||'',activeSearch.artistIdentity,{allMatches:true}).catch(error=>{
   if(session.stopped)throw error;
   return{error};
  });
  status('Searching MusicBrainz releases…');
  secondaryProgress('Searching MusicBrainz releases…');
  const mbResult=await mbPromise;
  assertSearchActive(session);
  let mbData=mbResult?.error?{...mbResult,all:[],vinyl:[]}:mbResult;
  let musicBrainzBookletsFound=false;
  if(mbData?.error){
   const note=E('div','note');
   const diagnostic=mbData.diagnostic||{};
   note.textContent='MusicBrainz catalogue lookup did not complete successfully. '+(mbData.error.message||'Request failed')+
    (diagnostic.releaseGroups!==undefined?' · Groups: '+diagnostic.releaseGroups+' · Release editions: '+(diagnostic.releases||0)+' · Recordings checked: '+(diagnostic.recordings||0):'');
   appendExtra(note);
  }
  const albumNames=[],albumKeys=new Set();
  const addMatchAlbum=name=>{const value=String(name||'').trim(),key=norm(value);if(isUsableAlbumTitle(value,'',true)&&key&&!albumKeys.has(key)){albumKeys.add(key);albumNames.push(value)}};

  (mbData.all||[]).forEach(r=>addMatchAlbum(r.album||r.title));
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
  const matchedTrackAlbumGroupIds=new Set([
   ...(mbData.all||[]).filter(release=>/^(album|ep)$/i.test(release.primaryType||'')&&!release.comp).map(release=>release.gid),
   ...(mbData.unboxingAlbums||[]).filter(group=>/^(album|ep)$/i.test(group.primaryType||'')).map(group=>group.gid||group.id)
  ].filter(Boolean));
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
  secondaryProgress('Preparing the first 40 MusicBrainz booklet candidates…');
  let bookletSession=session;
  const scannedGroupIds=new Set();
  let bookletHeading=null,bookletGrid=null,bookletTotal=0;
  const displayedBookletKeys=new Set();
  const isDeferredBookletCandidate=g=>{
   const title=norm([g?.album,g?.title].filter(Boolean).join(' '));
   return /\b(?:collections?|anniversary|live)\b/.test(title);
  };
  const bookletYear=g=>{
   const fields=[g?.firstReleaseDate,g?.['first-release-date'],g?.year,g?.date].filter(Boolean).map(String);
   for(const value of fields){
    const match=value.match(/\b(\d{4})\b/);
    const year=match?Number(match[1]):0;
    if(year>=1800&&year<=2099)return year;
   }
   return 0;
  };
  const getBookletCandidates=()=>{
   const available=[...(mbData.coverArtGroups||[])]
    .filter(g=>{
     const deferred=isDeferredBookletCandidate(g);
     const title=g?.album||g?.title||'';
     return !isBravoHitsAlbum(title)&&(deferred||!isCompilationArtworkTarget(g))&&/^(album|ep)$/i.test(g.primaryType||'')&&!scannedGroupIds.has(g.gid||g.id);
    });
   const yearSort=(left,right)=>{
    const a=bookletYear(left),b=bookletYear(right);
    if(a&&b&&a!==b)return a-b;
    if(a&&!b)return -1;
    if(b&&!a)return 1;
    return String(left.album||'').localeCompare(String(right.album||''));
   };
   return{
    preferred:available.filter(g=>matchedTrackAlbumGroupIds.has(g.gid||g.id)&&!isDeferredBookletCandidate(g)).sort(yearSort),
    priority:available.filter(g=>!isDeferredBookletCandidate(g)).sort(yearSort),
    deferred:available.filter(isDeferredBookletCandidate).sort(yearSort)
   };
  };
  const getEarliestReleaseRows=(groupIds,additionalRows=[])=>{
   const groups=new Map((mbData.coverArtGroups||[]).map(group=>[group.gid||group.id,group]));
   const rows=[...(mbData.coverArtReleases||[]),...(mbData.all||[]),...(additionalRows||[])];
   const byId=new Map();
   rows.forEach(release=>{
    const nested=release?.['release-group']||release?.releaseGroup||{};
    const groupId=release?.gid||nested.id;
    if(!release?.id||!groupIds.has(groupId))return;
    if(!byId.has(release.id)){
     byId.set(release.id,{
      ...release,gid:groupId,
      album:release.album||nested.title||release.title||'',
      primaryType:release.primaryType||nested['primary-type']||'',
      firstReleaseDate:release.firstReleaseDate||nested['first-release-date']||'',
      date:String(release.date||''),
      year:release.year||String(release.date||'').slice(0,4)
     });
    }
   });
   const selected=[];
   for(const groupId of groupIds){
    const group=groups.get(groupId)||{};
    const releases=[...byId.values()].filter(release=>release.gid===groupId)
     .sort((a,b)=>String(a.date||'9999').localeCompare(String(b.date||'9999')));
    if(!releases.length)continue;
    const firstDate=String(group.firstReleaseDate||group['first-release-date']||'');
    const exact=firstDate?releases.filter(release=>String(release.date||'').startsWith(firstDate)):[];
    const sameYear=firstDate?releases.filter(release=>String(release.date||'').startsWith(firstDate.slice(0,4))):[];
    const matching=exact.length?exact:(sameYear.length?sameYear:releases);
    const dated=matching.filter(release=>release.date);
    selected.push(dated[0]||matching[0]);
   }
   return selected;
  };
  const scanNextBookletBatch=async({initial=false}={})=>{
   let pending=getBookletCandidates();
   if(!initial){
    for(let fill=0;pending.priority.length<40&&mbData.hasMore&&typeof mbData.loadMore==='function'&&fill<4;fill++){
     const before=mbData.coverArtGroups?.length||0;
     const next=await mbData.loadMore();
     if(next)mbData=next;
     pending=getBookletCandidates();
     if(!next||((mbData.coverArtGroups?.length||0)===before&&!mbData.hasMore))break;
    }
   }
   // First automatic pass: matched track album(s), earliest matching edition, max 10 images.
   const source=initial?pending.preferred:(pending.priority.length?pending.priority:(!mbData.hasMore?pending.deferred:[]));
   const batch=source.slice(0,40);
   if(!batch.length)return false;
   const groupIds=new Set(batch.map(g=>g.gid||g.id).filter(Boolean));
   if(!initial)batch.forEach(g=>scannedGroupIds.add(g.gid||g.id));
   let releaseRows;
   if(initial){
    secondaryProgress('Looking up the earliest edition of the matched album(s)…');
    const groupsById=new Map((mbData.coverArtGroups||[]).map(group=>[group.gid||group.id,group]));
    const expandedRows=await Promise.all([...groupIds].map(async groupId=>{
     try{
      const detail=await getReleaseGroupReleases(groupId,1);
      const group=groupsById.get(groupId)||{};
      // Release-group browse results do not include their parent group ID on each release.
      // Attach it here so the first-pass edition selector can associate them with the match.
      return (detail?.releases||[]).map(release=>({
       ...release,
       gid:release.gid||groupId,
       album:release.album||group.album||release.title||'',
       primaryType:release.primaryType||group.primaryType||'',
       firstReleaseDate:release.firstReleaseDate||group.firstReleaseDate||group['first-release-date']||'',
       year:release.year||String(release.date||'').slice(0,4)
      }));
     }catch(_){return[]}
    }));
    releaseRows=getEarliestReleaseRows(groupIds,expandedRows.flat());
   }else{
    releaseRows=[...(mbData.coverArtReleases||[]),...(mbData.all||[])].filter(release=>groupIds.has(release.gid));
   }
   const releaseMap=new Map();
   releaseRows.forEach(release=>{if(release?.id&&!releaseMap.has(release.id))releaseMap.set(release.id,release)});
   secondaryProgress(initial
    ?'Checking booklets for the matched album(s)…'
    :'Checking MusicBrainz booklet batch '+Math.ceil(scannedGroupIds.size/40)+' · '+batch.length+' album groups…');
   let result={items:[],failed:0,checked:0};
   try{result=await caaScan([...releaseMap.values()],initial?[]:batch,0,initial?10:0)}
   catch(error){if(bookletSession.stopped)throw error;secondaryProgress('Booklet batch could not be completed: '+error.message)}
   assertSearchActive(bookletSession);
   if(initial&&!result.items?.length){
    const note=E('div','note');
    note.textContent=releaseMap.size
     ?'The matched album’s earliest edition(s) were checked, but no Booklet scans were returned by Cover Art Archive.'
     :'MusicBrainz matched the album, but its release editions could not be retrieved for the initial booklet scan.';
    bookletSlot.appendChild(note);
   }
   if(result.items?.length){
    if(!bookletHeading){
     bookletHeading=E('div');bookletHeading.appendChild(H2('Booklet scans · Cover Art Archive'));
     bookletSlot.appendChild(bookletHeading);
     bookletGrid=E('div','grid');bookletSlot.appendChild(bookletGrid);
    }
    let added=0;
    result.items.forEach(item=>{
     const key=String(item.key||item.url||'').trim();
     if(key&&displayedBookletKeys.has(key))return;
     if(key)displayedBookletKeys.add(key);
     bookletGrid.appendChild(bookletCard(item));
     added++;
    });
    bookletTotal+=added;
    bookletHeading.querySelector('h2').textContent='Booklet scans · Cover Art Archive ('+bookletTotal+')';
    musicBrainzBookletsFound=true;
   }
   return true;
  };
  await scanNextBookletBatch({initial:true});
  
  const hasMoreBookletCandidates=()=>{const candidates=getBookletCandidates();return candidates.priority.length>0||candidates.deferred.length>0||!!mbData.hasMore};
  let loadMoreButton=null;
  const refreshLoadMoreButton=()=>{
   if(hasMoreBookletCandidates()){
    if(!loadMoreButton){
     loadMoreButton=E('button','go booklet-load-more','Load next 40 albums');
     loadMoreButton.type='button';
     loadMoreButton.onclick=async()=>{
      if(loadMoreButton.disabled||session.stopped||runningSearch)return;
      loadMoreButton.disabled=true;
      loadMoreButton.textContent='Loading next 40…';
      const continuationSession={controller:new AbortController(),stopped:false};
      bookletSession=continuationSession;
      runningSearch=continuationSession;
      button.disabled=false;
      button.textContent='Stop search';
      button.classList.add('stop');
      try{
       await scanNextBookletBatch();
       refreshLoadMoreButton();
      }catch(error){
       if(!bookletSession.stopped)secondaryProgress('Could not load the next booklet batch: '+(error.message||'request failed'));
      }finally{
       if(runningSearch===continuationSession){
        runningSearch=null;
        button.disabled=false;
        button.textContent='Search';
        button.classList.remove('stop');
       }
       if(loadMoreButton){
        loadMoreButton.disabled=false;
        loadMoreButton.textContent='Load next 40 albums';
       }
      }
     };
     bookletSlot.appendChild(loadMoreButton);
    }
   }else if(loadMoreButton){
    loadMoreButton.remove();loadMoreButton=null;
   }
  };
  refreshLoadMoreButton();

  secondaryProgress('Searching SecondHandSongs for the original recording and songwriting credits…');
  const shsResult=await secondHandSearch(queryTrack,queryArtist).catch(error=>{
   if(session.stopped)throw error;
   return null;
  });
  assertSearchActive(session);
  if(shsResult?.box)shsSlot.appendChild(shsResult.box);else shsSlot.remove();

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


  if(language==='en'||language==='ko'){
   secondaryProgress('Searching English and Korean YouTube album unboxings…');
   let unboxings=null;
   try{
    unboxings=await findUnboxings(
     [...(selectedLyric?.albumName?[{album:selectedLyric.albumName}]:[]),...activeSearch.albums],
     queryArtist,queryTrack,language
    );
    assertSearchActive(session);
   }catch(error){
    if(session.stopped)throw error;
    const box=E('section');
    box.appendChild(H2('Album unboxings · YouTube'));
    box.appendChild(E('div','note','YouTube unboxing search failed: '+(error.message||'request failed')));
    unboxings=box;
   }
   appendExtra(unboxings);
  }

  if(!musicBrainzBookletsFound&&(activeSearch.albums.length||queryTrack)){
   status('Searching Discogs album artwork (final step)…');
   secondaryProgress('Searching Discogs album artwork (final step)…');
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
   appendExtra(section);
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
