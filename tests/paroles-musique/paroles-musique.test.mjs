import test from 'node:test';
import assert from 'node:assert/strict';
import {loadApp,fixture,fakeSite,corsError} from './helpers.mjs';

const app=()=>loadApp(()=>new Error('no network'));
const extract=(raw,track='WELCOME',artist='El Americano 4KT')=>app().call('extractParolesMusiqueLyrics',raw,track,artist);
const lines=s=>s.split('\n');

const EXPECTED=[
  'Bienvenidos a mi casa','Aquí no hay nada que esconder','Mi gente siempre en la zona','Nunca me vas a ver caer',
  'Todo el barrio me conoce','Desde abajo hasta arriba','Y no paro de contar','Los billetes en la mesa','',
  'Segundo verso, ça commence ici',"Les mots d'un autre monde",'Ñandú, œuvre, naïve, çà et là','Fin de la chanson'
].join('\n');

/* ---------------------------------------------------------------- lyrics extraction (HTML) */
test('HTML: complete lyrics, single line breaks, stanza break kept, ads and page chrome removed',()=>{
  assert.equal(extract(fixture('lyrics-page.html')),EXPECTED);
});
test('HTML: same result when the source is minified (no newline after <br>)',()=>{
  const minified=fixture('lyrics-page.html').replace(/<br>\n/g,'<br>').replace(/\n/g,'');
  assert.equal(extract(minified),EXPECTED);
});
test('HTML: ad slot without any ad-like id/class is still removed (embed + almost no text)',()=>{
  const html='<html><body><div id="b5">Line one<br>Line two<br><div style="margin:0"><iframe src="x"></iframe>Advertisement</div>Line three<br>Line four<br>Line five</div></body></html>';
  assert.equal(extract(html),'Line one\nLine two\nLine three\nLine four\nLine five');
});
test('HTML: ad label sitting directly in the lyrics as plain text is removed',()=>{
  const html='<html><body><div id="b5">Line one<br>Line two<br>Publicité<br>Line three<br>Line four</div></body></html>';
  assert.equal(extract(html),'Line one\nLine two\nLine three\nLine four');
});
test('HTML: lyrics split in <p> blocks keep stanza breaks',()=>{
  const html='<html><body><div id="b7"><p>A one<br>A two</p><p>B one<br>B two</p></div></body></html>';
  assert.equal(extract(html),'A one\nA two\n\nB one\nB two');
});
test('HTML: formatting tags inside lines do not split them',()=>{
  const html='<html><body><div id="b7">Hello <i>dear</i> <b>world</b><br>Second <span>line</span> here<br>Third line<br>Fourth line</div></body></html>';
  assert.equal(extract(html),'Hello dear world\nSecond line here\nThird line\nFourth line');
});
test('HTML: first lyrics container wins when a translation container follows',()=>{
  const html='<html><body><div id="b1">Original one<br>Original two<br>Original three</div><div id="b2">Traduction un<br>Traduction deux<br>Traduction trois</div></body></html>';
  assert.equal(extract(html),'Original one\nOriginal two\nOriginal three');
});
test('HTML: alternate layout without bNNN id falls back to the <br>-dense block',()=>{
  const html='<html><body><nav><a href="/">a</a><br><a href="/b">b</a></nav><div class="x">First line of text<br>Second line of text<br>Third line of text<br>Fourth line of text<br>Fifth line of text<br>Sixth line of text</div><footer>Adresse<br>Rue</footer></body></html>';
  assert.equal(extract(html),'First line of text\nSecond line of text\nThird line of text\nFourth line of text\nFifth line of text\nSixth line of text');
});
test('HTML: page without lyrics returns empty (never page chrome)',()=>{
  assert.equal(extract('<html><body><nav><a href="/">Accueil</a><br><a href="/x">X</a></nav><p>Bienvenue sur le site</p></body></html>'),'');
});
test('HTML: bot-wall page returns empty',()=>{
  assert.equal(extract('<html><head><title>Just a moment...</title></head><body><h1>Checking your browser</h1></body></html>'),'');
});
test('HTML-escaped HTML (some readers return it escaped) is handled',()=>{
  const esc=fixture('lyrics-page.html').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
  assert.equal(extract(esc),EXPECTED);
});

