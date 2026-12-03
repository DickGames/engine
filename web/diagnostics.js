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
