import { afterEach, describe, expect, it } from 'vitest';
import { JSDOM } from 'jsdom';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const root = fileURLToPath(new URL('..', import.meta.url));
const sourceFiles = [
  'js/core.js',
  'js/catalog.js',
  'js/lyrics.js',
  'js/media.js'
];
const openDoms = new Set();

function createHarness({ compare = false } = {}) {
  const html = '<!doctype html><html><body>' +
    '<select id="language"><option value="en" selected>English</option></select>' +
    '<div id="status"></div>' +
    (compare ? '<div id="compareMount"></div>' : '') +
    '</body></html>';
  const dom = new JSDOM(html, { url: 'https://lyrics.test/' });
  openDoms.add(dom);

  const sandbox = {
    window: dom.window,
    document: dom.window.document,
    navigator: dom.window.navigator,
    localStorage: dom.window.localStorage,
    sessionStorage: dom.window.sessionStorage,
    DOMParser: dom.window.DOMParser,
    URL: dom.window.URL,
    URLSearchParams,
    AbortController,
    Blob,
    fetch,
    console,
    setTimeout,
    clearTimeout,
    queueMicrotask,
    Intl
  };
  const context = vm.createContext(sandbox);

  for (const file of sourceFiles) {
    const code = readFileSync(join(root, file), 'utf8');
    vm.runInContext(code, context, { filename: file });
  }

  if (compare) {
    const code = readFileSync(join(root, 'js/compare.js'), 'utf8');
    vm.runInContext(code, context, { filename: 'js/compare.js' });
  }

  vm.runInContext(
    'globalThis.__helpers = {' +
      'norm, searchFold, isUsableAlbumTitle, isLyricSectionHeading, ' +
      'normalizeCopyText, cleanGeniusLyricsText, extractBugsLyricsFromPage, sentenceCaseYoutubeLyrics, descriptionToText, ' +
      'youtubeSourceRank, renderYoutubeLyrics, ytCandidates, unboxingRelevance, findUnboxings, isBravoHitsAlbum, isCompilationArtworkTarget, caaScan, originalRecordingArtistNames, secondHandSearch, extractDarkLyricsTrack, darkLyricsLyricsSearch, dcardPostRelevant, dcardSearchQueries, isDcardPostUrl, extractDcardPostUrls, extractDcardImageUrls, dcardSearchIndexedUrls' +
    '};',
    context
  );

  return { dom, context, sandbox, helpers: sandbox.__helpers };
}

afterEach(() => {
  for (const dom of openDoms) dom.window.close();
  openDoms.clear();
});