const SCRIPTS={
  turkish:['Şımarık','Tarkan',['Şımarık şımarık öptü beni','Ğüzel ıslık çaldı','İstanbul’un gecesi','Işıklar altında']],
  russian:['Хочешь','Земфира',['Хочешь я буду твоей','Ночью и днём','Ты не знаешь меня','Я совсем одна']],
  arabic:['حبيبي','فيروز',['حبيبي يا حبيبي','يا عيوني','ليلى والقمر','يا قلبي']],
  persian:['دوباره','گوگوش',['می‌خواهم تو را','نمی‌دانم چرا','هر شب می‌آیی','در خواب من']],   // contains ZWNJ (U+200C)
  japanese:['Lemon','米津玄師',['夢ならばどれほどよかったでしょう','未だにあなたのことを夢にみる','忘れた物を取りに帰るように','古びた思い出の埃を払う']],
  korean:['봄날','방탄소년단',['보고 싶다 이렇게 말하니까','더 보고 싶다','너희 사진을 보며','억지로 잠을 청해']],
  chinese:['月亮代表我的心','邓丽君',['你问我爱你有多深','我爱你有几分','我的情也真','我的爱也真']],
  hindi:['तेरी मेरी','अरिजीत सिंह',['तेरी मेरी कहानी है','यह जिंदगानी है','हम साथ चलेंगे','हर कदम पर']]
};
for(const [name,[track,artist,rows]] of Object.entries(SCRIPTS)){
  test(`extraction preserves ${name} text exactly (incl. ZWNJ/RTL/combining marks)`,()=>{
    const html=`<html><body><div id="b3">${rows.join('<br>\n')}</div></body></html>`;
    assert.equal(extract(html,track,artist),rows.join('\n'));
  });
}

/* ---------------------------------------------------------------- lyrics extraction (Markdown / plain text) */
test('Markdown (Reader output): same lyrics, ads/metadata/footer removed',()=>{
  assert.equal(extract(fixture('lyrics-page.md')),EXPECTED);
});
test('Markdown: ends at a run of links (related songs) even without a footer line',()=>{
  const md='# WELCOME\n\nThe first line of the song  \nThe second line of the song  \nThe third line of the song  \nThe fourth line of the song\n\n* [A](https://x.test/a)\n* [B](https://x.test/b)\n\nSomething unrelated here';
  assert.equal(extract(md,'WELCOME'),'The first line of the song\nThe second line of the song\nThe third line of the song\nThe fourth line of the song');
});
test('Markdown: single ad link inside the lyrics does not truncate them',()=>{
  const md='# WELCOME\n\nLine one\nLine two\n[Ad](https://ads.example/x)\nLine three\nLine four\nLine five\n\nDroits parole : X';
  assert.equal(extract(md,'WELCOME'),'Line one\nLine two\nLine three\nLine four\nLine five');
});
test('Markdown: backslash escapes are removed, link text kept',()=>{
  const md='# WELCOME\n\nI \\* love \\_you\\_  \nSee [this](https://x.test) line  \nThird line here  \nFourth line here';
  assert.equal(extract(md,'WELCOME'),'I * love _you_\nSee this line\nThird line here\nFourth line here');
});
test('Markdown without a recognisable title heading returns empty rather than guessing',()=>{
  assert.equal(extract('Menu\nRecherche\nUne ligne\nUne autre ligne\nEncore une ligne\nDernière ligne de page'),'');
});
test('Markdown: bot-wall text returns empty',()=>{
  assert.equal(extract('Title: Just a moment...\n\nWarning: Target URL returned error 403: Forbidden\n\nMarkdown Content:\nEnable JavaScript and cookies to continue'),'');
});

/* ---------------------------------------------------------------- candidate discovery */
const urls=(src,base)=>Array.from(app().call('parolesMusiqueCandidates',src,base)).map(c=>c.url);
const P='https://www.paroles-musique.com/';
test('candidates: HTML anchors (relative and absolute)',()=>{
  assert.deepEqual(urls('<a href="/paroles-A-B-lyrics,p1">x</a><a href="https://www.paroles-musique.com/paroles-C-D-lyrics,p2">y</a><a href="/artistes/A,a9">z</a>',P+'recherche-x-paroles,0'),
    [P+'paroles-A-B-lyrics,p1',P+'paroles-C-D-lyrics,p2']);
});
test('candidates: Markdown links never keep the closing parenthesis',()=>{
  assert.deepEqual(urls('* [T - A]('+P+'paroles-A-T-lyrics,p15904757)\n* [U - A]('+P+'paroles-A-U-lyrics,p2).',P),[P+'paroles-A-T-lyrics,p15904757',P+'paroles-A-U-lyrics,p2']);
});
test('candidates: bare URLs and bare relative paths in plain text',()=>{
  assert.deepEqual(urls('see '+P+'paroles-A-B-lyrics,p5. and /paroles-C-D-lyrics,p6, ok',P),[P+'paroles-A-B-lyrics,p5',P+'paroles-C-D-lyrics,p6']);
});
test('candidates: non-Latin and accented slugs (raw or percent-encoded) in Markdown',()=>{
  const md=`[a](${P}paroles-Tarkan-Şımarık-lyrics,p1)\n[b](${P}paroles-Земфира-Хочешь-lyrics,p2)\n[c](${P}paroles-米津玄師-Lemon-lyrics,p3)\n[d](${P}paroles-%EB%B0%A9%ED%83%84-%EB%B4%84%EB%82%A0-lyrics,p4)`;
  assert.equal(urls(md,P).length,4);
});
test('candidates: other hosts, query strings and hashes are ignored/stripped',()=>{
  assert.deepEqual(urls('[x](https://evil.example/paroles-A-B-lyrics,p1) [y]('+P+'paroles-A-B-lyrics,p1?utm=1#top)',P),[P+'paroles-A-B-lyrics,p1']);
});

