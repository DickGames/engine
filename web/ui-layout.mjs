// Shared by the export validator and browser. Layouts contain data, never HTML or script.
const anchors = ['top-left', 'top-center', 'top-right', 'center-left', 'center', 'center-right', 'bottom-left', 'bottom-center', 'bottom-right'];
const standardActions = ['interact', 'restart', 'pause', 'resume', 'sound', 'save', 'load'];
const identifier = /^[a-zA-Z0-9_-]{1,64}$/;
const binding = /^(?:tick|player\.(?:best|paused|muted)|hud\.(?:title|objective|message|score|lives|action_label|status)|hud\.values(?:\.[a-zA-Z0-9_-]+)+)$/;
const tokens = /\{([^{}]+)\}/g;

function requireValue(ok, name, message) {
  if (!ok) throw new Error('ui.json ' + name + ': ' + message);
}
function object(value, keys, path) {
  requireValue(value && typeof value === 'object' && !Array.isArray(value), path, 'expected object');
  for (const key of Object.keys(value)) requireValue(keys.includes(key), path + '.' + key, 'unknown property');
}
function string(value, path) {
  requireValue(typeof value === 'string' && value.length > 0, path, 'expected nonempty string');
}
function checkPath(value, path) {
  requireValue(typeof value === 'string' && binding.test(value), path, 'unsupported binding ' + value);
}
function template(value, path, listItem=false) {
  string(value, path);
  for (const [,key] of value.matchAll(tokens)) {
    if (!listItem || !/^item(?:\.[a-zA-Z0-9_-]+)*$/.test(key)) checkPath(key, path);
  }
}
function condition(value,path) {
  if (value === undefined) return;
  object(value, ['path','equals'], path);
  checkPath(value.path,path+'.path');
  requireValue(value.equals === null || ['string','boolean','number'].includes(typeof value.equals), path+'.equals','expected scalar');
}

export function validateUILayout(spec) {
  object(spec,['version','theme','defaults','panels','messages'],'layout');
  requireValue(spec.version===1,'version','expected 1');
  if(spec.theme !== undefined){
    object(spec.theme,['accent','panel','text','button','buttonText'],'theme');
    for(const [key,color] of Object.entries(spec.theme)) requireValue(typeof color==='string' && /^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(color),'theme.'+key,'expected hex CSS color');
  }
  if(spec.defaults !== undefined){
    object(spec.defaults,['hud','result','menu','touch','pause'],'defaults');
    for(const [key,value] of Object.entries(spec.defaults)) requireValue(typeof value==='boolean','defaults.'+key,'expected boolean');
  }
  if(spec.messages !== undefined){
    object(spec.messages,['saved','loaded','failure'],'messages');
    for(const [key,text] of Object.entries(spec.messages)) string(text,'messages.'+key);
  }
  requireValue(Array.isArray(spec.panels),'panels','expected array');
  const ids = new Set();
  function id(value,path) {
    requireValue(typeof value==='string' && identifier.test(value) && !ids.has(value),path,'expected unique identifier');
    ids.add(value);
  }
  for(const [p,panel] of spec.panels.entries()){
    const path='panels['+p+']';
    object(panel,['id','anchor','layout','label','when','items'],path);
    id(panel.id,path+'.id');
    requireValue(anchors.includes(panel.anchor),path+'.anchor','unknown anchor');
    if(panel.label !== undefined) string(panel.label,path+'.label');
    requireValue(panel.layout === undefined || ['row','column'].includes(panel.layout),path+'.layout','expected row or column');
    condition(panel.when,path+'.when');
    requireValue(Array.isArray(panel.items) && panel.items.length>0,path+'.items','expected at least one widget');
    for(const [w,item] of panel.items.entries()){
      const key=path+'.items['+w+']';
      const common=['id','type','when'];
      const fields={text:['text','variant'],button:['label','action','slot'],meter:['label','value','max'],list:['label','value','text']};
      requireValue(item && Object.hasOwn(fields,item.type),key,'expected text, button, meter or list');
      object(item,[...common,...fields[item.type]],key);
      id(item.id,key+'.id');
      condition(item.when,key+'.when');
      if(item.type==='text'){
        template(item.text,key+'.text');
        requireValue(item.variant===undefined || ['title','body','muted'].includes(item.variant),key+'.variant','unknown variant');
      }else{
        template(item.label,key+'.label');
      }
      if(item.type==='button'){
        requireValue(standardActions.includes(item.action) || typeof item.action==='string' && /^command:[a-zA-Z0-9_-]{1,64}$/.test(item.action),key+'.action','unknown action');
        if(item.slot !== undefined) requireValue(['save','load'].includes(item.action) && typeof item.slot==='string' && /^[a-z0-9_-]{1,64}$/.test(item.slot),key+'.slot','expected save/load slot identifier');
      }
      if(item.type==='list'){
        checkPath(item.value,key+'.value');
        template(item.text,key+'.text',true);
      }
      if(item.type==='meter'){
        checkPath(item.value,key+'.value');
        if(typeof item.max==='string') checkPath(item.max,key+'.max');
        else requireValue(Number.isFinite(item.max) && item.max>0,key+'.max','expected positive number or binding');
      }
    }
  }
  return spec;
}

