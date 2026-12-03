mergeInto(LibraryManager.library, {
    BenchReady: function(){ window.__benchReady = true; },
    BenchFirstAction: function(){ if (window.__firstActionMs === undefined) window.__firstActionMs = performance.now(); }
});
