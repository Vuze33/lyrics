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
  let musicBrainzBookletArtworkFound=false;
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
  const getMatchedTrackAlbumGroupIds=()=>new Set([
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
  secondaryProgress('Preparing matched album edition scans…');
  let bookletSession=session;
  let bookletHeading=null,bookletGrid=null,bookletTotal=0,bookletScanTargetCount=0;
  const displayedBookletKeys=new Set();
  const pendingBookletImages=[];
  const pendingBookletImageKeys=new Set();
  const processedBookletGroupIds=new Set();
  const processedBookletReleaseIds=new Set();
  let loadMoreButton=null;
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
  const getMatchedBookletGroups=()=>{
   const groups=new Map((mbData.coverArtGroups||[]).map(group=>[group.gid||group.id,group]));
   return [...getMatchedTrackAlbumGroupIds()]
    .filter(groupId=>!processedBookletGroupIds.has(groupId))
    .map(groupId=>groups.get(groupId))
    .filter(group=>{
     const title=String(group?.album||group?.title||'').trim();
     return !!title&&/^(album|ep)$/i.test(group.primaryType||'')&&
      !isDeferredBookletCandidate(group)&&!isCompilationArtworkTarget(group)&&
      !isBravoHitsAlbum(title);
    })
    .sort((a,b)=>{
     const ay=bookletYear(a),by=bookletYear(b);
     if(ay&&by&&ay!==by)return ay-by;
     if(ay&&!by)return -1;
     if(by&&!ay)return 1;
     return String(a.album||a.title||'').localeCompare(String(b.album||b.title||''));
    });
  };
  const getExactAlbumReleaseRows=(groups,additionalRows=[])=>{
   const groupsById=new Map(groups.map(group=>[group.gid||group.id,group]));
   const rows=[...(mbData.coverArtReleases||[]),...(mbData.all||[]),...(additionalRows||[])];
   const byId=new Map();
   rows.forEach(release=>{
    const nested=release?.['release-group']||release?.releaseGroup||{};
    const groupId=release?.gid||nested.id;
    const group=groupsById.get(groupId);
    if(!release?.id||!group||processedBookletReleaseIds.has(release.id))return;
    const albumTitle=String(group.album||group.title||'').trim();
    if(!albumTitle||isCompilationArtworkTarget(release))return;
    if(!byId.has(release.id)){
     byId.set(release.id,{
      ...release,gid:groupId,album:albumTitle,
      primaryType:group.primaryType||release.primaryType||'',
      firstReleaseDate:group.firstReleaseDate||group['first-release-date']||'',
      date:String(release.date||''),
      year:release.year||String(release.date||'').slice(0,4)
     });
    }
   });
   return [...byId.values()].sort((a,b)=>
    String(a.date||'9999').localeCompare(String(b.date||'9999'))||
    String(a.country||'').localeCompare(String(b.country||''))
   );
  };
  const appendBookletItems=items=>{
   let added=0;
   (items||[]).forEach(item=>{
    const key=String(item.key||item.url||'').trim();
    if(key&&(displayedBookletKeys.has(key)||pendingBookletImageKeys.has(key)))return;
    if(key)displayedBookletKeys.add(key);
    if(!bookletHeading){
     bookletHeading=E('div');bookletHeading.appendChild(H2('Booklet & Liner scans · Cover Art Archive'));
     bookletSlot.appendChild(bookletHeading);
     bookletGrid=E('div','grid');bookletSlot.appendChild(bookletGrid);
    }
    bookletGrid.appendChild(bookletCard(item));added++;
    const artworkType=String(item.artType||'Booklet');
    if(artworkType.split(/\s*\+\s*/).includes('Booklet'))bookletScanTargetCount++;
   });
   if(added){
    bookletTotal+=added;
    bookletHeading.querySelector('h2').textContent='Booklet & Liner scans · Cover Art Archive ('+bookletTotal+')';
    musicBrainzBookletArtworkFound=true;
   }
   return added;
  };
  const queueOverflowBooklets=items=>{
   (items||[]).forEach(item=>{
    const key=String(item.key||item.url||'').trim();
    if(!key||displayedBookletKeys.has(key)||pendingBookletImageKeys.has(key))return;
    pendingBookletImageKeys.add(key);
    pendingBookletImages.push(item);
   });
  };
  const scanNewMatchedBookletGroups=async(maxNewImages=20,initial=false)=>{
   const groups=getMatchedBookletGroups().slice(0,8);
   if(!groups.length)return false;
   groups.forEach(group=>processedBookletGroupIds.add(group.gid||group.id));
   secondaryProgress('Looking up editions of '+groups.length+' matched album group(s)…');
   const expandedRows=await Promise.all(groups.map(async group=>{
    const groupId=group.gid||group.id;
    try{
     const detail=await getReleaseGroupReleases(groupId,10);
     return (detail?.releases||[]).map(release=>({
      ...release,gid:release.gid||groupId,album:group.album||group.title||'',
      primaryType:group.primaryType||'',
      firstReleaseDate:group.firstReleaseDate||group['first-release-date']||'',
      year:release.year||String(release.date||'').slice(0,4)
     }));
    }catch(_){return[]}
   }));
   const releaseRows=getExactAlbumReleaseRows(groups,expandedRows.flat());
   if(!releaseRows.length)return true;
   releaseRows.forEach(release=>processedBookletReleaseIds.add(release.id));
   secondaryProgress(initial
    ?'Checking matched album editions for booklet and liner scans…'
    :'Checking more matched album editions for booklet and liner scans…');
   // Liner images are collected too, but must not satisfy the 20-booklet discovery target.
   const result=await caaScan(releaseRows,[],0,0,initial?5:3);
   assertSearchActive(bookletSession||session);
   queueOverflowBooklets([...(result.items||[]),...(result.overflowItems||[])]);
   return true;
  };
  const loadNextMatchedRecordingBatch=async()=>{
   if(!mbData.hasMore||typeof mbData.loadMore!=='function')return false;
   const next=await mbData.loadMore();
   if(!next)return false;
   mbData=next;
   return true;
  };
  const continueBookletDiscovery=async(maxNewImages=20,initial=false)=>{
   const targetTotal=bookletScanTargetCount+maxNewImages;
   let pageRemaining=maxNewImages;
   const flushPendingImages=()=>{
    if(pageRemaining<=0||!pendingBookletImages.length)return;
    const page=pendingBookletImages.splice(0,pageRemaining);
    page.forEach(item=>pendingBookletImageKeys.delete(String(item.key||item.url||'')));
    const added=appendBookletItems(page);
    pageRemaining=Math.max(0,pageRemaining-added);
   };
   flushPendingImages();
   let safety=0;
   while(bookletScanTargetCount<targetTotal&&safety++<200){
    assertSearchActive(bookletSession||session);
    const groups=getMatchedBookletGroups();
    if(groups.length){
     const remaining=targetTotal-bookletScanTargetCount;
     await scanNewMatchedBookletGroups(remaining,initial);
     flushPendingImages();
     continue;
    }
    if(!(await loadNextMatchedRecordingBatch()))break;
    secondaryProgress('Searching more matching recordings in MusicBrainz…');
   }
  };
  const hasMoreBookletWork=()=>pendingBookletImages.length>0||getMatchedBookletGroups().length>0||!!mbData.hasMore;
  const refreshLoadMoreButton=()=>{
   if(hasMoreBookletWork()){
    if(!loadMoreButton){
     loadMoreButton=E('button','go booklet-load-more','Load more scans');
     loadMoreButton.type='button';
     loadMoreButton.onclick=async()=>{
      if(loadMoreButton.disabled||session.stopped||runningSearch)return;
      loadMoreButton.disabled=true;
      loadMoreButton.textContent='Loading more scans…';
      const continuationSession={controller:new AbortController(),stopped:false};
      bookletSession=continuationSession;
      runningSearch=continuationSession;
      button.disabled=false;button.textContent='Stop search';button.classList.add('stop');
      let continuationFailed=false;
      try{
       await continueBookletDiscovery(20,false);
       refreshLoadMoreButton();
      }catch(error){
       continuationFailed=true;
       if(!bookletSession.stopped){
        status('Booklet/liner scan failed.');
        secondaryProgress('Could not load more booklet/liner scans: '+(error.message||'request failed'));
       }
      }finally{
       if(runningSearch===continuationSession){
        runningSearch=null;button.disabled=false;button.textContent='Search';button.classList.remove('stop');
       }
       if(!continuationFailed&&!continuationSession.stopped){
        status('Search completed.');
        secondaryProgress('');
       }
       if(loadMoreButton){loadMoreButton.disabled=false;loadMoreButton.textContent='Load more scans'}
      }
     };
     bookletSlot.appendChild(loadMoreButton);
    }
   }else if(loadMoreButton){loadMoreButton.remove();loadMoreButton=null}
  };

  await continueBookletDiscovery(20,true);
  if(!bookletTotal&&!pendingBookletImages.length){
   const note=E('div','note');
   note.textContent='No booklet or liner scans were found in the matched non-compilation album editions.';
   bookletSlot.appendChild(note);
  }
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
   if(originalItems.length)musicBrainzBookletArtworkFound=true;
   if(originalItems.length){
    const originalSection=E('section');
    originalSection.appendChild(H2(coverHeading+' · MusicBrainz booklet & liner scans'));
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

  if(!musicBrainzBookletArtworkFound&&(activeSearch.albums.length||queryTrack)){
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
  status('Search completed.');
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
