(function () {
"use strict";
var video = document.getElementById("video");
var cineCanvas = document.getElementById("cineCanvas");
var cineCtx = cineCanvas.getContext("2d", {alpha:false});
var viewWrap = document.getElementById("viewWrap");
var statusEl = document.getElementById("status");
var retryEl = document.getElementById("tapRetry");
var shutter = document.getElementById("shutter");
var zoomSlider = document.getElementById("zoomSlider");
var zoomReadout = document.getElementById("zoomReadout");
var recBadge = document.getElementById("recBadge");
var recTimer = document.getElementById("recTimer");
var toastEl = document.getElementById("toast");
var videoReady = document.getElementById("videoReady");
var saveVideoBtn = document.getElementById("saveVideo");
var thumb = document.getElementById("thumb");
var stream = null, recorder = null, chunks = [], lastVideoBlob = null, lastPhotoUrl = null;
var facing = "environment", mode = "PHOTO", ratio = "FULL", resolution = "1080";
var targetZoom = 1, displayZoom = 1, rafId = 0, retryCount = 0, recording = false, recStart = 0, recTick = 0;
var segmenter = null, segmentationLoading = false, segmentationReady = false, frameNo = 0, lastMask = null;
var maskCanvas = document.createElement("canvas"), personCanvas = document.createElement("canvas");
var blurCanvas = document.createElement("canvas"), aiCanvas = document.createElement("canvas"), recCanvas = document.createElement("canvas");
var maskCtx = maskCanvas.getContext("2d"), personCtx = personCanvas.getContext("2d");
var blurCtx = blurCanvas.getContext("2d"), aiCtx = aiCanvas.getContext("2d"), recCtx = recCanvas.getContext("2d");
var bokeh = 16, feather = 4, flashOn = false, recordingCanvasMode = false;
var constraintsByRes = {
  "720": {width:{ideal:1280},height:{ideal:720},frameRate:{ideal:30,max:30}},
  "1080": {width:{ideal:1920},height:{ideal:1080},frameRate:{ideal:30,max:30}},
  "1080-60": {width:{ideal:1920},height:{ideal:1080},frameRate:{ideal:60,max:60}},
  "4k": {width:{ideal:3840},height:{ideal:2160},frameRate:{ideal:30,max:30}}
};
function setStatus(t) { statusEl.textContent = t; statusEl.classList.remove("hidden"); }
function toast(t) { toastEl.textContent=t; toastEl.classList.remove("hidden"); clearTimeout(toast.timer); toast.timer=setTimeout(function(){toastEl.classList.add("hidden");},2600); }
function showError(e) { var msg = e && (e.message || e.name) ? (e.message || e.name) : String(e); setStatus("Error: " + msg.slice(0,100)); }
window.addEventListener("error", function(e){ showError(e.error || e.message); });
window.addEventListener("unhandledrejection", function(e){ showError(e.reason); });
function updateZoomUI() {
  zoomReadout.textContent = displayZoom.toFixed(1) + "x";
  zoomSlider.value = targetZoom.toFixed(1);
  document.querySelectorAll(".zoom-pill").forEach(function(b){b.classList.toggle("active", Math.abs(Number(b.dataset.zoom)-targetZoom)<0.05);});
  viewWrap.style.setProperty("--zoom", String(displayZoom));
}
function animateZoom() {
  displayZoom += (targetZoom-displayZoom)*0.18;
  if (Math.abs(targetZoom-displayZoom)<0.001) displayZoom=targetZoom;
  updateZoomUI();
  rafId=requestAnimationFrame(animateZoom);
}
function setZoom(v) { targetZoom=Math.max(1,Math.min(5,Math.round(Number(v)*10)/10)); }
function stopStream() {
  if (stream) stream.getTracks().forEach(function(t){t.stop();});
  stream=null; video.srcObject=null;
}
function startCamera() {
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    setStatus("Kamera butuh HTTPS atau localhost. Buka project dari hosting HTTPS."); retryEl.classList.remove("hidden"); return;
  }
  stopStream(); retryEl.classList.add("hidden"); setStatus("Meminta izin kamera…");
  var c = constraintsByRes[resolution] || constraintsByRes["1080"];
  navigator.mediaDevices.getUserMedia({audio:false, video:{facingMode:{ideal:facing},width:c.width,height:c.height,frameRate:c.frameRate}})
  .then(function(s){ stream=s; video.srcObject=s; return video.play(); })
  .then(function(){ retryCount=0; setStatus("NOVA CAM · " + facing); setTimeout(function(){statusEl.classList.add("hidden");},1800); })
  .catch(function(err){
    if (retryCount<3) { retryCount++; setStatus("Kamera gagal, mencoba ulang " + retryCount + "/3…"); setTimeout(startCamera,700*retryCount); }
    else { showError(err); retryEl.classList.remove("hidden"); }
  });
}
retryEl.addEventListener("click",function(){retryCount=0;startCamera();});
viewWrap.addEventListener("click",function(e){if(!stream && e.target!==retryEl) startCamera();});
function dimensions() {
  var w=video.videoWidth||1280, h=video.videoHeight||720;
  return {w:w,h:h};
}
function canvasSize(c,w,h){if(c.width!==w)c.width=w;if(c.height!==h)c.height=h;}
function drawCover(ctx, source, w, h, zoom) {
  var sw=source.videoWidth||source.width, sh=source.videoHeight||source.height;
  if(!sw||!sh)return;
  var scale=Math.max(w/sw,h/sh)*zoom, dw=sw*scale, dh=sh*scale;
  ctx.drawImage(source,(w-dw)/2,(h-dh)/2,dw,dh);
}
function getOutputSize() {
  var d=dimensions(), w=d.w, h=d.h, wanted=ratio;
  if(wanted==="1:1") {var s=Math.min(w,h);return {w:s,h:s};}
  if(wanted==="4:5") {var s2=Math.min(w,h*4/5);return {w:s2,h:s2*5/4};}
  if(wanted==="4:3") {var hh=Math.min(h,w*3/4);return {w:hh*4/3,h:hh};}
  if(wanted==="16:9") {var hh2=Math.min(h,w*9/16);return {w:hh2*16/9,h:hh2};}
  return {w:w,h:h};
}
function renderFrame(ctx,w,h,useAI) {
  if(!video.videoWidth)return;
  if(useAI && mode==="CINEMATIC" && segmentationReady) {
    canvasSize(blurCanvas,w,h); canvasSize(personCanvas,w,h); canvasSize(maskCanvas,w,h); canvasSize(aiCanvas,w,h);
    blurCtx.clearRect(0,0,w,h); blurCtx.filter="blur(" + bokeh + "px) brightness(1.02)";
    drawCover(blurCtx,video,w,h,displayZoom); blurCtx.filter="none";
    ctx.clearRect(0,0,w,h); ctx.drawImage(blurCanvas,0,0,w,h);
    if(lastMask) {
      maskCtx.clearRect(0,0,w,h); maskCtx.filter="blur(" + feather + "px)";
      maskCtx.drawImage(lastMask,0,0,w,h); maskCtx.filter="none";
      personCtx.clearRect(0,0,w,h); personCtx.drawImage(maskCanvas,0,0,w,h);
      personCtx.globalCompositeOperation="source-in"; drawCover(personCtx,video,w,h,displayZoom);
      personCtx.globalCompositeOperation="source-over"; ctx.drawImage(personCanvas,0,0,w,h);
    }
  } else {
    ctx.clearRect(0,0,w,h); drawCover(ctx,video,w,h,displayZoom);
  }
}
function animationLoop() {
  if(video.readyState>=2) {
    var d=dimensions(); canvasSize(cineCanvas,d.w,d.h);
    if(mode==="CINEMATIC") renderFrame(cineCtx,d.w,d.h,true);
    if(recording && recordingCanvasMode) {
      var rw=d.w, rh=d.h; canvasSize(recCanvas,rw,rh);
      if(mode==="CINEMATIC") renderFrame(recCtx,rw,rh,true);
      else renderFrame(recCtx,rw,rh,false);
    }
    if(mode==="CINEMATIC" && segmenter && !segmentationLoading) {
      frameNo++;
      if(frameNo%2===0) {
        segmentationLoading=true;
        try { segmenter.send({image:video}).catch(function(e){showError(e);}).finally(function(){segmentationLoading=false;}); }
        catch(e){segmentationLoading=false;}
      }
    }
  }
  requestAnimationFrame(animationLoop);
}
function loadSegmentation() {
  if(segmentationReady || segmentationLoading) return;
  segmentationLoading=true; setStatus("Memuat AI bokeh…");
  var script=document.createElement("script");
  script.src="https://cdn.jsdelivr.net/npm/@mediapipe/selfie_segmentation/selfie_segmentation.js";
  script.onload=function(){
    try {
      segmenter=new SelfieSegmentation({locateFile:function(file){return "https://cdn.jsdelivr.net/npm/@mediapipe/selfie_segmentation/"+file;}});
      segmenter.setOptions({modelSelection:0});
      segmenter.onResults(function(results){if(results.segmentationMask)lastMask=results.segmentationMask;});
      segmentationReady=true; segmentationLoading=false; setStatus("AI bokeh siap");
      setTimeout(function(){statusEl.classList.add("hidden");},1200);
    } catch(e){segmentationLoading=false;showError(e);}
  };
  script.onerror=function(){segmentationLoading=false;setStatus("AI tidak tersedia · mode sinematik biasa");toast("CDN AI gagal. Kamera tetap berfungsi tanpa bokeh.");};
  document.head.appendChild(script);
}
function setMode(m) {
  if(recording) {toast("Hentikan rekaman sebelum ganti mode.");return;}
  mode=m;
  document.querySelectorAll(".mode-row button").forEach(function(b){b.classList.toggle("selected",b.dataset.mode===m);});
  shutter.classList.toggle("video-mode",m==="VIDEO"||m==="CINEMATIC");
  document.getElementById("cineTools").classList.toggle("hidden",m!=="CINEMATIC");
  viewWrap.classList.toggle("cinematic",m==="CINEMATIC");
  if(m==="CINEMATIC") loadSegmentation();
  if(m==="PORTRAIT") loadSegmentation();
  if(m!=="CINEMATIC") {video.style.opacity="1";cineCanvas.style.display="none";}
  else {video.style.opacity="0";cineCanvas.style.display="block";}
}
document.querySelectorAll(".mode-row button").forEach(function(b){b.addEventListener("click",function(){setMode(b.dataset.mode);});});
document.querySelectorAll(".zoom-pill").forEach(function(b){b.addEventListener("click",function(){setZoom(b.dataset.zoom);});});
zoomSlider.addEventListener("input",function(){setZoom(this.value);});
document.getElementById("flipBtn").addEventListener("click",function(){if(recording)return;facing=facing==="environment"?"user":"environment";startCamera();});
document.getElementById("flashBtn").addEventListener("click",function(){
  flashOn=!flashOn;
  var track=stream&&stream.getVideoTracks()[0];
  if(track && track.getCapabilities && track.getCapabilities().torch) track.applyConstraints({advanced:[{torch:flashOn}]}).catch(function(){toast("Flash tidak didukung kamera ini.");});
  else toast("Flash/torch tidak tersedia di browser atau kamera ini.");
});
document.getElementById("menuBtn").addEventListener("click",function(){toast("Rasio: tekan tombol FULL di bawah.");});
document.getElementById("settingsBtn").addEventListener("click",function(){document.getElementById("settingsPanel").classList.toggle("hidden");});
document.getElementById("closeSettings").addEventListener("click",function(){document.getElementById("settingsPanel").classList.add("hidden");});
document.querySelectorAll("[data-res]").forEach(function(b){b.addEventListener("click",function(){
  if(recording){toast("Resolusi tidak bisa diganti saat merekam.");return;}
  resolution=b.dataset.res; document.getElementById("resolutionLabel").textContent=resolution==="1080-60"?"1080p · 60":resolution+"p · 30";
  document.getElementById("settingsPanel").classList.add("hidden");startCamera();
});});
document.getElementById("ratioBtn").addEventListener("click",function(){
  var ratios=["FULL","1:1","4:5","4:3","16:9"];ratio=ratios[(ratios.indexOf(ratio)+1)%ratios.length];
  this.textContent=ratio; viewWrap.className="view-wrap ratio-"+ratio.replace(":","-").toLowerCase()+(mode==="CINEMATIC"?" cinematic":"");
});
document.getElementById("bokeh").addEventListener("change",function(){bokeh=Number(this.value);});
document.getElementById("feather").addEventListener("change",function(){feather=Number(this.value);});
function downloadBlob(blob,name) {
  var url=URL.createObjectURL(blob), a=document.createElement("a");a.href=url;a.download=name;document.body.appendChild(a);a.click();a.remove();setTimeout(function(){URL.revokeObjectURL(url);},60000);
}
function takePhoto() {
  if(!stream || !video.videoWidth){toast("Kamera belum siap.");return;}
  var out=getOutputSize(), c=document.createElement("canvas");c.width=Math.round(out.w);c.height=Math.round(out.h);
  var ctx=c.getContext("2d");
  if(mode==="PORTRAIT" && lastMask) {
    var d=dimensions();canvasSize(blurCanvas,d.w,d.h);canvasSize(personCanvas,d.w,d.h);canvasSize(maskCanvas,d.w,d.h);
    blurCtx.filter="blur(18px) brightness(1.02)";drawCover(blurCtx,video,d.w,d.h,displayZoom);blurCtx.filter="none";
    ctx.drawImage(blurCanvas,0,0,c.width,c.height);
    maskCtx.filter="blur(6px)";maskCtx.drawImage(lastMask,0,0,d.w,d.h);maskCtx.filter="none";
    personCtx.clearRect(0,0,d.w,d.h);personCtx.drawImage(maskCanvas,0,0,d.w,d.h);personCtx.globalCompositeOperation="source-in";drawCover(personCtx,video,d.w,d.h,displayZoom);personCtx.globalCompositeOperation="source-over";
    ctx.drawImage(personCanvas,0,0,c.width,c.height);
  } else if(mode==="CINEMATIC" && lastMask) {
    renderFrame(ctx,c.width,c.height,true);
  } else drawCover(ctx,video,c.width,c.height,displayZoom);
  c.toBlob(function(blob){
    if(!blob){toast("Gagal membuat foto.");return;}
    downloadBlob(blob,"NOVA_CAM_"+Date.now()+".jpg");
    if(lastPhotoUrl)URL.revokeObjectURL(lastPhotoUrl);
    lastPhotoUrl=URL.createObjectURL(blob);thumb.innerHTML="";var im=document.createElement("img");im.src=lastPhotoUrl;thumb.appendChild(im);
    toast("Foto tersimpan · JPG");
  },"image/jpeg",0.92);
}
function chooseMime() {
  var types=["video/mp4;codecs=avc1.42E01E,mp4a.40.2","video/mp4","video/webm;codecs=vp9,opus","video/webm;codecs=vp8,opus","video/webm"];
  for(var i=0;i<types.length;i++) if(window.MediaRecorder && MediaRecorder.isTypeSupported(types[i]))return types[i];
  return "";
}
function beginRecording() {
  if(!stream){toast("Kamera belum siap.");return;}
  chunks=[];lastVideoBlob=null;videoReady.classList.add("hidden");
  recordingCanvasMode=(targetZoom>1.001 || mode==="CINEMATIC" || mode==="PORTRAIT");
  var recStream;
  if(recordingCanvasMode) {
    var d=dimensions();canvasSize(recCanvas,d.w,d.h);
    var canvasStream=recCanvas.captureStream(resolution==="1080-60"?60:30);
    recStream=new MediaStream(canvasStream.getVideoTracks());
  } else recStream=stream;
  navigator.mediaDevices.getUserMedia({audio:true}).then(function(mic){
    mic.getAudioTracks().forEach(function(t){recStream.addTrack(t);});
    var mime=chooseMime(), opts={videoBitsPerSecond:10000000};
    if(mime)opts.mimeType=mime;
    try {recorder=new MediaRecorder(recStream,opts);} catch(e){mic.getTracks().forEach(function(t){t.stop();});toast("Format rekaman tidak didukung: "+e.message);return;}
    recorder.ondataavailable=function(e){if(e.data&&e.data.size)chunks.push(e.data);};
    recorder.onerror=function(e){showError(e.error||e);};
    recorder.onstop=function(){
      mic.getTracks().forEach(function(t){t.stop();});
      var type=recorder.mimeType||mime||"video/webm";lastVideoBlob=new Blob(chunks,{type:type});
      if(lastVideoBlob.size<5000){toast("Rekaman gagal: file di bawah 5 KB.");return;}
      var ext=type.indexOf("mp4")>=0?"mp4":"webm";
      var name="NOVA_CAM_"+Date.now()+"."+ext;
      downloadBlob(lastVideoBlob,name);
      document.getElementById("videoSize").textContent="("+ (lastVideoBlob.size/1048576).toFixed(1)+" MB)";
      videoReady.classList.remove("hidden");
      saveVideoBtn.onclick=function(){downloadBlob(lastVideoBlob,name);};
    };
    recorder.start(500);recording=true;recStart=Date.now();recBadge.classList.remove("hidden");shutter.classList.add("recording");tickTimer();
  }).catch(function(e){toast("Izin mikrofon diperlukan untuk video bersuara.");showError(e);});
}
function tickTimer(){if(!recording)return;var sec=Math.floor((Date.now()-recStart)/1000);recTimer.textContent=String(Math.floor(sec/60)).padStart(2,"0")+":"+String(sec%60).padStart(2,"0");recTick=setTimeout(tickTimer,250);}
function stopRecording(){if(recorder&&recording){recording=false;clearTimeout(recTick);recorder.stop();recBadge.classList.add("hidden");shutter.classList.remove("recording");}}
shutter.addEventListener("click",function(){
  if(mode==="VIDEO"||mode==="CINEMATIC"){if(recording)stopRecording();else beginRecording();}
  else takePhoto();
});
document.getElementById("lastShot").addEventListener("click",function(){if(lastPhotoUrl)window.open(lastPhotoUrl,"_blank");else toast("Belum ada foto di sesi ini.");});
document.getElementById("galleryBtn").addEventListener("click",function(){if(lastVideoBlob)downloadBlob(lastVideoBlob,"NOVA_CAM_video.webm");else toast("Foto/video otomatis diunduh setelah dibuat.");});
if("serviceWorker" in navigator && location.protocol.indexOf("http")===0) window.addEventListener("load",function(){navigator.serviceWorker.register("./sw.js").catch(showError);});
startCamera();animateZoom();animationLoop();
})();