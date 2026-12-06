mergeInto(LibraryManager.library,{
 DistrictReady:function(){
   window.backend='unity-webgl2';
   window.times=[];
   requestAnimationFrame(function(){
     window.ready=performance.now();
     addEventListener('keydown',function(){window.input=performance.now()},{once:true});
   });
 },
 DistrictStep:function(done){
   if(!window.input)return 0;
   if(done)window.result={input:window.input,times:window.times,end:performance.now()};
   else window.times.push(performance.now());
   return 1;
 }
});
