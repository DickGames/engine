import { mountBindingEditor } from "./input-bindings.mjs";
import { mountLayout, validateUILayout } from "./ui-layout.mjs";

// Per-player UI. Hosts may supply their own UI by passing ui:false to startGame.
export function attachPlayerUI(parent, controls, { saveKey = 'game', layout, paused: initialPaused = false } = {}) {
  const spec = layout && layout !== true ? validateUILayout(layout) : null;
  const defaults = {hud:!spec, menu:true, result:true, touch:true, ...spec?.defaults};
  const doc = parent.ownerDocument;
  const host = doc.createElement('div');
  if(defaults.touch) host.classList.add('touch-on');
  host.style.cssText = 'position:absolute;inset:0;pointer-events:none;z-index:2';
  const shadow = host.attachShadow({ mode: 'open' });
  shadow.innerHTML = `<style>
    :host{font:500 15px/1.4 system-ui;color:var(--ui-text,white)}
    .bar,.menu,.result{position:absolute;background:var(--ui-panel,#14202cdd);border:1px solid #ffffff33;border-radius:10px;padding:.55em .85em}
    .bar{left:12px;top:12px;max-width:min(78%,36em)}
    .menu{right:12px;top:12px;padding:0;min-width:44px}.result{left:50%;top:40%;transform:translate(-50%,-50%);text-align:center;max-width:90%}
    button{pointer-events:auto;touch-action:manipulation;border:0;border-radius:8px;background:var(--ui-button,#213549);color:var(--ui-buttonText,white);min-height:44px;padding:.5em .85em;font:inherit;cursor:pointer}
    button:focus-visible{outline:3px solid var(--ui-accent,#ffd26e)} [hidden]{display:none!important}
    .result{top:50%;max-height:90%;overflow:auto}
    .bindings{text-align:left}.bindings summary{cursor:pointer;padding:.6em}
    .binding-fields>div{display:grid;grid-template-columns:5em 1fr 1fr;gap:.4em;margin:.3em 0}
    .binding-fields select{min-width:0}
    .result button{margin:4px}
    .pad{display:none;position:absolute;bottom:max(12px,env(safe-area-inset-bottom));left:12px;right:12px;justify-content:space-between}
    .pad div{display:grid;grid-template-columns:repeat(3,48px);gap:2px}.pad button{touch-action:none;user-select:none}
    .pad [data-input=up]{grid-column:2}.pad [data-input=left]{grid-column:1}.pad [data-input=interact]{align-self:end}
    @media(pointer:coarse){.pad{display:flex}} small{display:block;font-size:.85em;color:#dfedff}
    .layout-anchor{position:absolute;display:flex;flex-direction:column;gap:.5rem;max-width:calc(100% - 24px);max-height:calc(100% - 24px);overflow:auto}
    .at-top-left,.at-center-left,.at-bottom-left{left:max(12px,env(safe-area-inset-left));align-items:flex-start}
    .at-top-right,.at-center-right,.at-bottom-right{right:max(12px,env(safe-area-inset-right));align-items:flex-end}
    .at-top-center,.at-center,.at-bottom-center{left:50%;transform:translateX(-50%);align-items:center}
    .at-top-left,.at-top-center,.at-top-right{top:max(12px,env(safe-area-inset-top))}
    .at-bottom-left,.at-bottom-center,.at-bottom-right{bottom:max(12px,env(safe-area-inset-bottom))}
    .at-center-left,.at-center-right,.at-center{top:50%;transform:translateY(-50%)}
    .at-center{transform:translate(-50%,-50%)}
    .layout-panel{box-sizing:border-box;display:flex;align-items:stretch;gap:.4rem;max-width:100%;overflow-wrap:anywhere;background:var(--ui-panel,#14202cee);border:1px solid #ffffff33;border-radius:10px;padding:.6em .85em;pointer-events:auto}
    .layout-column{flex-direction:column}.layout-row{flex-flow:row wrap;align-items:center}
    .layout-text{margin:0}.layout-text.title{font-size:1.1em}.layout-text.muted{opacity:.82}
    .layout-list{margin:0;padding-inline-start:1.2em}
    .layout-meter{display:flex;flex-direction:column;gap:.2rem}.layout-meter progress{width:min(10em,100%);accent-color:var(--ui-accent,#ffd26e)}
    .feedback{position:absolute;bottom:max(12px,env(safe-area-inset-bottom));left:50%;transform:translateX(-50%);background:var(--ui-panel,#14202cee);border-radius:6px;padding:.4rem .65rem;z-index:4;max-width:70vw}.feedback:empty{display:none}
    .layout-anchor>.feedback{position:static;transform:none;max-width:100%;pointer-events:none}
    .result{z-index:3;pointer-events:auto}.menu,.pad{z-index:2}
    @media(max-width:640px){
      .layout-region{position:absolute;left:max(8px,env(safe-area-inset-left));right:max(8px,env(safe-area-inset-right));display:flex;align-items:flex-start;flex-flow:row wrap;gap:.3rem;max-height:40%;overflow:auto;pointer-events:auto}
      .region-top{top:max(8px,env(safe-area-inset-top))}.region-bottom{bottom:max(8px,env(safe-area-inset-bottom))}.region-center{top:50%;transform:translateY(-50%)}
      .layout-region .layout-anchor{position:static;transform:none;max-width:100%;max-height:none;overflow:visible}
      .at-top-right,.at-bottom-right,.at-center-right{margin-left:auto}
      .layout-panel{padding:.35em .55em}.layout-text{font-size:.89em}.layout-text.title{font-size:1em}
    }
    @media(pointer:coarse){
      :host(.touch-on) :is(.at-bottom-left,.at-bottom-center,.at-bottom-right,.region-bottom){bottom:calc(104px + max(12px,env(safe-area-inset-bottom)))}
    }
  </style><div class="bar"><strong></strong><small class="objective"></small><span class="stats"></span></div>
  <div class="pad" aria-label="Touch controls"><div><button data-input="up" aria-label="Move forward">▲</button><button data-input="left" aria-label="Move left">◀</button><button data-input="down" aria-label="Move back">▼</button><button data-input="right" aria-label="Move right">▶</button></div><button data-input="interact">Action</button></div>
  <button class="menu" aria-label="Pause game">Ⅱ</button>
  <section class="result" hidden aria-live="polite"><h2></h2><p></p><button class="resume">Resume</button><button class="continue" hidden></button><button class="restart">Restart</button><button class="sound"></button><details class="bindings"><summary>Controls</summary><div class="binding-fields"></div></details></section><div class="feedback" role="status" aria-live="polite"></div>`;
  parent.append(host);
  const get = s => shadow.querySelector(s);
  const storeKey = 'engine-sdk.v1.' + saveKey;
  let best = 0, paused = initialPaused, frame, prev, ended = false;
  try {
    const saved = JSON.parse(localStorage.getItem(storeKey) || '{}');
    if (Number.isFinite(saved.best)) best = Math.max(0, saved.best);
  } catch {}
  function save() {
    try { localStorage.setItem(storeKey, JSON.stringify({best, muted: controls.audio?.muted ?? false})); } catch {}
  }
  const bindingsEditor = get('.bindings');
  bindingsEditor.hidden = !controls.input;
  bindingsEditor.ontoggle = () => {
    if (bindingsEditor.open && controls.input) mountBindingEditor(get('.binding-fields'), controls.input);
  };
  get('.bar').hidden = !defaults.hud;
  get('.menu').hidden = !defaults.menu;
  get('.pad').hidden = !defaults.touch;
  let feedbackTimer, pendingSlot = false, disposed = false;
  function feedback(text,item) {
    clearTimeout(feedbackTimer);
    const status=get('.feedback');
    const anchor=shadow.getElementById(item.id)?.closest('.layout-anchor');
    if(anchor && status.parentElement!==anchor)anchor.append(status);
    status.textContent = text;
    feedbackTimer = setTimeout(() => {get('.feedback').textContent='';}, 3500);
  }
  async function activate(item) {
    const name = item.action;
    try {
      if (name === 'save' || name === 'load') {
        if (pendingSlot) return;
        pendingSlot = true;
        try {
          await controls[name](item.slot || 'quick');
          if (!disposed) feedback(name==='save' ? (spec.messages?.saved || 'Game saved') : (spec.messages?.loaded || 'Game loaded'),item);
        } finally {pendingSlot = false;}
      } else if (name.startsWith('command:')) {
        controls.command(name.slice(8));
      } else if (name === 'pause' || name === 'resume') {
        pause(name === 'pause');
      } else if (name === 'sound') {
        toggleSound();
      } else {
        pause(false);
        controls.action(name,true);
        controls.action(name,false);
      }
    } catch(error) {
      if(!disposed) feedback((spec.messages?.failure || 'Action failed') + ' · ' + (error.message || error),item);
    }
  }
  const custom = spec ? mountLayout(shadow,spec,activate) : null;
  const player = {best,paused,muted:controls.audio?.muted ?? false};
  function updateLayout() {
    if (!custom) return;
    player.best=best; player.paused=paused; player.muted=controls.audio?.muted ?? false;
    custom.update(frame || {}, player);
  }
  function paint() {
    const h = frame?.hud || {};
    const set = (s, text) => { const el = get(s); if (el.textContent !== text) el.textContent = text; };
    set('strong', h.title || '');
    set('.objective', h.objective || '');
    set('.stats', [Number.isFinite(h.score) && 'Score ' + h.score, best > 0 && 'Best ' + best,
      Number.isFinite(h.lives) && 'Lives ' + h.lives].filter(Boolean).join(' · '));
    ended = h.status === 'won' || h.status === 'lost';
    get('.result').hidden = !(ended ? defaults.result : paused && (defaults.pause ?? defaults.result));
    get('.resume').hidden = ended;
    get('.continue').hidden = !ended || !h.action_label;
    set('.continue', h.action_label || '');
    set('h2', ended ? (h.status === 'won' ? 'Level complete' : 'Game over') : 'Paused');
    set('.result p', ended ? h.message || '' : '');
    set('.sound', controls.audio?.muted ? 'Sound off' : 'Sound on');
  }
  function setPaused(on) { paused=on; paint(); updateLayout(); }
  function pause(on) { controls.pause(on); setPaused(on); }
  function toggleSound() { controls.audio?.setMuted(!controls.audio.muted); paint(); updateLayout(); }
  const keys = e => {
    if (e.key === 'Escape' && frame && !ended && !e.repeat) { e.preventDefault(); pause(!paused); }
  };
  for (const button of shadow.querySelectorAll('[data-input]')) {
    const name=button.dataset.input;
    button.onpointerdown = e => { e.preventDefault(); button.setPointerCapture(e.pointerId); controls.action(name,true); };
    button.onpointerup = button.onpointercancel = button.onlostpointercapture = () => controls.action(name,false);
  }
  get('.menu').onclick = () => pause(!paused);
  get('.resume').onclick = () => pause(false);
  get('.continue').onclick = () => { pause(false); controls.action('interact', true); controls.action('interact', false); };
  get('.restart').onclick = () => { pause(false); controls.action('restart', true); requestAnimationFrame(()=>controls.action('restart',false)); };
  get('.sound').onclick = toggleSound;
  doc.addEventListener('keydown', keys);
  paint();
  updateLayout();
  return {setPaused, update(next) {
    frame = next;
    const hud = next?.hud || {};
    if (prev && hud.status !== prev.status && ['won','lost'].includes(hud.status)) controls.audio?.cue(hud.status === 'won' ? 880 : 165);
    else if (prev && hud.score > prev.score) controls.audio?.cue(660);
    if (Number.isFinite(hud.score) && hud.score > best) { best = hud.score; save(); }
    if (!prev || ['title','objective','status','message','action_label','lives','score'].some(key=>hud[key]!==prev[key])) paint();
    updateLayout();
    prev = hud;
  }, dispose() {
    disposed=true; clearTimeout(feedbackTimer); custom?.dispose();
    doc.removeEventListener('keydown',keys);
    host.remove();
  }};
}