/* ---------------------------------------------------------------- artist + track matching */
const match=(url,text,track,artist)=>app().call('parolesMusiqueMatch',{url,text},track,artist);
test('match: the example song is accepted',()=>{
  assert.equal(match(P+'paroles-El-Americano-4KT-WELCOME-lyrics,p15904757','','WELCOME','El Americano 4KT').ok,true);
});
test('match: same title by a different artist is rejected (old code accepted it)',()=>{
  assert.equal(match(P+'paroles-Autre-Artiste-WELCOME-lyrics,p999','','WELCOME','El Americano 4KT').ok,false);
});
test('match: same artist, different track is rejected',()=>{
  assert.equal(match(P+'paroles-El-Americano-4KT-Otra-Cancion-lyrics,p1','','WELCOME','El Americano 4KT').ok,false);
});
test('match: percent-encoded Cyrillic, Turkish and CJK slugs',()=>{
  assert.equal(match(encodeURI(P+'paroles-Земфира-Хочешь-lyrics,p2'),'','Хочешь','Земфира').ok,true);
  assert.equal(match(encodeURI(P+'paroles-Tarkan-Şımarık-lyrics,p1'),'','Simarik','Tarkan').ok,true);
  assert.equal(match(encodeURI(P+'paroles-米津玄師-Lemon-lyrics,p3'),'','Lemon','米津玄師').ok,true);
});
test('match: "feat." / remaster decorations on the query title do not break matching',()=>{
  assert.equal(match(P+'paroles-Daft-Punk-One-More-Time-lyrics,p4','','One More Time (feat. Romanthony)','Daft Punk').ok,true);
  assert.equal(match(P+'paroles-Queen-Bohemian-Rhapsody-lyrics,p5','','Bohemian Rhapsody - Remastered 2011','Queen').ok,true);
});
test('match: link text can supply the artist when the slug omits it',()=>{
  assert.equal(match(P+'paroles-Weeknd-Starboy-lyrics,p6','The Weeknd','Starboy','The Weeknd').ok,true);
});

/* ---------------------------------------------------------------- end to end through parolesMusiqueSearch */
const SITE_RE=/^https:\/\/(?:www\.)?paroles-musique\.com\//;
const WALL='<html><head><title>Just a moment...</title></head><body><h1>Checking your browser before accessing the site</h1><p>Enable JavaScript and cookies to continue</p></body></html>';
const exampleSite={pageFor(target,fmt){
  if(/\/recherche-/.test(target))return fmt==='html'?fixture('search-page.html'):fixture('search-page.md');
  if(/\/paroles-El-Americano-4KT-WELCOME-lyrics,p15904757$/.test(target))return fmt==='html'?fixture('lyrics-page.html'):fixture('lyrics-page.md');
  return null;
}};
// modes: direct 'cors'|'ok'; proxy 'dead'|'wall'|'ok'; reader 'html'(honours format header)|'md'(always Markdown)|'dead'
function router(site,{direct='cors',proxy='dead',reader='html'}={}){
  return async(url,opts={})=>{
    const h=opts.headers||{};
    if(SITE_RE.test(url)){return direct==='ok'?{body:site.pageFor(url,'html')??'',status:site.pageFor(url,'html')?200:404}:corsError()}
    if(url.startsWith('https://proxy.cors.dev/')){
      if(proxy==='dead')return{status:502,body:'bad gateway'};
      if(proxy==='wall')return{body:WALL};
      const b=site.pageFor(url.slice(23),'html');return b?{body:b}:{status:404,body:''};
    }
    if(url.startsWith('https://r.jina.ai/')){
      if(reader==='dead')return{status:503,body:''};
      const wantsHtml=/html/i.test(h['X-Return-Format']||h['X-Respond-With']||'');
      const b=site.pageFor(url.slice(18),reader==='html'&&wantsHtml?'html':'md');return b?{body:b}:{status:404,body:''};
    }
    return{status:404,body:''};
  };
}
const search=(a,track='WELCOME',artist='El Americano 4KT',...rest)=>a.call('parolesMusiqueSearch',track,artist,...rest);
const EXAMPLE_URL=P+'paroles-El-Americano-4KT-WELCOME-lyrics,p15904757';

