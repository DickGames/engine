// Opt-in overlay. The host supplies named measurements, independent of transport.
export function createDiagnostics(read = () => ({})) {
  const panel = document.createElement("output");
  panel.dataset.dgDiagnostics = "1";
  panel.setAttribute("aria-live", "off");
  panel.style.cssText =
    "position:fixed;z-index:2147483647;top:max(6px,env(safe-area-inset-top));right:6px;pointer-events:none;white-space:pre;padding:7px 10px;background:#07151ee8;color:#e4fff5;border-radius:7px;font:12px/1.45 monospace";
  document.body.append(panel);
  let start = performance.now(),
    frames = 0,
    raf;
  function frame(now) {
    frames++;
    if (now - start >= 500) {
      panel.textContent = [
        Math.round((frames * 1000) / (now - start)) + " FPS",
        ...Object.entries(read()).map(([k, v]) => k + " " + v),
      ].join("\n");
      start = now;
      frames = 0;
    }
    raf = requestAnimationFrame(frame);
  }
  raf = requestAnimationFrame(frame);
  return () => {
    cancelAnimationFrame(raf);
    panel.remove();
  };
}

// All timestamps use the receiving page's performance clock. Worker callers
// translate start via performance.timeOrigin before recording a span.
export function createTimeline(capacity = 4096, now = () => performance.now()) {
  if (!Number.isSafeInteger(capacity) || capacity < 1 || capacity > 65536)
    throw Error("Invalid trace capacity");
  const ring = new Array(capacity);
  let count = 0, longest = null;
  function record(stage, start, end, {tick, frame, resource, request, district, object, lane = "main"} = {}) {
    if (!Number.isFinite(start) || !Number.isFinite(end) || end < start)
      throw Error("Invalid trace interval");
    const event = {stage, start, duration:end-start, tick, frame, resource, request, district, object, lane};
    ring[count++ % capacity] = event;
    if (lane === "main" && (!longest || event.duration > longest.duration)) longest = event;
  }
  function begin(stage, context) {
    const start = now();
    return () => record(stage,start,now(),context);
  }
  function report() {
    const first = Math.max(0,count-capacity);
    return {unit:"ms", dropped:first, longestMainSpan:longest, gpuMs:null,
      events:Array.from({length:count-first},(_,i)=>ring[(first+i)%capacity])};
  }
  return {record,begin,report};
}

// TIME_ELAPSED measures duration only. Do not assign a synthetic start on the
// CPU clock. Results may arrive several frames later or become invalid.
export function gpuTimer(gl) {
  const ext=gl?.getExtension("EXT_disjoint_timer_query_webgl2");
  if (!ext) return null;
  const pending=[],samples=[];
  let invalid=0, skipped=0, dropped=0;
  function discard() {
    for (const item of pending) gl.deleteQuery(item.query);
    pending.length=0;
  }
  function poll() {
    if (gl.isContextLost() || gl.getParameter(ext.GPU_DISJOINT_EXT)) {
      invalid+=pending.length;
      discard();
      return;
    }
    while (pending.length && gl.getQueryParameter(pending[0].query,gl.QUERY_RESULT_AVAILABLE)) {
      const {query,frame,tick,district}=pending.shift();
      const ns=gl.getQueryParameter(query,gl.QUERY_RESULT);
      gl.deleteQuery(query);
      if (!Number.isFinite(ns) || ns<0) { invalid++; continue; }
      samples.push({frame,tick,...(district===undefined?{}:{district}),ms:ns/1e6});
      if (samples.length>1024) { samples.shift(); dropped++; }
    }
  }
  return {
    begin({frame,tick,district}) {
      poll();
      if (gl.isContextLost() || pending.length>=8 || gl.getQuery(ext.TIME_ELAPSED_EXT,gl.CURRENT_QUERY)) {
        skipped++;
        return;
      }
      const query=gl.createQuery();
      if (!query) { skipped++; return; }
      gl.beginQuery(ext.TIME_ELAPSED_EXT,query);
      return ()=>{
        gl.endQuery(ext.TIME_ELAPSED_EXT);
        pending.push({query,frame,tick,district});
      };
    },
    report() {
      poll();
      return {samples:samples.slice(),invalid,skipped,dropped,pending:pending.length};
    },
    dispose:discard,
  };
}
