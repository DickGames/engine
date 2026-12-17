import {readFileSync as read,writeFileSync as write} from 'node:fs'
import assert from 'node:assert/strict'
const data=file=>JSON.parse(read('dist/'+file+'.json'))
const {chrome,cpu,sizes,runs,starts,seconds,samples}=data('measurements')
assert.deepEqual(sizes,data('sizes'))
const replay=data('replay'), interaction=data('interaction')
const variants=['js','rust','phaser43','phaser']
const labels={js:'JavaScript',rust:'Rust / WASM',phaser:'Phaser 4.2.1',phaser43:'Phaser 4.3.0'}
const modes=['Маршрут 8 × 8','Карта 64 × 64','1 000 частиц','5 000 частиц']
function sorted(xs){return [...xs].sort((a,b)=>a-b)}
function median(xs){
  const a=sorted(xs)
  return (a[Math.floor(a.length/2)]+a[Math.floor((a.length-1)/2)])/2
}
function p95(xs){return sorted(xs)[Math.ceil(xs.length*.95)-1]/1000}
const round=x=>+x.toFixed(2)
const sum=a=>a.reduce((s,x)=>s+x,0)
const rows=variants.map(v=>{
  const r=runs.filter(x=>x.v===v), boots=starts.filter(x=>x.v===v)
  assert.equal(r.length,samples)
  assert.equal(boots.length,10)
  assert(boots.every(t=>t.cold.transferred>0&&t.warm.transferred===0))
  const cold=round(median(boots.map(x=>x.cold.response)))
  const warm=round(median(boots.map(x=>x.warm.response)))
  const route=round(median(r.map(x=>x.routeMs)))
  const modes=[0,3,1,2].map(m=>{
    const tests=r.map(x=>x.runs.find(y=>y.m===m))
    const intervals=tests.flatMap(x=>x.intervals)
    const costs=tests.map(x=>p95(x.costs))
    return {m,p95ms:median(costs),min:Math.min(...costs),max:Math.max(...costs),
      replayMs:p95(replay[v][m]),frames:intervals.length,intervalP95:p95(intervals),
      fps:round(1e6*intervals.length/sum(intervals))}
  })
  return {v,gzipKiB:round(sizes[v].gzip/1024),cold,warm,route,inputP95:p95(interaction.inputs[v]),modes}
})
const stats={chrome,cpu,seconds,samples,baselineFPS:round(interaction.baseline),rows}
write('dist/summary.json',JSON.stringify(stats,null,2))
console.log(JSON.stringify(stats))
const fmt=x=>x.toLocaleString('ru',{maximumFractionDigits:2})
const app=rows.map(({v})=>'<option value="'+v+'">'+labels[v]+'</option>').join('')
const buttons=rows.map(({v})=>'<button data-key="'+v+'">'+labels[v]+'</button>').join('')
const table=rows.map(r=>'<tr><th>'+labels[r.v]+'</th>'+[r.gzipKiB,r.cold,r.warm,r.route,r.inputP95,...r.modes.map(m=>m.p95ms)].map(x=>'<td>'+fmt(x)+'</td>').join('')+'</tr>').join('')
const html=`<!doctype html><html lang="ru"><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Прилив · Тест 2D</title>
<style>
*{box-sizing:border-box}body{background:#061824;color:#effbf8;max-width:1120px;margin:0 auto;padding:20px;font:15px/1.5 system-ui}header,nav{display:flex;gap:8px;align-items:center;justify-content:space-between;flex-wrap:wrap}h1{font-size:19px;margin:0}h2{font-size:23px;margin-bottom:4px}p{color:#a9c9d3;margin:4px 0 16px}button,select{font:inherit;color:inherit;border:1px solid #345365;border-radius:9px;padding:9px 14px;background:#103245;cursor:pointer}button[aria-pressed=true]{background:#79e7cf;color:#051c25}button:hover{border-color:#79e7cf}select{display:none}
iframe{border:0;margin:14px 0;width:100%;height:clamp(610px,78vh,820px);border-radius:14px;display:block}
section{overflow:auto}table{width:100%;font-variant-numeric:tabular-nums;text-align:right;border-collapse:collapse}th,td{padding:12px;border-bottom:1px solid #244657;white-space:nowrap}thead th{color:#83d6c7;font-size:13px}th:first-child{text-align:left}tr[data-active]{background:#103246;color:#ffda8c}a{color:#85ddcd}footer{margin:18px 0} @media(max-width:760px){nav{display:none}select{display:block}body{padding:8px}iframe{height:535px}h1{font-size:16px}}
</style>
<header><h1>Mauri Engine · 2D</h1><nav>${buttons}</nav><select aria-label="Движок">${app}</select></header>
<iframe title="Прилив" src="js/index.html"></iframe>
<h2>Замеры на ${cpu}</h2>
<p>Chrome ${chrome} · Canvas 960 × 640 · ${samples} повторов по ${seconds} с на режим. Пустая страница получала ${stats.baselineFPS} кадра/с.</p>
<section><table><thead><tr><th>Сборка</th><th>gzip, КиБ</th><th>Старт</th><th>Из кэша</th><th>10 тыс. путей</th><th>Ввод</th>${modes.map(x=>'<th>'+x+'</th>').join('')}</tr></thead><tbody>${table}</tbody></table></section>
<footer><p>Время в миллисекундах. Старт измерен до отрисовки ответа на первый тестовый ввод. Для ввода и четырёх сцен указан 95-й процентиль. Замеры кода кадра заканчиваются при возврате из Canvas, до завершения работы GPU. Результаты сохранены заранее. Переключение загружает только одну сборку и сбрасывает маршрут.</p>
<p>У Phaser 4.3 отключены 3D, WebGL и звук. В Rust выполняются поиск пути и подготовка команд кадра. У Rust и JS общий вывод. Для режимов с частицами включите автоход или выберите маршрут вручную.</p>
<a href="summary.json">Сводные данные</a> · <a href="measurements.json">Исходные замеры</a></footer>
<script>
const frame=document.querySelector('iframe'),select=document.querySelector('select')
const buttons=[...document.querySelectorAll('button')]
function choose(v){
  const url=v+'/index.html'
  if(frame.getAttribute('src')!==url)frame.src=url
  select.value=v
  buttons.forEach((b,i)=>{
    b.setAttribute('aria-pressed',String(b.dataset.key===v))
    document.querySelectorAll('tbody tr')[i].toggleAttribute('data-active',b.dataset.key===v)
  })
}
buttons.forEach(b=>b.onclick=()=>choose(b.dataset.key))
select.onchange=()=>choose(select.value)
choose('js')
</script></html>`
write('dist/index.html',html)