function reader(path) {
  const keys=path.split('.');
  return (frame,player,item)=>{
    const root=keys[0];
    let value=root==='player'?player:root==='item'?item:frame;
    for(let i=(root==='player' || root==='item'?1:0);i<keys.length;i++){
      const key=keys[i];
      if(value===null || typeof value!=='object' || !Object.hasOwn(value,key)) return undefined;
      value=value[key];
    }
    return value;
  };
}
function textReader(format) {
  const parts=[];
  let start=0;
  for(const match of format.matchAll(tokens)){
    parts.push(format.slice(start,match.index),reader(match[1]));
    start=match.index+match[0].length;
  }
  parts.push(format.slice(start));
  return (frame,player,item)=>parts.map(part=>{
    if(typeof part==='string') return part;
    const value=part(frame,player,item);
    return ['string','number','boolean'].includes(typeof value) ? String(value) : '';
  }).join('');
}

export function mountLayout(shadow,spec,activate) {
  validateUILayout(spec);
  const doc=shadow.ownerDocument, anchors=new Map(), regions=new Map(), bindings=[];
  function element(tag,parent,cls){
    const el=doc.createElement(tag);
    if(cls) el.className=cls;
    parent.append(el);
    return el;
  }
  function bind(read,write) {
    let last=Symbol('initial');
    bindings.push((frame,player)=>{
      const next=read(frame,player);
      if(next!==last){last=next;write(next);}
    });
  }
  function show(el,when){
    if(when) bind(reader(when.path),v=>{el.hidden=v!==when.equals;});
  }
  for(const [key,color] of Object.entries(spec.theme || {})) shadow.host.style.setProperty('--ui-'+key,color);
  const actions=[];
  for(const panel of spec.panels){
    if(!anchors.has(panel.anchor)) {
      const region=panel.anchor.split('-')[0];
      if(!regions.has(region))regions.set(region,element('div',shadow,'layout-region region-'+region));
      const container=element('div',regions.get(region),'layout-anchor at-'+panel.anchor);
      anchors.set(panel.anchor,container);
    }
    const group=element('section',anchors.get(panel.anchor),'layout-panel layout-'+(panel.layout || 'column'));
    group.id=panel.id;
    if(panel.label)group.setAttribute('aria-label',panel.label);
    show(group,panel.when);
    for(const item of panel.items){
      let el;
      if(item.type==='text'){
        el=element(item.variant==='title'?'h2':'span',group,'layout-text '+(item.variant || 'body'));
        bind(textReader(item.text),text=>{el.textContent=text;});
      }else if(item.type==='button'){
        el=element('button',group,'layout-button');
        el.type='button';
        bind(textReader(item.label),text=>{el.textContent=text;});
        const click=()=>activate(item);
        el.addEventListener('click',click);
        actions.push(()=>el.removeEventListener('click',click));
      }else if(item.type==='list'){
        el=element('ul',group,'layout-list');
        bind(textReader(item.label),text=>el.setAttribute('aria-label',text));
        const rows=reader(item.value), format=textReader(item.text);
        bindings.push((frame,player)=>{
          const data=rows(frame,player);
          const count=Array.isArray(data)?data.length:0;
          while(el.children.length>count) el.lastElementChild.remove();
          for(let i=0;i<count;i++){
            const row=el.children[i] || element('li',el);
            const text=format(frame,player,data[i]);
            if(row.textContent!==text) row.textContent=text;
          }
        });
      }else{
        el=element('label',group,'layout-meter');
        const label=element('span',el);
        const bar=element('progress',el);
        bind(textReader(item.label),text=>{label.textContent=text;});
        const value=reader(item.value);
        const max=typeof item.max==='number'?()=>item.max:reader(item.max);
        bind(max,n=>{bar.max=Number.isFinite(n) && n>0?n:1;});
        bind(value,n=>{bar.value=Number.isFinite(n)?Math.max(0,n):0;});
      }
      el.id=item.id;
      show(el,item.when);
    }
  }
  return {
    update(frame,player){for(const update of bindings) update(frame,player);},
    dispose(){for(const remove of actions) remove();for(const node of regions.values())node.remove();}
  };
}
