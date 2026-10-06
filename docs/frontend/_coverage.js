#!/usr/bin/env node
// Doc coverage for docs/frontend: routes without a page doc, and lib/api functions
// not named in any doc. Run from the repo root: node docs/frontend/_coverage.js
// The app it measures is the archived old frontend (ocopus-labs/frontend@b6504fd),
// which is not in this repo. Point FRONTEND_DIR at a checkout of it (relative to the
// repo root or absolute); without one the check is skipped.
const fs=require('fs'),path=require('path');
process.chdir(path.resolve(__dirname,'../..'));
const FE=process.env.FRONTEND_DIR||'frontend';
if(!fs.existsSync(path.join(FE,'src/routes'))||!fs.existsSync(path.join(FE,'src/lib/api'))){
  console.log(`skipped: no archived frontend checkout at ${path.resolve(FE)} (set FRONTEND_DIR to a checkout of ocopus-labs/frontend@b6504fd)`);
  process.exit(0);
}
function walk(d,f,acc=[]){for(const e of fs.readdirSync(d,{withFileTypes:true})){const p=path.join(d,e.name);if(e.isDirectory())walk(p,f,acc);else if(f(e.name))acc.push(p)}return acc}
const docsText=walk('docs/frontend',n=>n.endsWith('.md')).map(p=>fs.readFileSync(p,'utf8')).join('\n');
const tokens=new Set(docsText.match(/[A-Za-z_][A-Za-z0-9_]*/g));
const api=path.join(FE,'src/lib/api');const out={};let total=0,undoc=0;
for(const f of fs.readdirSync(api).filter(n=>n.endsWith('.ts')&&!/^(index|client|types|agent\.mock)\.ts$/.test(n))){
  const src=fs.readFileSync(path.join(api,f),'utf8');
  const fns=[...src.matchAll(/export (?:async )?function (\w+)|export const (\w+)\s*=\s*(?:async\s*)?\(/g)].map(m=>m[1]||m[2]);
  total+=fns.length;const miss=fns.filter(fn=>!tokens.has(fn));undoc+=miss.length;if(miss.length)out[f]=miss;
}
const fsx=require('fs');const R=path.join(FE,'src/routes');const routes=walk(R,n=>n==='+page.svelte').map(p=>path.relative(R,path.dirname(p)).split(path.sep).join('/'));const D='docs/frontend/current/pages';const docs=fsx.existsSync(D)?walk(D,n=>n==='page.md').map(p=>path.relative(D,path.dirname(p)).split(path.sep).join('/')):[];const missingDocs=routes.filter(r=>!docs.includes(r));console.log('routes',routes.length,'| page docs',docs.length,'| missing',missingDocs.length);missingDocs.forEach(m=>console.log('  no doc:',m));
console.log('api functions',total,'| not referenced in any doc',undoc);
for(const k of Object.keys(out).sort((a,b)=>out[b].length-out[a].length))console.log(' ',k.padEnd(22),String(out[k].length).padStart(3),':',out[k].join(', '));
