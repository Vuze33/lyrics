'use strict';
function createCompareWidget(){
 const widget=E('details','compare-widget');
 widget.innerHTML=
  '<summary>Compare lyrics</summary>'+
  '<div class="compare-body">'+
   '<div class="compare-input-grid">'+
    '<section class="compare-side"><div class="compare-side-head">Lyrics A <span class="compare-count" data-count="a">0 characters</span></div><textarea class="compare-textarea" data-input="a" placeholder="Paste lyrics A…" aria-label="Lyrics A" spellcheck="false"></textarea></section>'+
    '<section class="compare-side"><div class="compare-side-head">Lyrics B <span class="compare-count" data-count="b">0 characters</span></div><textarea class="compare-textarea" data-input="b" placeholder="Paste lyrics B…" aria-label="Lyrics B" spellcheck="false"></textarea></section>'+
   '</div>'+
   '<div class="compare-controls">'+
    '<button type="button" class="compare-primary" data-action="compare">Compare</button>'+
    '<button type="button" class="compare-primary" data-action="alphabet">Check Alphabet</button>'+
    '<button type="button" data-action="copy">Copy compared texts</button>'+
    '<button type="button" data-action="clear">Clear</button>'+
    '<label class="compare-option"><input type="checkbox" data-option="space"> Ignore whitespace</label>'+
    '<label class="compare-option"><input type="checkbox" data-option="punct"> Ignore punctuation</label>'+
    '<label class="compare-option"><input type="checkbox" data-option="marks"> Show whitespace marks</label>'+
   '</div>'+
   '<div class="compare-summary" data-stats></div>'+
   '<div class="compare-confusables" data-confusables aria-live="polite"><div class="compare-change-head">Alphabet check</div><div class="compare-confusable-items"><span class="empty">Paste lyrics and press Check Alphabet to scan for Cyrillic look-alike characters.</span></div></div>'+
   '<div class="compare-legend"><span><i class="compare-swatch" style="background:#fde2e0"></i>Removed from A</span><span><i class="compare-swatch" style="background:#d9f7df"></i>Added in B</span><span><i class="compare-swatch" style="background:#fff3d6"></i>Extra repeat</span><span class="compare-legend-note"><span>Whitespace symbols appear when enabled.</span><button id="cacheVersion" type="button" aria-label="Asset cache version" title="Click to copy cache version"></button></span></div>'+
   '<div class="compare-diff-grid">'+
    '<section class="compare-diff-panel"><div class="compare-diff-title">A — original <span class="compare-diff-count" data-diff-count="a"></span></div><div class="compare-output" data-output="a"><span class="empty">Paste both lyrics and press Compare.</span></div></section>'+
    '<section class="compare-diff-panel"><div class="compare-diff-title">B — comparison <span class="compare-diff-count" data-diff-count="b"></span></div><div class="compare-output" data-output="b"><span class="empty">Paste both lyrics and press Compare.</span></div></section>'+
   '</div>'+
   '<div class="compare-change-list"><div class="compare-change-head">Exact change list <span class="compare-diff-count" data-change-total></span></div><div class="compare-change-items" data-change-items><span class="empty">Differences will appear here.</span></div></div>'+
  '</div>';

 const q=s=>widget.querySelector(s);
 const inputA=q('[data-input="a"]'),inputB=q('[data-input="b"]');
 const outputA=q('[data-output="a"]'),outputB=q('[data-output="b"]');
 const stats=q('[data-stats]'),changeItems=q('[data-change-items]');
 const segmenter=(typeof Intl!=='undefined'&&Intl.Segmenter)?new Intl.Segmenter(undefined,{granularity:'grapheme'}):null;
 const split=text=>segmenter?Array.from(segmenter.segment(text),x=>x.segment):Array.from(text);
 let lastOps=[],hasCompared=false;
 const copyButton=q('[data-action="copy"]');copyButton.disabled=true;
 function count(){
  q('[data-count="a"]').textContent=split(inputA.value).length.toLocaleString()+' characters';
  q('[data-count="b"]').textContent=split(inputB.value).length.toLocaleString()+' characters';
 }
 function tokenKey(token){
  let value=String(token).normalize('NFKC').replace(/[’‘ʼ＇]/gu,"'").toLowerCase();
  if(/^\s+$/u.test(value)){
   if(q('[data-option="space"]').checked)return '\u0000IGNORED_SPACE';
   // Treat a visual line wrap and a normal word separator as equivalent.
   // The number of whitespace characters is still compared.
   if(value===' '||value==='\n'||value==='\r'||value==='\r\n')return '\u0000LINE_LAYOUT';
  }
  if(q('[data-option="punct"]').checked&&/^\p{P}+$/u.test(value))return '\u0000IGNORED_PUNCT';
  return value;
 }
 function backtrack(trace,a,b){
  let x=a.length,y=b.length,ops=[];
  for(let d=trace.length-1;d>=0;d--){
   const v=trace[d],k=x-y;let prevK;
   if(k===-d||(k!==d&&(v.get(k-1)??-Infinity)<(v.get(k+1)??-Infinity)))prevK=k+1;
   else prevK=k-1;
   const prevX=v.get(prevK)??0,prevY=prevX-prevK;
   while(x>prevX&&y>prevY){ops.push({t:'eq',a:a[x-1],b:b[y-1]});x--;y--}
   if(d===0)break;
   if(x===prevX){ops.push({t:'add',s:b[y-1]});y--}
   else{ops.push({t:'del',s:a[x-1]});x--}
  }
  return ops.reverse();
 }
 function myersDiff(left,right,keyOf,maxDistance){
  const n=left.length,m=right.length,max=Math.min(n+m,maxDistance);
  const v=new Map([[1,0]]),trace=[];
  for(let d=0;d<=max;d++){
   trace.push(new Map(v));
   for(let k=-d;k<=d;k+=2){
    let x;
    if(k===-d||(k!==d&&(v.get(k-1)??-Infinity)<(v.get(k+1)??-Infinity)))x=v.get(k+1)??0;
    else x=(v.get(k-1)??0)+1;
    let y=x-k;
    while(x<n&&y<m&&keyOf(left[x])===keyOf(right[y])){x++;y++}
    v.set(k,x);
    if(x>=n&&y>=m)return backtrack(trace,left,right);
   }
  }
  return null;
 }
 function makeDiff(a,b){
  const fallback=()=>[
   ...a.map(token=>({t:'del',s:token})),
   ...b.map(token=>({t:'add',s:token}))
  ];
  if(a.length+b.length>20000)return fallback();
  const lineRanges=tokens=>{
   const rows=[];let start=0;
   for(let i=0;i<tokens.length;i++){
    if(tokens[i]==='\n'||tokens[i]==='\r'||tokens[i]==='\r\n'){
     rows.push(tokens.slice(start,i+1));start=i+1;
    }
   }
   if(start<tokens.length)rows.push(tokens.slice(start));
   return rows;
  };
  const leftLines=lineRanges(a),rightLines=lineRanges(b);
  const isBlankLine=line=>{
   const text=line.join('').replace(/(?:\r\n|\r|\n)$/u,'');
   return /^\s*$/u.test(text);
  };
  const meaningfulLeft=leftLines.filter(line=>!isBlankLine(line));
  const meaningfulRight=rightLines.filter(line=>!isBlankLine(line));
  const collectBlankLines=lines=>{
   const map=new Map();let boundary=0;
   lines.forEach(line=>{
    if(isBlankLine(line)){
     if(!map.has(boundary))map.set(boundary,[]);
     map.get(boundary).push(line);
    }else boundary++;
   });
   return map;
  };
  const blankA=collectBlankLines(leftLines),blankB=collectBlankLines(rightLines);
  const lineKey=line=>line.map(tokenKey).join('');
  const lineOps=myersDiff(meaningfulLeft,meaningfulRight,lineKey,240);
  if(!lineOps)return fallback();
  const core=[];
  const appendCharDiff=(left,right)=>{
   if(left.length+right.length>900){
    core.push(...left.map(token=>({t:'del',s:token})),...right.map(token=>({t:'add',s:token})));
    return;
   }
   const ops=myersDiff(left,right,tokenKey,360);
   if(ops)core.push(...ops);
   else core.push(...left.map(token=>({t:'del',s:token})),...right.map(token=>({t:'add',s:token})));
  };
  for(let i=0;i<lineOps.length;){
   if(lineOps[i].t==='eq'){
    appendCharDiff(lineOps[i].a,lineOps[i].b);
    i++;continue;
   }
   const deleted=[],added=[];
   while(i<lineOps.length&&lineOps[i].t!=='eq'){
    const op=lineOps[i++];
    if(op.t==='del')deleted.push(...op.s);
    else added.push(...op.s);
   }
   appendCharDiff(deleted,added);
  }
  const output=[];
  let leftLine=0,rightLine=0;
  const isLineBreak=token=>token==='\n'||token==='\r'||token==='\r\n';
  const appendBlankRows=(side,boundary)=>{
   const map=side==='a'?blankA:blankB;
   const rows=map.get(boundary)||[];
   rows.forEach(row=>row.forEach(token=>output.push({t:side==='a'?'skipA':'skipB',s:token})));
   map.delete(boundary);
  };
  appendBlankRows('a',0);appendBlankRows('b',0);
  core.forEach(op=>{
   output.push(op);
   if(op.t==='eq'){
    if(isLineBreak(op.a)){leftLine++;appendBlankRows('a',leftLine)}
    if(isLineBreak(op.b)){rightLine++;appendBlankRows('b',rightLine)}
   }else if(op.t==='del'&&isLineBreak(op.s)){
    leftLine++;appendBlankRows('a',leftLine);
   }else if(op.t==='add'&&isLineBreak(op.s)){
    rightLine++;appendBlankRows('b',rightLine);
   }
  });
  return output;
 }
 function esc(text){return String(text).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]))}
 function visible(token){
  if(!q('[data-option="marks"]').checked)return esc(token);
  if(token===' ')return '<span class="compare-ws" title="Space">·</span>';
  if(token==='\t')return '<span class="compare-ws" title="Tab">⇥</span>';
  if(token==='\n')return '<span class="compare-ws" title="Line feed">↵</span>\n';
  if(token==='\r')return '<span class="compare-ws" title="Carriage return">␍</span>';
  if(token==='\r\n')return '<span class="compare-ws" title="CRLF line ending">␍↵</span>\n';
  if(/^\s+$/u.test(token))return '<span class="compare-ws">'+esc(token).replace(/ /g,'·').replace(/\t/g,'⇥')+'</span>';
  return esc(token);
 }
 function buildLineStates(a,b){
  // Match words across the complete lyric, not line by line. This prevents
  // merged lines, moved ad-libs and parenthetical vocals from colouring
  // otherwise identical text as a full-line mismatch.
  const extractWords=tokens=>{
   const words=[];let start=-1,key='',depth=0,wordParenthetical=false;
   for(let i=0;i<=tokens.length;i++){
    const token=i<tokens.length?tokens[i]:'';
    if(token==='('||token===')'||i===tokens.length||!/[\p{L}\p{N}\p{M}]/u.test(token)){
     if(start>=0){
      words.push({start,end:i,key:key.normalize('NFKC').toLowerCase(),parenthetical:wordParenthetical});
      start=-1;key='';
     }
     if(token==='(')depth++;
     else if(token===')'&&depth>0)depth--;
    }else{
     if(start<0){start=i;wordParenthetical=depth>0;}
     key+=token;
    }
   }
   return words;
  };
  const lineStarts=tokens=>{
   const starts=new Array(tokens.length).fill(0);let current=0;
   for(let i=0;i<tokens.length;i++){
    starts[i]=current;
    if(tokens[i]==='\n'||tokens[i]==='\r'||tokens[i]==='\r\n')current=i+1;
   }
   return starts;
  };
  const wordsA=extractWords(a),wordsB=extractWords(b);
  const statusA=new Array(a.length).fill('changed');
  const statusB=new Array(b.length).fill('changed');
  const startsA=lineStarts(a),startsB=lineStarts(b);
  const countWords=words=>{
   const counts=new Map();
   words.forEach(word=>counts.set(word.key,(counts.get(word.key)||0)+1));
   return counts;
  };
  const countsA=countWords(wordsA),countsB=countWords(wordsB);
  const markWord=(status,word,state)=>{
   for(let i=word.start;i<word.end;i++)status[i]=state;
  };
  const wordOps=myersDiff(
   wordsA,wordsB,word=>word.key,
   Math.min(wordsA.length+wordsB.length,1200)
  );
  if(wordOps){
   wordOps.forEach(op=>{
    if(op.t==='eq'){
     markWord(statusA,op.a,'matched');
     markWord(statusB,op.b,'matched');
    }else if(op.t==='del'){
     // Yellow is only for a repeated occurrence when the same word exists
     // on both sides and this side has more occurrences.
     markWord(statusA,op.s,(countsB.get(op.s.key)||0)>0&&(countsA.get(op.s.key)||0)>(countsB.get(op.s.key)||0)?'duplicate':'changed');
    }else{
     markWord(statusB,op.s,(countsA.get(op.s.key)||0)>0&&(countsB.get(op.s.key)||0)>(countsA.get(op.s.key)||0)?'duplicate':'changed');
    }
   });
  }else{
   // Safe fallback for unusually large edits: match identical word occurrences
   // by their text, even when their order or line placement has changed.
   const available=new Map();
   wordsB.forEach(word=>{
    if(!available.has(word.key))available.set(word.key,[]);
    available.get(word.key).push(word);
   });
   wordsA.forEach(word=>{
    const candidates=available.get(word.key);
    if(candidates&&candidates.length){
     const other=candidates.shift();
     markWord(statusA,word,'matched');
     markWord(statusB,other,'matched');
    }
   });
   wordsA.forEach(word=>{
    if(!statusA.slice(word.start,word.end).includes('matched')&&
       (countsB.get(word.key)||0)>0&&
       (countsA.get(word.key)||0)>(countsB.get(word.key)||0))
     markWord(statusA,word,'duplicate');
   });
   wordsB.forEach(word=>{
    if(!statusB.slice(word.start,word.end).includes('matched')&&
       (countsA.get(word.key)||0)>0&&
       (countsB.get(word.key)||0)>(countsA.get(word.key)||0))
     markWord(statusB,word,'duplicate');
   });
  }
  // Parenthetical ad-libs can move when separate lines are consolidated.
  // If the same parenthetical word exists on both sides, keep it matched.
  const availableAdlibs=new Map();
  wordsB.forEach(word=>{
   if(word.parenthetical&&statusB[word.start]!=='matched'){
    if(!availableAdlibs.has(word.key))availableAdlibs.set(word.key,[]);
    availableAdlibs.get(word.key).push(word);
   }
  });
  wordsA.forEach(word=>{
   if(!word.parenthetical||statusA[word.start]==='matched')return;
   const candidates=availableAdlibs.get(word.key);
   if(candidates&&candidates.length){
    const other=candidates.shift();
    markWord(statusA,word,'matched');
    markWord(statusB,other,'matched');
   }
  });
  // Line breaks are layout, not lyric content. Actual spaces between words
  // remain comparable, including missing or duplicated spaces.
  a.forEach((token,i)=>{
   if(token==='\n'||token==='\r'||token==='\r\n')statusA[i]='matched';
  });
  b.forEach((token,i)=>{
   if(token==='\n'||token==='\r'||token==='\r\n')statusB[i]='matched';
  });
  return{
   a:{status:statusA,lineStart:startsA},
   b:{status:statusB,lineStart:startsB}
  };
 }
 function renderSide(ops,side,lineState,otherLineState){
  let html='',marked=0;const softLines=new Set();let cursor=0,otherCursor=0;
  const isA=side==='a';
  for(let i=0;i<ops.length;){
   const op=ops[i++];
   if(op.t==='eq'){
    html+=visible(isA?op.a:op.b);cursor++;otherCursor++;
   }else if(op.t==='skipA'){
    if(isA){html+=visible(op.s);cursor++}else otherCursor++;
   }else if(op.t==='skipB'){
    if(!isA){html+=visible(op.s);cursor++}else otherCursor++;
   }else if((isA&&op.t==='del')||(!isA&&op.t==='add')){
    const state=lineState.status[cursor]||'changed';
    const line=lineState.lineStart[cursor]??cursor;cursor++;
    if(state==='matched'&&!/\p{P}/u.test(op.s)){html+=visible(op.s);continue}
    if(state==='duplicate'&&!/\p{P}/u.test(op.s)){
     html+='<span class="compare-soft">'+visible(op.s)+'</span>';softLines.add(line);continue;
    }
    html+='<span class="'+(isA?'compare-removed':'compare-added')+'">'+visible(op.s)+'</span>';marked++;
   }else if((isA&&op.t==='add')||(!isA&&op.t==='del')){
    const otherType=op.t,startOther=otherCursor,missing=[op.s];otherCursor++;
    while(i<ops.length&&ops[i].t===otherType){missing.push(ops[i++].s);otherCursor++}
    if(!isA){
     const phrase=missing.join('');
     const sourceState=otherLineState.status[startOther]||'changed';
     const wordCount=(phrase.match(/[\p{L}\p{N}]+/gu)||[]).length;

    }
   }
  }
  return{html,marked,softLines:softLines.size};
 }
 function advance(pos,token){return token==='\r\n'||token==='\n'||token==='\r'?{line:pos.line+1,col:1}:{line:pos.line,col:pos.col+1}}
 function showToken(text){return split(text).map(ch=>ch===' '?'·':ch==='\t'?'⇥':ch==='\n'?'↵':ch==='\r'?'␍':ch==='\r\n'?'␍↵':ch).join('')}
 function lrclibTimedLines(){
  const source=String(activeLrclibSyncedLyrics||'');
  if(!source)return[];
  const rows=[];
  for(const raw of source.split(/\r\n?|\n/)){
   const stamps=[...raw.matchAll(/\[(\d{1,3}:\d{2}(?:\.\d{1,3})?)\]/g)].map(match=>'['+match[1]+']');
   if(!stamps.length)continue;
   const text=raw.replace(/\[\d{1,3}:\d{2}(?:\.\d{1,3})?\]/g,'').replace(/\s+/g,' ').trim();
   if(text)rows.push({time:stamps[0],text});
  }
  return rows;
 }
 function lrclibLineKey(value){
  return String(value||'').normalize('NFKC').replace(/[’‘ʼ＇]/gu,"'").toLowerCase()
   .replace(/[^\p{L}\p{N}]+/gu,' ').trim();
 }
 function lrclibTimestampForLine(text,lineNumber,timedLines){
  if(!timedLines.length)return'';
  const target=String(text||'').split(/\r\n?|\n/)[Math.max(0,lineNumber-1)]||'';
  const key=lrclibLineKey(target);
  if(!key)return'';
  const words=[...new Set(key.split(/\s+/).filter(Boolean))];
  if(!words.length)return'';
  let best=null;
  timedLines.forEach((row,index)=>{
   const candidate=lrclibLineKey(row.text);
   if(!candidate)return;
   if(candidate===key){
    const distance=Math.abs(index-(lineNumber-1));
    if(!best||best.score<1||(best.score===1&&distance<best.distance))best={time:row.time,score:1,distance};
    return;
   }
   const candidateWords=[...new Set(candidate.split(/\s+/).filter(Boolean))];
   const shared=words.filter(word=>candidateWords.includes(word)).length;
   if(shared<2)return;
   const score=(2*shared)/(words.length+candidateWords.length);
   const distance=Math.abs(index-(lineNumber-1));
   if(!best||score>best.score||(score===best.score&&distance<best.distance))best={time:row.time,score,distance};
  });
  return best&&best.score>=0.66?best.time:'';
 }
 function renderChanges(ops,lineStates){
  changeItems.replaceChildren();
  const timedLines=lrclibTimedLines();
  const sourceA=inputA.value,sourceB=inputB.value;
  let posA={line:1,col:1},posB={line:1,col:1},cursorA=0,cursorB=0,groups=[],ignoredMoved=0;
  for(let i=0;i<ops.length;){
   if(ops[i].t==='eq'){
    posA=advance(posA,ops[i].a);posB=advance(posB,ops[i].b);cursorA++;cursorB++;i++;continue;
   }
   if(ops[i].t==='skipA'){
    posA=advance(posA,ops[i].s);cursorA++;i++;continue;
   }
   if(ops[i].t==='skipB'){
    posB=advance(posB,ops[i].s);cursorB++;i++;continue;
   }
   const startA={...posA},startB={...posB},del=[],add=[],delSoft=[],addSoft=[];
   while(i<ops.length&&ops[i].t!=='eq'&&ops[i].t!=='skipA'&&ops[i].t!=='skipB'){
    const op=ops[i++];
    if(op.t==='del'){
     const state=lineStates.a.status[cursorA]||'changed';cursorA++;
     if(state==='matched'&&!/\p{P}/u.test(op.s))ignoredMoved++;
     else if(state==='duplicate'&&!/\p{P}/u.test(op.s))delSoft.push(op.s);
     else del.push(op.s);
     posA=advance(posA,op.s);
    }else{
     const state=lineStates.b.status[cursorB]||'changed';cursorB++;
     if(state==='matched'&&!/\p{P}/u.test(op.s))ignoredMoved++;
     else if(state==='duplicate'&&!/\p{P}/u.test(op.s))addSoft.push(op.s);
     else add.push(op.s);
     posB=advance(posB,op.s);
    }
   }
   if(del.length||add.length||delSoft.length||addSoft.length)groups.push({startA,startB,del:del.join(''),add:add.join(''),delSoft:delSoft.join(''),addSoft:addSoft.join('')});
  }
  q('[data-change-total]').textContent=groups.length?groups.length+' difference group(s)':'';
  if(!groups.length){
   changeItems.appendChild(E('span','empty',ignoredMoved?'No text changes. Matching lines are treated as the same regardless of placement.':'No differences found. The texts are identical.'));
   return{ignoredMoved};
  }
  groups.forEach((group,index)=>{
   const row=E('div','compare-change-item');
   const onlySoft=!group.del&&!group.add;
   row.appendChild(E('strong','',onlySoft?'Repeat-count difference '+(index+1):'Difference '+(index+1)));
   if(group.del){
    const time=lrclibTimestampForLine(sourceA,group.startA.line,timedLines);
    const line=E('div');line.appendChild(E('span','compare-pos','A · '+(time?time+' ':'')+'line '+group.startA.line+', column '+group.startA.col+' — removed: '));
    line.appendChild(E('span','compare-minus',showToken(group.del)));row.appendChild(line);
   }
   if(group.add){
    const time=lrclibTimestampForLine(sourceB,group.startB.line,timedLines);
    const line=E('div');line.appendChild(E('span','compare-pos','B · '+(time?time+' ':'')+'line '+group.startB.line+', column '+group.startB.col+' — added: '));
    line.appendChild(E('span','compare-plus',showToken(group.add)));row.appendChild(line);
   }
   if(group.delSoft){
    const line=E('div');line.appendChild(E('span','compare-pos','A · extra occurrence: '));
    line.appendChild(E('span','compare-soft-change',showToken(group.delSoft)));row.appendChild(line);
   }
   if(group.addSoft){
    const line=E('div');line.appendChild(E('span','compare-pos','B · extra occurrence: '));
    line.appendChild(E('span','compare-soft-change',showToken(group.addSoft)));row.appendChild(line);
   }
   changeItems.appendChild(row);
  });
  return{ignoredMoved};
 }
 function plainSide(ops,side){
  let text='';
  for(const op of ops){
   if(op.t==='eq')text+=side==='a'?op.a:op.b;
   else if((side==='a'&&op.t==='del')||(side==='b'&&op.t==='add')||(side==='a'&&op.t==='skipA')||(side==='b'&&op.t==='skipB'))text+=op.s;
  }
  return text;
 }
 const cyrillicLookalikes=new Map([
  ['а','a'],['е','e'],['о','o'],['р','p'],['с','c'],['у','y'],['х','x'],
  ['к','k'],['м','m'],['т','t'],['в','b'],['н','h'],['і','i'],['ј','j'],
  ['ѕ','s'],['ԁ','d'],['ԛ','q'],['һ','h'],['ӏ','l']
 ]);
 function renderConfusables(){
  const root=q('[data-confusables]');
  const list=root.querySelector('.compare-confusable-items');
  list.replaceChildren();
  list.classList.add('compare-alphabet-preview-grid');
  let total=0;
  const sides=[['A',inputA.value],['B',inputB.value]];
  sides.forEach(([side,value])=>{
   const panel=E('section','compare-alphabet-preview-panel');
   const body=E('div','compare-alphabet-preview-text');
   let line=1,column=1,sideCount=0,rendered='';
   for(const char of value){
    const latin=cyrillicLookalikes.get(char.toLowerCase());
    if(latin){
     const code=char.codePointAt(0).toString(16).toUpperCase().padStart(4,'0');
     const title='Cyrillic U+'+code+' → Latin '+JSON.stringify(latin)+' · line '+line+', column '+column;
     rendered+='<mark class="compare-alphabet-highlight" title="'+esc(title)+'">'+esc(char)+'</mark>';
     sideCount++;total++;
    }else rendered+=esc(char);
    if(char==='\n'){line++;column=1}else column++;
   }
   const heading=E('div','compare-alphabet-preview-title','Lyrics '+side+' · '+sideCount+' found');
   if(value)body.innerHTML=rendered;
   else body.appendChild(E('span','empty','No text provided.'));
   panel.append(heading,body);
   list.appendChild(panel);
  });
  root.querySelector('.compare-change-head').textContent='Cyrillic look-alike characters · '+total+' found';
  if(!inputA.value&&!inputB.value){
   list.classList.remove('compare-alphabet-preview-grid');
   list.replaceChildren(E('span','empty','Paste lyrics and press Check Alphabet to scan for Cyrillic look-alike characters.'));
  }
 }
 function refreshConfusables(){
  const root=q('[data-confusables]');
  root.querySelector('.compare-change-head').textContent='Alphabet check';
  root.querySelector('.compare-confusable-items').classList.remove('compare-alphabet-preview-grid');
  root.querySelector('.compare-confusable-items').innerHTML='<span class="empty">Text changed. Press Check Alphabet to scan again.</span>';
 }
 function checkAlphabet(){
  renderConfusables();
 }

 function compare(){
  const a=split(inputA.value),b=split(inputB.value);
  if(!inputA.value&&!inputB.value){
   lastOps=[];hasCompared=false;copyButton.disabled=true;
   outputA.innerHTML=outputB.innerHTML='<span class="empty">Paste both lyrics and press Compare.</span>';
   changeItems.innerHTML='<span class="empty">Differences will appear here.</span>';
   q('[data-change-total]').textContent='';stats.textContent='';
   q('[data-diff-count="a"]').textContent='';q('[data-diff-count="b"]').textContent='';
   return;
  }
  lastOps=makeDiff(a,b);hasCompared=true;copyButton.disabled=false;
  const lineStates=buildLineStates(a,b);
  const ra=renderSide(lastOps,'a',lineStates.a,lineStates.b),rb=renderSide(lastOps,'b',lineStates.b,lineStates.a);
  outputA.innerHTML=ra.html||'<span class="empty">(empty)</span>';
  outputB.innerHTML=rb.html||'<span class="empty">(empty)</span>';
  const changeInfo=renderChanges(lastOps,lineStates);
  const removed=ra.marked,added=rb.marked,repeated=ra.softLines+rb.softLines;
  stats.textContent='A: '+a.length.toLocaleString()+' · B: '+b.length.toLocaleString()+' characters · '+removed+' removed · '+added+' added'+(repeated?' · '+repeated+' extra repeated line(s)':'')+(changeInfo.ignoredMoved?' · line placement ignored':'')+(removed===0&&added===0&&repeated===0?' · No text changes':'');
  q('[data-diff-count="a"]').textContent=removed?removed+' removed':'';
  q('[data-diff-count="b"]').textContent=added?added+' added':'';
 }
 function clear(){
  inputA.value='';inputB.value='';count();compare();refreshConfusables();
  stats.textContent='';
 }
 async function copy(){
  if(!hasCompared)return;
  const text='=== LYRICS A ===\n'+plainSide(lastOps,'a')+'\n\n=== LYRICS B ===\n'+plainSide(lastOps,'b');
  const button=q('[data-action="copy"]');
  try{await navigator.clipboard.writeText(text);button.textContent='Copied'}
  catch(e){
   const ta=E('textarea');ta.value=text;ta.style.position='fixed';ta.style.opacity='0';document.body.appendChild(ta);ta.select();
   try{document.execCommand('copy');button.textContent='Copied'}catch(_){button.textContent='Copy unavailable'}
   ta.remove();
  }
  setTimeout(()=>{button.textContent='Copy compared texts'},1800);
 }
 const onInput=()=>{hasCompared=false;copyButton.disabled=true;count();refreshConfusables()};
 inputA.addEventListener('input',onInput);inputB.addEventListener('input',onInput);
 q('[data-action="compare"]').addEventListener('click',compare);
 q('[data-action="alphabet"]').addEventListener('click',checkAlphabet);
 q('[data-action="clear"]').addEventListener('click',clear);
 q('[data-action="copy"]').addEventListener('click',copy);
 widget.querySelectorAll('[data-option]').forEach(el=>el.addEventListener('change',()=>{if(hasCompared||inputA.value||inputB.value)compare()}));
 count();
 refreshConfusables();
 return widget;
}
$('#compareMount').appendChild(createCompareWidget());
renderCacheVersion();