test('e2e: the example song through the HTML reader (proxy dead)',async()=>{
  const a=loadApp(router(exampleSite,{proxy:'dead',reader:'html'}));
  const r=await search(a);
  assert.equal(r.url,EXAMPLE_URL);assert.equal(r.lyrics,EXPECTED);assert.equal(r.provider,'Paroles-Musique');
});
test('e2e: a proxy that answers 200 with a bot wall no longer stops the search (old code: null)',async()=>{
  const a=loadApp(router(exampleSite,{proxy:'wall',reader:'html'}));
  assert.equal((await search(a)).lyrics,EXPECTED);
});
test('e2e: Reader that only returns Markdown (old code: null)',async()=>{
  const a=loadApp(router(exampleSite,{proxy:'dead',reader:'md'}));
  const r=await search(a);
  assert.equal(r.url,EXAMPLE_URL);assert.equal(r.lyrics,EXPECTED);
});
test('e2e: direct access (non-browser runtimes) needs only two requests',async()=>{
  const a=loadApp(router(exampleSite,{direct:'ok'}));
  assert.equal((await search(a)).lyrics,EXPECTED);
  assert.equal(a.log.length,2);
});
test('e2e: the search URL is artist-first, like the site\'s own search page',async()=>{
  const a=loadApp(router(exampleSite,{proxy:'dead',reader:'html'}));
  await search(a);
  assert.equal(a.log[0],P+'recherche-El-Americano-4KT-WELCOME-paroles,0');
});
test('e2e: the transport that worked is tried first on the next lookup',async()=>{
  const a=loadApp(router(exampleSite,{proxy:'dead',reader:'html'}));
  await search(a);const before=a.log.length;
  await search(a);
  assert.ok(a.log[before].startsWith('https://r.jina.ai/'),a.log[before]);
});
test('e2e: only a wrong-artist result exists -> no result, lyrics page never fetched',async()=>{
  const site={pageFor:(t,f)=>/\/recherche-/.test(t)?'<html><body><a href="https://www.paroles-musique.com/">paroles-musique</a><a href="/paroles-Autre-Artiste-WELCOME-lyrics,p999">x</a></body></html>':null};
  const a=loadApp(router(site,{direct:'ok'}));
  assert.equal(await search(a),null);
  assert.ok(!a.log.some(u=>/p999/.test(u)));
});
test('e2e: genuine search page with no hits -> null without exhausting every transport',async()=>{
  const site={pageFor:(t)=>/\/recherche-/.test(t)?'<html><body><a href="https://www.paroles-musique.com/">paroles-musique</a><p>Aucun résultat</p></body></html>':null};
  const a=loadApp(router(site,{direct:'ok'}));
  assert.equal(await search(a),null);
  assert.ok(a.log.length<=3,'requests: '+a.log.length);
});
test('e2e: everything failing is bounded (no 20-request / multi-minute crawl)',async()=>{
  const a=loadApp(async()=>new Error('down'));
  assert.equal(await search(a),null);
  assert.ok(a.log.length<=12,'requests: '+a.log.length);
});
test('e2e: hung network respects the time budget',async()=>{
  const a=loadApp(()=>undefined);
  const t0=Date.now();
  assert.equal(await search(a,'WELCOME','El Americano 4KT',2500),null);
  assert.ok(Date.now()-t0<4500,'took '+(Date.now()-t0)+'ms');
});

// Different artists / languages / href styles prove nothing is tied to the example song.
const CASES=[
  ['Tarkan','Şımarık','raw'],['Земфира','Хочешь','encoded'],['米津玄師','Lemon','encoded'],['방탄소년단','봄날','encoded'],
  ['Fairuz','Habibi','raw'],['Daft Punk','One More Time (feat. Romanthony)','raw'],['Beyoncé','Halo','raw'],['Aya Nakamura','Djadja','raw']
];
for(const [artist,track,hrefStyle] of CASES){
  test(`e2e generic: ${artist} – ${track}`,async()=>{
    const rows=[`${track} verse one`,'Second line of the song','Third line, with punctuation!','Fourth line (really)','','Chorus line one','Chorus line two'];
    const site=fakeSite({artist,track:track.replace(/\s*\(.*\)/,''),hrefStyle,id:4242,
      lyricsHtml:rows.join('<br>')+'<div class="adsbygoogle"><ins>Publicité</ins></div>',
      extraResults:[{p:'/paroles-Someone-Else-Another-lyrics,p7',label:'Another - Someone Else'}]});
    const a=loadApp(router(site,{proxy:'wall',reader:'html'}));
    const r=await search(a,track,artist);
    assert.ok(r,'no result');
    assert.equal(r.url,site.lyricsUrl);
    assert.equal(r.lyrics,rows.join('\n'));
  });
}