mergeInto(LibraryManager.library,{
    BenchFrame: function(frame,count){window.__benchFrames=frame;window.__benchCount=count;},
    BenchReady: function(){window.__benchReady=true;},
    BenchSide: function(){return Number(new URL(location.href).searchParams.get('side')||8);}
});