describe('text and matching helpers', () => {
  it('normalizes Turkish I consistently', () => {
    const { helpers } = createHarness();
    expect(helpers.norm('I Want')).toBe(helpers.norm('i want'));
    expect(helpers.searchFold('İzmir')).toBe('izmir');
  });

  it('accepts short CJK, numeric, and Roman-numeral album names', () => {
    const { helpers } = createHarness();
    for (const title of ['21', '25', 'IV', '달라', '春', 'サビ']) {
      expect(helpers.isUsableAlbumTitle(title, '', true), title).toBe(true);
    }
    expect(helpers.isUsableAlbumTitle('EP', '', true)).toBe(false);
  });

  it('removes every standalone square-bracketed line but preserves round-bracketed lyrics', () => {
    const { helpers } = createHarness();
    for (const line of [
      '[Verse 1]',
      '[브릿지]',
      '[Chorus: Yeji, Lia, Yuna]',
      '[Intro: Yuna]',
      '[Pre-Chorus: Chaeryeong, Yuna, Ryujin]',
      '[Post-Chorus: Ryujin, Lia, Yeji]',
      '[Rap god]',
      '[Kita bersama]'
    ]) {
      expect(helpers.isLyricSectionHeading(line), line).toBe(true);
    }
    expect(helpers.isLyricSectionHeading('(Rap god)')).toBe(false);
    expect(helpers.isLyricSectionHeading('(Kita bersama)')).toBe(false);
    expect(helpers.isLyricSectionHeading('[not a whole line] trailing words')).toBe(false);
  });

  it('preserves LRCLIB timestamps while removing section headings', () => {
    const { helpers } = createHarness();
    const text = '[00:00.00]First line\n[00:12.340]Second line\n[Chorus]Third line\n[01:02.50]Fourth line';
    const normalized = helpers.normalizeCopyText(text);
    expect(normalized).toBe('[00:00.00]First line\n[00:12.340]Second line\nThird line\n[01:02.50]Fourth line');
    expect(normalized).not.toContain('[Chorus]');
    expect(helpers.normalizeCopyText('[00:09.15]\n[00:18.29]   ')).toBe('');
    expect(helpers.normalizeCopyText('[00:05.70] Lyrics\n[00:09.15]\n[00:13.62] Next line'))
      .toBe('[00:05.70] Lyrics\n[00:13.62] Next line');
  });

  it('removes square-bracketed annotations and blank lines while preserving lyric line breaks', () => {
    const { helpers } = createHarness();
    const text = 'First line\n\n[Pre-Chorus: Chaeryeong, Yuna, Ryujin]\n\nSecond line\nक्‍ष stays joined';
    const normalized = helpers.normalizeCopyText(text);
    expect(normalized).toBe('First line\nSecond line\nक्‍ष stays joined');
    expect(normalized).not.toContain('Pre-Chorus');
    expect(normalized).not.toContain('\n\n');
    expect(normalized).toContain('\u200d');
  });

  it('removes Genius section labels even when attached to lyric text', () => {
    const { helpers } = createHarness();
    const text = helpers.cleanGeniusLyricsText(
      'First lyric line\n[Pre-Chorus: Chaeryeong, Yuna, Ryujin]Second lyric line\n[Chorus]Third lyric line',
      'Example song'
    );
    expect(text).toBe('First lyric line\nSecond lyric line\nThird lyric line');
    expect(text).not.toContain('[Pre-Chorus');
  });

  it('does not rewrite normally cased text, but sentence-cases all-caps text', () => {
    const { helpers } = createHarness();
    const mixed = 'McDonald and iPhone are proper names.';
    expect(helpers.sentenceCaseYoutubeLyrics(mixed, 'en')).toBe(mixed);
    expect(helpers.sentenceCaseYoutubeLyrics('HELLO THERE, I NEED YOU RIGHT NOW.', 'en'))
      .toBe('Hello there, I need you right now.');
  });

  it('extracts only the Bugs lyric block and drops the page footer', () => {
    const { helpers } = createHarness();
    const html = [
      '<main>',
      '<p>Bugs 님이 등록해 주신 가사입니다.</p>',
      '<div>DDA DDA LA DDA LA</div>',
      '<div>People look at me and they tell me</div>',
      '<div>외모만 보고 내가 날라리 같대요</div>',
      '<div>So what? 신경 안 써</div>',
      '<h2>이 곡의 영상</h2>',
      '<p>달라달라 영상 대표이미지</p>',
      '<h2>이 곡이 담긴 뮤직PD 앨범</h2>',
      '<p>벚꽃처럼 번지는 오후</p>',
      '<h2>함께 들으면 좋은 곡</h2>',
      '<p>FANCY TWICE</p>',
      '</main>'
    ].join('');
    const lyrics = helpers.extractBugsLyricsFromPage(html);
    expect(lyrics).toBe('DDA DDA LA DDA LA\nPeople look at me and they tell me\n외모만 보고 내가 날라리 같대요\nSo what? 신경 안 써');
    expect(lyrics).not.toContain('이 곡의 영상');
    expect(lyrics).not.toContain('FANCY');
  });

  it('uses inert HTML parsing and removes active content from descriptions', () => {
    const { dom, helpers } = createHarness();
    const fixture = readFileSync(join(root, 'tests/fixtures/untrusted-description.html'), 'utf8');
    const text = helpers.descriptionToText(fixture);
    expect(text).toContain('First verse');
    expect(text).toContain('Second verse');
    expect(text).not.toContain('window.__descriptionExecuted');
    expect(dom.window.__descriptionExecuted).toBeUndefined();
  });

  it('extracts the selected song only from a multi-track DarkLyrics album page', () => {
    const { helpers } = createHarness();
    const html = `
      <h1><a>HIM LYRICS</a></h1>
      <div class="albumlyrics"><h2>EP: "666 Ways To Love" (1997)</h2></div>
      <div class="lyrics">
        <h3><a name="1">1. Stigmata Diaboli</a></h3><br>
        First song line one<br>First song line two<br>First song line three<br>First song line four<br><br>
        <h3><a name="2">2. Wicked Game</a></h3><br>
        The world was on fire, no one could save me but you<br>
        It's strange what desire will make foolish people do<br>
        I'd never dreamed that I'd need somebody like you<br>
        And I'd never dreamed that I'd need somebody like you<br><br>
        <h3><a name="3">3. Dark Sekret Love</a></h3><br>
        For a moment the world turns its back<br>And you let me come closer<br>Though the hearts were filled with fear<br>For this dark sekret love<br><br>
        <div class="thanks">Thanks for corrections.</div>
      </div>`;
    const extracted = helpers.extractDarkLyricsTrack(html, 'Wicked Game');
    expect(extracted.title).toBe('Wicked Game');
    expect(extracted.artist).toBe('HIM');
    expect(extracted.album).toContain('666 Ways To Love');
    expect(extracted.lyrics).toContain('The world was on fire');
    expect(extracted.lyrics).not.toContain('First song line one');
    expect(extracted.lyrics).not.toContain('For a moment the world turns its back');
  });

  it('detects an original recording performer only when it differs from the searched artist', () => {
    const { helpers } = createHarness();
    const artists = helpers.originalRecordingArtistNames([
      {
        work: { title: 'Wicked Game' },
        original: { title: 'Wicked Game', performer: { name: 'Chris Isaak' } }
      },
      {
        work: { title: 'Another Song' },
        original: { title: 'Another Song', performer: { name: 'Different Artist' } }
      },
      {
        work: { title: 'Wicked Game' },
        original: { title: 'Wicked Game', performer: { name: 'HIM' } }
      }
    ], 'HIM', 'Wicked Game');
    expect(artists).toEqual(['Chris Isaak']);
  });

  it('expands a matched SecondHandSongs work into its original and all known cover performances', async () => {
    const { sandbox, helpers } = createHarness();
    const requests = [];
    const performance = {
      uri: '/performance/106077',
      title: "Girl You Know It's True",
      performer: { name: 'Milli Vanilli' },
      works: [{ uri: '/work/106077', title: "Girl You Know It's True" }]
    };
    const work = {
      uri: '/work/106077',
      title: "Girl You Know It's True",
      original: {
        uri: '/performance/209281',
        title: "Girl You Know It's True",
        performer: { name: 'Numarx' },
        date: '1987'
      }
    };
    const versions = [
      { uri: '/performance/149513', title: "Girl You Know It's True", performer: { name: 'Sexton Blake' }, date: '1987' },
      { uri: '/performance/106077', title: "Girl You Know It's True", performer: { name: 'Milli Vanilli' }, date: '1988' },
      { uri: '/performance/106078', title: "Girl You Know It's True", performer: { name: 'Stevie Brock' }, date: '2003-06-10' },
      { uri: '/performance/581101', title: "Girl You Know It's True", performer: { name: 'Leo [NO]' }, date: '2016-02-22' }
    ];
    sandbox.shsFetchPath = async (path, params = {}) => {
      requests.push({ path, params });
      if (path === '/search/performance') return { resultPage: [performance] };
      if (path === '/search/work') return { resultPage: [] };
      if (path === '/performance/106077') return performance;
      if (path === '/work/106077') return work;
      if (path === '/performance/209281') return { ...work.original, covers: versions };
      throw new Error('Unexpected SHS request: ' + path);
    };

    const result = await helpers.secondHandSearch("Girl You Know It's True", 'Milli Vanilli');
    const output = result.box.textContent;

    expect(result).not.toBeNull();
    expect(output).toContain('Numarx');
    expect(output).toContain('Sexton Blake');
    expect(output).toContain('Milli Vanilli');
    expect(output).not.toContain('Stevie Brock');
    expect(output).not.toContain('Leo [NO]');
    expect(result.box.querySelector('a[href="https://secondhandsongs.com/performance/149513"]')).not.toBeNull();
    expect(result.box.querySelector('a[href="https://secondhandsongs.com/performance/106077"]')).not.toBeNull();
    expect(result.box.querySelector('a[href="https://secondhandsongs.com/performance/106078"]')).toBeNull();
    expect(result.box.querySelector('a[href="https://secondhandsongs.com/performance/581101"]')).toBeNull();
    expect(result.originalArtists).toContain('Numarx');
  });

  it('keeps successful SecondHandSongs results when the parallel work search is rate-limited', async () => {
    const { sandbox, helpers } = createHarness();
    const performance = {
      uri: '/performance/106077',
      title: "Girl You Know It's True",
      performer: { name: 'Milli Vanilli' },
      works: []
    };
    sandbox.shsFetchPath = async path => {
      if (path === '/search/performance') return { resultPage: [performance] };
      if (path === '/search/work') {
        const error = new Error('HTTP 429');
        error.status = 429;
        throw error;
      }
      if (path === '/performance/106077') return performance;
      throw new Error('Unexpected SHS request: ' + path);
    };
    const result = await helpers.secondHandSearch("Girl You Know It's True", 'Milli Vanilli');
    expect(result).not.toBeNull();
    expect(result.box.textContent).toContain("Girl You Know It's True");
    expect(result.box.querySelector('a[href="https://secondhandsongs.com/performance/106077"]')).not.toBeNull();
  });

  it('keeps a visible SecondHandSongs section with direct search links when no records are returned', async () => {
    const { sandbox, helpers } = createHarness();
    sandbox.shsFetchPath = async () => ({ resultPage: [] });
    const result = await helpers.secondHandSearch("Unknown Track", 'Unknown Artist');
    expect(result).not.toBeNull();
    expect(result.box.textContent).toContain('No matching SecondHandSongs records');
    expect(result.box.querySelector('a[href*="/search/performance"]')).not.toBeNull();
  });

  it('keeps live MusicBrainz releases eligible for Cover Art Archive booklet scans', async () => {
    const { sandbox, helpers } = createHarness();
    const image = 'https://coverartarchive.org/release/live-booklet/front';
    sandbox.fetch = async () => ({
      ok: true,
      status: 200,
      headers: { get: () => null },
      text: async () => JSON.stringify({
        release: 'https://musicbrainz.org/release/live-booklet',
        images: [{ types: ['Booklet'], image, thumbnails: { '500': image } }]
      })
    });
    const result = await helpers.caaScan([{
      id: 'live-release',
      album: 'Live at Wembley',
      primaryType: 'Album',
      secondaryTypes: ['Live'],
      fmts: ['CD']
    }], []);
    expect(result.items).toHaveLength(1);
    expect(result.items[0].album).toBe('Live at Wembley');
  });

  it('recognizes the Korean lyrics-video sample and leaves ordinary matches usable', () => {
    const { helpers } = createHarness();
    const lyric = helpers.youtubeSourceRank(
      {
        title: 'ITZY (있지) "DALLA DALLA(달라달라)" (Color Coded Lyrics Eng/Rom/Han/가사)',
        author: 'Jaeguchi'
      },
      'ITZY',
      'DALLA DALLA (달라달라)',
      'ko'
    );
    const ordinary = helpers.youtubeSourceRank(
      { title: 'ITZY - DALLA DALLA Official Music Video', author: 'ITZY' },
      'ITZY',
      'DALLA DALLA (달라달라)',
      'ko'
    );
    expect(lyric.lyricsVideo).toBe(true);
    expect(lyric.usable).toBe(true);
    expect(ordinary.lyricsVideo).toBe(false);
    expect(ordinary.usable).toBe(true);
  });

  it('does not call a verified third-party lyrics uploader official, but recognizes the artist VEVO channel', () => {
    const { helpers } = createHarness();
    const thirdParty = helpers.youtubeSourceRank(
      { title: '@BillieEilish - WILDFLOWER (Lyrics)', author: 'Dan Music', verified: true },
      'Billie Eilish', 'WILDFLOWER', 'en'
    );
    const official = helpers.youtubeSourceRank(
      { title: 'Billie Eilish - WILDFLOWER (Official Lyric Video)', author: 'BillieEilishVEVO' },
      'Billie Eilish', 'WILDFLOWER', 'en'
    );
    expect(thirdParty.officialLyric).toBe(false);
    expect(thirdParty.label).toBe('Lyrics video');
    expect(official.artistChannel).toBe(true);
    expect(official.officialLyric).toBe(true);
    expect(official.label).toBe('Official lyric video');
  });

  it('keeps description lyrics and the full video description in separate collapsed dropdowns', async () => {
    const { sandbox, helpers } = createHarness();
    const description = [
      'Lyrics',
      'I have been waiting in the dark',
      'The flowers are growing under my skin',
      'Every little memory comes alive',
      'And I can feel it pulling me in'
    ].join('\n');
    sandbox.ytCandidates = async () => [{
      id: 'wildflower-video',
      title: 'Billie Eilish - WILDFLOWER (Lyrics)',
      author: 'Dan Music',
      verified: true,
      description: '',
      views: 1000,
      base: 'https://instance.test',
      provider: 'invidious'
    }];
    sandbox.ytDetail = async () => ({ description });
    sandbox.ytVideoComments = async () => ({ pinned: null, mostLiked: null, commentsCount: 0 });
    const result = await helpers.renderYoutubeLyrics('WILDFLOWER', 'Billie Eilish', 'en');
    const details = [...result.box.querySelectorAll('details.details')];
    const lyricsDetails = details.find(node => node.querySelector('summary')?.textContent === 'Lyrics');
    const descriptionDetails = details.find(node => node.querySelector('summary')?.textContent === 'Full video description');

    expect(result.found).toBe(true);
    expect(lyricsDetails).not.toBeNull();
    expect(lyricsDetails.open).toBe(false);
    expect(lyricsDetails.querySelector('pre').textContent).toContain('I have been waiting in the dark');
    expect(descriptionDetails).not.toBeNull();
    expect(descriptionDetails.open).toBe(false);
    expect(descriptionDetails.querySelector('pre').textContent).toContain('I have been waiting in the dark');
  });

  it('searches for unboxings using the entered title even without album metadata', async () => {
    const { sandbox, helpers } = createHarness();
    const queries = [];
    sandbox.ytCandidates = async query => {
      queries.push(query);
      return [{
        id: 'rMcio-zIEyM',
        title: 'ITZY Girls Will Be Girls Unboxing',
        author: 'Example channel',
        description: '',
        maxHeight: 1080,
        views: 10000
      }];
    };

    const result = await helpers.findUnboxings([], 'ITZY', 'Girls Will Be Girls');
    expect(queries).toContain('Girls Will Be Girls ITZY unboxing');
    expect(result).not.toBeNull();
  });

  it('returns no section when the unboxing providers find no matching videos', async () => {
    const { sandbox, helpers } = createHarness();
    const queries = [];
    sandbox.ytCandidates = async query => {
      queries.push(query);
      return [];
    };
    const result = await helpers.findUnboxings([], 'Milli Vanilli', 'Girl You Know It\'s True');
    expect(queries).toContain("Girl You Know It's True Milli Vanilli unboxing");
    expect(result).toBeNull();
  });

  it('searches YouTube for a cover track using the original song title and original artist', async () => {
    const { sandbox, helpers } = createHarness();
    const queries = [];
    sandbox.ytCandidates = async query => {
      queries.push(query);
      return [];
    };
    const result = await helpers.renderYoutubeLyrics(
      "Girl You Know It's True",
      'Numarx',
      'en',
      'Cover track detected — searching with original recording: Numarx · YouTube lyrics'
    );
    expect(queries).toContain("Girl You Know It's True Numarx");
    expect(result.videoTitles).toEqual([]);
  });

  it('prioritizes original-artist YouTube videos and excludes the already-searched cover artist', async () => {
    const { sandbox, helpers } = createHarness();
    const queries = [];
    sandbox.ytCandidates = async query => {
      queries.push(query);
      return [
        {
          id: 'milli-official',
          title: "Milli Vanilli - Girl You Know It's True (Official Video)",
          author: 'Milli Vanilli',
          verified: true,
          description: ''
        },
        {
          id: 'milli-live',
          title: "Girl You Know It's True - Milli Vanilli",
          author: 'Milli Vanilli',
          verified: true,
          description: ''
        },
        {
          id: 'numarx-original',
          title: "Numarx - Girl You Know It's True (1987)",
          author: 'SMN Archive',
          description: ''
        },
        {
          id: 'other-version',
          title: "Girl You Know It's True",
          author: 'Other Archive',
          description: ''
        }
      ];
    };
    const result = await helpers.renderYoutubeLyrics(
      "Girl You Know It's True",
      'Numarx',
      'en',
      'Cover track detected — searching with original recording: Numarx · YouTube lyrics',
      { excludeArtists: ['Milli Vanilli'], prioritizeArtist: true }
    );

    expect(queries).toContain("Girl You Know It's True Numarx");
    expect(result.videoTitles[0]).toContain('Numarx - Girl You Know');
    expect(result.videoTitles.some(title => title.includes('Milli Vanilli'))).toBe(false);
    expect(result.box.textContent).toContain('Numarx - Girl You Know');
  });

  it('prefers cleaned album metadata over the searched track title for unboxings', async () => {
    const { sandbox, helpers } = createHarness();
    const queries = [];
    sandbox.ytCandidates = async query => {
      queries.push(query);
      return [{
        id: 'rMcio-zIEyM',
        title: 'ITZY Girls Will Be Girls Unboxing',
        author: 'Example channel',
        description: '',
        maxHeight: 1080,
        views: 10000
      }];
    };
    await helpers.findUnboxings(
      [{ album: '𖡎 ITZY - Girls Will Be Girls' }],
      'ITZY',
      '달라달라 (dalla dalla)'
    );
    expect(queries[0]).toBe('Girls Will Be Girls ITZY unboxing');
    expect(queries.some(query => query.includes('달라달라'))).toBe(false);
    expect(queries.some(query => query.includes('ITZY - Girls Will Be Girls itzy'))).toBe(false);
  });

  it('strips decorative glyphs before artist-prefixed album metadata', async () => {
    const { sandbox, helpers } = createHarness();
    const queries = [];
    sandbox.ytCandidates = async query => {
      queries.push(query);
      return [];
    };
    await helpers.findUnboxings(
      [
        { album: '달라달라 (dalla dalla)' },
        { album: '𖡎 ITZY - Girls Will Be Girls' }
      ],
      'ITZY',
      '달라달라 (dalla dalla)'
    );
    expect(queries[0]).toBe('Girls Will Be Girls ITZY unboxing');
    expect(queries.some(query => query.includes('달라달라'))).toBe(false);
    expect(queries.some(query => query.includes('𖡎'))).toBe(false);
  });

  it('prioritizes the LRCLIB album and excludes a track-title pseudo-album', async () => {
    const { sandbox, helpers } = createHarness();
    const queries = [];
    sandbox.ytCandidates = async query => {
      queries.push(query);
      return [];
    };
    await helpers.findUnboxings(
      [
        { album: '달라달라 (dalla dalla)' },
        { album: '𖡎 ITZY - Girls Will Be Girls' }
      ],
      'ITZY',
      '달라달라 (dalla dalla)'
    );
    expect(queries[0]).toBe('Girls Will Be Girls ITZY unboxing');
    expect(queries.some(query => query.includes('달라달라'))).toBe(false);
    expect(queries.some(query => query.includes('𖡎') || query.includes('ITZY - Girls Will Be Girls itzy'))).toBe(false);
  });

  it('never sends any Bravo Hits album edition to MusicBrainz booklet lookup', async () => {
    const { sandbox, helpers } = createHarness();
    const requested = [];
    sandbox.fetch = async url => {
      requested.push(String(url));
      throw new Error('A Bravo Hits title must never trigger a Cover Art Archive request.');
    };

    const titles = [
      'Bravo Hits 1',
      'Bravo Hits 128',
      'BRAVO-HITS 203',
      'Bravo_Hits 999999',
      '𖡎 Bravo Hits 57 (Deluxe Edition)',
      'Bravo Hits Special Edition'
    ];
    for (const title of titles) {
      expect(helpers.isBravoHitsAlbum(title), title).toBe(true);
      expect(helpers.isCompilationArtworkTarget({ album: title }), title).toBe(true);
    }

    const result = await helpers.caaScan(
      titles.map((album, index) => ({
        id: 'release-' + index,
        album,
        primaryType: 'Album'
      })),
      titles.map((album, index) => ({
        gid: 'group-' + index,
        album,
        primaryType: 'Album'
      }))
    );

    expect(result.checked).toBe(0);
    expect(result.items).toHaveLength(0);
    expect(requested).toHaveLength(0);
  });

  it('also excludes Bravo Hits when the title is nested in MusicBrainz release-group metadata', () => {
    const { helpers } = createHarness();
    expect(helpers.isCompilationArtworkTarget({
      title: 'Some release edition',
      'release-group': { title: 'Bravo Hits 128' }
    })).toBe(true);
  });

  it('accepts the supplied ITZY album-unboxing title through relevance filtering', () => {
    const { helpers } = createHarness();
    const score = helpers.unboxingRelevance(
      { title: 'ITZY Girls Will Be Girls Unboxing', author: 'Example channel', description: '', views: 10000 },
      'Girls Will Be Girls',
      'ITZY',
      'Girls Will Be Girls'
    );
    expect(score).toBeGreaterThan(0);
  });

  it('fetches detail pages only for the requested top candidates', async () => {
    const { context, sandbox, helpers } = createHarness();
    const videos = Array.from({ length: 9 }, (_, index) => ({
      videoId: 'video-' + index,
      title: 'Example Track Artist result ' + index,
      viewCount: 10000 - index
    }));
    sandbox.invidiousSearch = async () => ({
      provider: 'invidious',
      base: 'https://instance.test',
      videos
    });
    sandbox.pipedSearch = async () => ({
      provider: 'piped',
      base: 'https://piped.test',
      videos: []
    });
    const detailed = [];
    sandbox.ytDetail = async (base, provider, video) => {
      detailed.push(video.videoId);
      return {
        id: video.videoId,
        title: video.title,
        author: 'Test channel',
        views: video.viewCount,
        description: '',
        thumb: '',
        maxHeight: 0,
        base,
        provider
      };
    };

    const result = await helpers.ytCandidates('Example Track Artist', 9, 3);
    expect(detailed).toHaveLength(3);
    expect(result).toHaveLength(9);
    expect(result[0].id).toBe('video-0');
    expect(context.__helpers).toBeDefined();
  });
});


