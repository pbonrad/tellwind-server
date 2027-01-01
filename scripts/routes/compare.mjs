/**
 * Suggested routes before and after a change, on the sea chart (2027-01-01): `npm run check:routes` first, then `node scripts/routes/compare.mjs` and open http://127.0.0.1:3556. A is the line of expected.json, B the one of the last check; each place
 * where they part can be zoomed to, and answers copied. For the owner to judge lines before `-- --accept`. Ends with Ctrl-C.
 */
import { createServer } from 'node:http'
import { readFileSync } from 'node:fs'
import { CACHE, read, source } from './tiles.mjs'

const DIST = new URL('../../node_modules/maplibre-gl/dist/', import.meta.url)
const { distances, nearestOn } = await source('geo/line.ts')
const dense = (line) => line.slice(1).flatMap((b, k) => {
  const a = line[k]
  const n = Math.max(1, Math.ceil(distances([a, b])[1] / 20))
  return Array.from({ length: n }, (_, i) => [a[0] + ((b[0] - a[0]) * i) / n, a[1] + ((b[1] - a[1]) * i) / n])
})
const off = (p, line) => Math.min(...line.slice(1).map((b, k) => nearestOn(line[k], b, p).off))

/** Where the lines lie more than `least` m apart: a box for each such stretch, the widest first. */
function spots(a, b, least) {
  const found = []
  for (const [one, other] of [[a, b], [b, a]]) {
    let run = null
    for (const p of dense(one)) {
      const m = off(p, other)
      if (m <= least) { run = null; continue }
      if (!run) found.push((run = { box: [p[0], p[1], p[0], p[1]], apart: 0 }))
      run.box = [Math.min(run.box[0], p[0]), Math.min(run.box[1], p[1]), Math.max(run.box[2], p[0]), Math.max(run.box[3], p[1])]
      run.apart = Math.max(run.apart, m)
    }
  }
  const near = ({ box: p }, { box: q }) => p[0] <= q[2] + 0.002 && q[0] <= p[2] + 0.002 && p[1] <= q[3] + 0.0012 && q[1] <= p[3] + 0.0012
  for (let i = 0; i < found.length; i++) for (let k = i + 1; k < found.length; k++) if (near(found[i], found[k])) {
    const [p, q] = [found[i].box, found[k].box]
    found[i] = { box: [Math.min(p[0], q[0]), Math.min(p[1], q[1]), Math.max(p[2], q[2]), Math.max(p[3], q[3])], apart: Math.max(found[i].apart, found[k].apart) }
    found.splice(k, 1)
    i = -1
    break
  }
  return found.sort((x, y) => y.apart - x.apart).slice(0, 6).map((s) => ({ ...s, apart: Math.round(s.apart) }))
}
const title = (n) => n.split('-').map((w) => w[0].toUpperCase() + w.slice(1)).join(' – ')
const [before, after] = [read(new URL('expected.json', import.meta.url)), read(new URL('last.json', CACHE))]
const cases = Object.entries(after).flatMap(([name, now]) => now.routes.flatMap((r, i) => {
  const old = before[name]?.routes[i]
  if (!old || JSON.stringify(old.line) === JSON.stringify(r.line)) return []
  let where = spots(old.line, r.line, 15)
  if (!where.length) where = spots(old.line, r.line, 1)
  return [{ name: title(name), longer: Math.round(distances(r.line).at(-1) - distances(old.line).at(-1)), a: old.line, b: r.line, spots: where }]
})).sort((a, b) => (b.spots[0]?.apart ?? 0) - (a.spots[0]?.apart ?? 0)).map((c, i) => ({ no: i + 1, ...c }))
for (const c of cases) console.log(c.no, c.name, `${c.longer} m`, c.spots.map((s) => `${s.apart} m`).join(', '))

