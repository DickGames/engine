import {readFileSync} from 'node:fs'
for(const path of process.argv.slice(2)){
 const {samples}=JSON.parse(readFileSync(path))
 for(const name of new Set(samples.map(s=>s.name)))for(const cache of ['cold','warm']){
   const rows=samples.filter(s=>s.name===name&&s.cache===cache)
   const median=key=>{
     const values=rows.map(s=>s[key]).sort((a,b)=>a-b)
     return +((values[Math.floor((values.length-1)/2)]+values[Math.floor(values.length/2)])/2).toFixed(2)
   }
   console.log([name,cache,rows.length,...['bytes','ready','p95','p99','inputToCallback'].map(median)].join(' | '))
 }
}