describe('Dcard lyric-card discovery', () => {
  it('accepts an artist-matched album unboxing with a lyric card even without the searched track title', () => {
    const { helpers } = createHarness();
    const post = [
      '#開箱 ITZY 迷你六輯 Cheshire limit edition album',
      '內頁部分 Yeji',
      '內容物 五大送的卡',
      '歌詞卡',
      '個人認為有點大張，下次可以弄小張一點'
    ].join('\n');
    expect(helpers.dcardPostRelevant(
      post,
      '달라달라 (dalla dalla)',
      'ITZY',
      ['Girls Will Be Girls']
    )).toBe(true);
  });

  it('rejects an unrelated artist even when a post contains a lyric-card label', () => {
    const { helpers } = createHarness();
    expect(helpers.dcardPostRelevant(
      '# Album unboxing\n歌詞卡',
      '달라달라',
      'ITZY',
      []
    )).toBe(false);
  });

  it('falls back to a CORS search proxy when Jina returns no indexed Dcard links', async () => {
    const { sandbox, helpers } = createHarness();
    const requested = [];
    sandbox.fetch = async url => {
      const requestUrl = String(url);
      requested.push(requestUrl);
      if (requestUrl.includes('r.jina.ai/')) {
        return { ok: true, status: 200, text: async () => 'No indexed Dcard links on this result page.' };
      }
      if (requestUrl.includes('proxy.cors.dev/https://www.google.com/search')) {
        return {
          ok: true,
          status: 200,
          text: async () => '[ITZY album unboxing](https://www.dcard.tw/f/itzy/p/240689377)'
        };
      }
      return { ok: true, status: 200, text: async () => '' };
    };

    const urls = await helpers.dcardSearchIndexedUrls(
      'site:dcard.tw/f/itzy "ITZY" 歌詞卡',
      8,
      'ITZY'
    );

    expect(urls.map(url => url.pathname)).toContain('/f/itzy/p/240689377');
    expect(requested.some(url => url.includes('www.dcard.tw/search'))).toBe(false);
    expect(requested.some(url => url.includes('proxy.cors.dev/https://www.google.com/search'))).toBe(true);
  });

  it('falls back to the CORS search provider after a Dcard index request returns HTTP 429', async () => {
    const { sandbox, helpers } = createHarness();
    let jinaCalls = 0, proxyCalls = 0;
    sandbox.fetch = async url => {
      const requestUrl = String(url);
      if (requestUrl.includes('r.jina.ai/')) {
        jinaCalls++;
        return {
          ok: false,
          status: 429,
          headers: { get: name => name === 'Retry-After' ? '0' : null }
        };
      }
      if (requestUrl.includes('proxy.cors.dev/https://www.google.com/search')) {
        proxyCalls++;
        return {
          ok: true,
          status: 200,
          text: async () => '[ITZY unboxing](https://www.dcard.tw/f/itzy/p/240689377)'
        };
      }
      throw new Error('Unexpected search provider: ' + requestUrl);
    };
    const urls = await helpers.dcardSearchIndexedUrls(
      'site:dcard.tw/f/itzy "ITZY" 歌詞卡', 8, 'ITZY'
    );
    expect(jinaCalls).toBe(1);
    expect(proxyCalls).toBe(1);
    expect(urls.map(url => url.pathname)).toContain('/f/itzy/p/240689377');
  });

  it('extracts root Dcard post URLs from search results and normalizes reply links', () => {
    const { helpers } = createHarness();
    const html = '<a href="/f/itzy/p/240689377">Album unboxing</a>' +
      '<a href="/f/itzy/p/237846816/b/14">Reply URL</a>';
    const urls = helpers.extractDcardPostUrls(html);
    expect(urls.map(url => url.pathname)).toContain('/f/itzy/p/240689377');
    expect(urls.map(url => url.pathname)).toContain('/f/itzy/p/237846816');
  });

  it('normalizes Dcard comment URLs to their parent post', () => {
    const { helpers } = createHarness();
    const replyUrl = new URL('https://www.dcard.tw/f/itzy/p/237846816/b/14');
    expect(helpers.isDcardPostUrl(replyUrl)).toBe(true);
    expect(replyUrl.pathname).toBe('/f/itzy/p/237846816');
  });

  it('matches lyric books and lyric paper in Dcard album posts', () => {
    const { helpers } = createHarness();
    expect(helpers.dcardPostRelevant(
      '# ITZY album unboxing\n裡面有一本小小的歌詞本',
      '달라달라',
      'ITZY',
      []
    )).toBe(true);
  });

  it('extracts the Dcard megapx image asset used by lyric-card posts', () => {
    const { helpers } = createHarness();
    const image = 'https://megapx-assets.dcard.tw/images/78c397e7-5b9f-47a7-8118-7df5c4a9472c/1280.jpeg';
    expect(helpers.extractDcardImageUrls('<img src="' + image + '">')).toContain(image);
  });

  it('prioritizes artist-level Dcard lyric-card searches before track-only queries', () => {
    const { helpers } = createHarness();
    const queries = helpers.dcardSearchQueries(
      '달라달라 (dalla dalla)',
      'ITZY',
      ['Girls Will Be Girls']
    );
    expect(queries[0]).toContain('site:dcard.tw/f/itzy');
    expect(queries[0]).toContain('歌詞卡');
    expect(queries.some(query => query.includes('"Girls Will Be Girls"'))).toBe(true);
  });
});