const page = `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Which line is better?</title><link rel="stylesheet" href="/maplibre-gl.css"><style>
*{box-sizing:border-box}html,body{height:100%;margin:0}body{font:15px/1.45 system-ui;color:#16202c;display:grid;grid-template-columns:330px 1fr}aside{padding:16px;overflow:auto;border-right:1px solid #cdd6df}#map{height:100%}h1{font-size:19px;margin:0 0 2px}h2{font-size:14px;margin:18px 0 6px}p{margin:4px 0}
button{font:inherit;padding:6px 11px;border:1px solid #a9b6c3;border-radius:6px;background:#fff;color:inherit;cursor:pointer}button[aria-pressed=true]{background:#16202c;color:#fff;border-color:#16202c}button:disabled{opacity:.4}.row{display:flex;flex-wrap:wrap;gap:6px}.a{color:#1746d1;font-weight:700}.b{color:#c03d00;font-weight:700}.small{font-size:13px;color:#4c5a68}textarea{width:100%;font:13px/1.4 ui-monospace,monospace;height:64px}details{margin-top:14px}nav{display:flex;gap:6px;align-items:center;margin-bottom:12px}nav span{flex:1;text-align:center}
@media(max-width:800px){body{grid-template-columns:1fr;grid-template-rows:55vh auto;height:auto}#map{order:-1}aside{border:0}}</style>
<aside><nav><button id="prev" aria-label="Previous case">←</button><span id="count"></span><button id="next" aria-label="Next case">→</button></nav><h1 id="name"></h1><p id="what"></p>
<h2>Where the lines differ</h2><div class="row" id="spots"></div>
<h2>Show</h2><div class="row" id="show"></div>
<h2>Chart</h2><div class="row" id="style"></div>
<h2>Which is better?</h2><div class="row" id="answer"></div>
<h2>Your answers</h2><textarea id="all" readonly aria-label="Your answers"></textarea><div class="row"><button id="copy">Copy</button></div><p class="small">Keys: 1, 2, 3 show A, B, both. Not for navigation.</p></aside><div id="map"></div>
<script type="module">
import * as maplibregl from '/maplibre-gl.mjs'
maplibregl.setWorkerUrl('/maplibre-gl-worker.mjs')
const cases=${JSON.stringify(cases)}
const $=(id)=>document.getElementById(id)
const kept=JSON.parse(localStorage.getItem('route-answers')||'{}')
const STYLES={chart:['Sea chart','https://tiles.openwaters.io/seamap/style.json'],open:['OpenSeaMap','https://tiles.openfreemap.org/styles/bright']}
let at=Math.max(0,(Number(location.hash.slice(1))||1)-1),spot=0,show='both',style='chart'
const map=new maplibregl.Map({container:'map',style:STYLES.chart[1],center:[5,52],zoom:6,attributionControl:{compact:true}})
window.map=map
map.addControl(new maplibregl.NavigationControl());map.addControl(new maplibregl.ScaleControl({unit:'nautical'}));map.addControl(new maplibregl.ScaleControl({unit:'metric'}))
const line=(l)=>({type:'FeatureCollection',features:[{type:'Feature',properties:{},geometry:{type:'LineString',coordinates:l}},...l.map(p=>({type:'Feature',properties:{},geometry:{type:'Point',coordinates:p}}))]})
function add(){const c=cases[at]
 if(style==='open'&&!map.getSource('marks')){map.addSource('marks',{type:'raster',tiles:['https://tiles.openseamap.org/seamark/{z}/{x}/{y}.png'],tileSize:256,maxzoom:18,attribution:'© OpenSeaMap'});map.addLayer({id:'marks',type:'raster',source:'marks'})}
 for(const [k,col,l] of [['a','#1746d1',c.a],['b','#e05a00',c.b]]){if(map.getSource(k)){map.getSource(k).setData(line(l))}else{map.addSource(k,{type:'geojson',data:line(l)})
  map.addLayer({id:k+'0',type:'line',source:k,filter:['==',['geometry-type'],'LineString'],paint:{'line-color':'#fff','line-width':6,'line-opacity':.8}})
  map.addLayer({id:k+'1',type:'line',source:k,filter:['==',['geometry-type'],'LineString'],paint:{'line-color':col,'line-width':3,...(k==='b'?{'line-dasharray':[3,1.6]}:{})}})
  map.addLayer({id:k+'2',type:'circle',source:k,filter:['==',['geometry-type'],'Point'],paint:{'circle-color':col,'circle-radius':4,'circle-stroke-color':'#fff','circle-stroke-width':1.5}})}}
 visible()}
function visible(){for(const k of ['a','b'])for(const n of '012')if(map.getLayer(k+n))map.setLayoutProperty(k+n,'visibility',show==='both'||show===k?'visible':'none')}
function fit(){const s=cases[at].spots[spot];if(!s)return;const[w,so,e,n]=s.box;map.fitBounds([[w,so],[e,n]],{padding:90,maxZoom:17,duration:0})}
function buttons(el,list,on,press){el.replaceChildren(...list.map(([k,t])=>{const b=document.createElement('button');b.textContent=t;b.setAttribute('aria-pressed',k===on);b.onclick=()=>press(k);return b}))}
function draw(){const c=cases[at];history.replaceState(null,'','#'+c.no);$('count').textContent=c.no+' of '+cases.length;$('prev').disabled=!at;$('next').disabled=at===cases.length-1
 $('name').textContent=c.name;$('what').innerHTML='<span class="b">B</span> (orange, dashed) is the new line, '+(c.longer?Math.abs(c.longer)+' m '+(c.longer>0?'longer':'shorter')+' than':'as long as')+' <span class="a">A</span> (blue), the line before.'
 buttons($('spots'),c.spots.map((s,i)=>[i,'Spot '+(i+1)+': '+s.apart+' m apart']),spot,i=>{spot=i;draw();fit()})
 buttons($('show'),[['a','A'],['b','B'],['both','Both']],show,k=>{show=k;draw();visible()})
 buttons($('style'),Object.entries(STYLES).map(([k,v])=>[k,v[0]]),style,k=>{style=k;draw();map.setStyle(STYLES[k][1])})
 buttons($('answer'),[['A','A'],['B','B'],['either','Either'],['?','Can’t tell']],kept[c.no],k=>{kept[c.no]=k;localStorage.setItem('route-answers',JSON.stringify(kept));draw()})
 $('all').value=cases.filter(x=>kept[x.no]).map(x=>x.no+' '+kept[x.no]).join(', ')}
function go(n){at=n;spot=0;show='both';draw();add();fit()}
$('prev').onclick=()=>go(at-1);$('next').onclick=()=>go(at+1);$('copy').onclick=()=>navigator.clipboard.writeText($('all').value)
addEventListener('keydown',e=>{const k={1:'a',2:'b',3:'both'}[e.key];if(k){show=k;draw();visible()}})
map.on('style.load',add);draw();fit()
</script></html>`
if (!process.argv.includes('--build')) {
  const files = { '/maplibre-gl.css': 'text/css', ...Object.fromEntries(['', '-shared', '-worker'].map((n) => [`/maplibre-gl${n}.mjs`, 'text/javascript'])) }
  createServer((req, res) => {
    const path = req.url.split(/[?#]/)[0]
    if (path !== '/' && !files[path]) return void res.writeHead(404).end()
    res.writeHead(200, { 'content-type': files[path] ?? 'text/html; charset=utf-8' })
    res.end(files[path] ? readFileSync(new URL(`.${path}`, DIST)) : page)
  }).listen(Number(process.env.PORT ?? 3556), '127.0.0.1', () => console.log(`http://127.0.0.1:${process.env.PORT ?? 3556}`))
}
