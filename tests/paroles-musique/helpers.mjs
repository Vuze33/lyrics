// Loads the REAL index.html in jsdom (so the tests exercise the shipped code) with `fetch` routed to a mock.
import {JSDOM,VirtualConsole} from 'jsdom';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const here=path.dirname(fileURLToPath(import.meta.url));
export const INDEX=process.env.LYRICS_INDEX||path.resolve(here,'../../index.html');
export const fixture=name=>fs.readFileSync(path.join(here,'fixtures',name),'utf8');
export const corsError=()=>new TypeError('Failed to fetch');

export function loadApp(router,{realFetch=false}={}){
  const log=[],errors=[];
  const vc=new VirtualConsole();
  vc.on('jsdomError',e=>errors.push(String(e.message||e)));
  const dom=new JSDOM(fs.readFileSync(INDEX,'utf8'),{url:'https://app.test/',runScripts:'dangerously',pretendToBeVisual:true,virtualConsole:vc,
    beforeParse(w){
      if(realFetch){w.fetch=(u,o)=>fetch(u,o);return}
      w.fetch=(url,opts={})=>new Promise((resolve,reject)=>{
        url=String(url);log.push(url);
        const sig=opts.signal;
        if(sig){const abort=()=>reject(Object.assign(new Error('aborted'),{name:'AbortError'}));if(sig.aborted)return abort();sig.addEventListener('abort',abort)}
        Promise.resolve(router(url,opts)).then(r=>{
          if(r===undefined)return;               // never settles (simulates a hung request)
          if(r instanceof Error)return reject(r);
          const status=r.status??200;
          resolve({ok:status>=200&&status<300,status,text:async()=>r.body??''});
        },reject);
      });
    }});
  if(errors.length)throw new Error('index.html failed to load: '+errors.join('; '));
  return{window:dom.window,log,call:(fn,...args)=>{dom.window.__args=args;return dom.window.eval(`${fn}(...__args)`)}};
}

// A tiny generic "Paroles-Musique" used by the end-to-end tests: works for ANY artist/track.
export function fakeSite({artist,track,lyricsHtml,id=15904757,hrefStyle='raw',extraResults=[]}){
  const slug=s=>s.trim().replace(/\s+/g,'-');
  const lyricsPath=`/paroles-${slug(artist)}-${slug(track)}-lyrics,p${id}`;
  const enc=p=>hrefStyle==='encoded'?encodeURI(p):p;
  const results=[{p:lyricsPath,label:`${track} - ${artist}`},...extraResults];
  const searchHtml=`<html><head><title>Recherche</title></head><body><a href="https://www.paroles-musique.com/">paroles-musique</a><ul>${results.map(r=>`<li><a href="${enc(r.p)}">${r.label}</a></li>`).join('')}</ul></body></html>`;
  const lyricsPage=`<!doctype html><html><head><title>Paroles ${track}</title></head><body><nav><a href="/">Accueil</a></nav><h1>${track}</h1><div id="b12796">${lyricsHtml}</div><div>Droits parole : X</div><a href="${enc(lyricsPath)}">self</a></body></html>`;
  const toMd=h=>h;
  return{lyricsPath,lyricsUrl:'https://www.paroles-musique.com'+encodeURI(lyricsPath),
    pageFor(target){
      let p;try{p=decodeURIComponent(new URL(target).pathname)}catch(_){return null}
      if(p.startsWith('/recherche-'))return searchHtml;
      if(p===lyricsPath)return lyricsPage;
      return null;
    }};
}