describe('comparison widget', () => {
  it('compares line changes and only enables copy after a comparison', () => {
    const { dom } = createHarness({ compare: true });
    const widget = dom.window.document.querySelector('.compare-widget');
    const inputA = widget.querySelector('[data-input="a"]');
    const inputB = widget.querySelector('[data-input="b"]');
    const compare = widget.querySelector('[data-action="compare"]');
    const copy = widget.querySelector('[data-action="copy"]');

    expect(copy.disabled).toBe(true);
    inputA.value = 'same line\nold line\n';
    inputB.value = 'same line\nnew line\n';
    inputA.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
    inputB.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
    compare.click();

    expect(copy.disabled).toBe(false);
    expect(widget.querySelector('[data-change-items]').textContent).toContain('old line');
    expect(widget.querySelector('[data-change-items]').textContent).toContain('new line');

    inputB.value = 'changed again';
    inputB.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
    expect(copy.disabled).toBe(true);
    expect(copy.textContent).toBe('Copy compared texts');
  });

  it('uses bounded fallback for a very long single-line replacement', () => {
    const { dom } = createHarness({ compare: true });
    const widget = dom.window.document.querySelector('.compare-widget');
    widget.querySelector('[data-input="a"]').value = 'a'.repeat(1500);
    widget.querySelector('[data-input="b"]').value = 'b'.repeat(1500);
    widget.querySelector('[data-action="compare"]').click();

    expect(widget.querySelector('[data-change-items]').textContent).toContain('Difference 1');
    expect(widget.querySelector('[data-output="a"]').textContent.length).toBeGreaterThan(1000);
  });
});
