'use strict';
/*
 * Phone portal served at http://<TV-IP>:8765/ . Zero dependencies.
 * The page reads the access key from ?k= on the QR link and sends it on every
 * API call. It uses SSE to refresh when the TV or another phone changes data.
 */

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, function (c) {
    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
  });
}

function render(opts) {
  var maxPhotos = opts.maxPhotos;
  var version = escapeHtml(opts.version);
  return '<!DOCTYPE html>\n' +
'<html lang="en"><head><meta charset="utf-8">\n' +
'<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">\n' +
'<meta name="theme-color" content="#0B0D12">\n' +
'<title>LumenFrame Sync</title>\n' +
'<style>\n' +
':root{color-scheme:dark}*{box-sizing:border-box}\n' +
'body{margin:0;font:16px/1.4 -apple-system,system-ui,Segoe UI,Roboto,sans-serif;background:#0B0D12;color:#F4F5F8;padding:16px 16px 40px}\n' +
'h1{font-size:20px;margin:4px 0 2px}.sub{color:#9AA3B5;font-size:13px;margin-bottom:14px}\n' +
'.card{background:rgba(20,24,34,.72);border:1px solid rgba(255,255,255,.08);border-radius:16px;padding:14px;margin-bottom:14px;backdrop-filter:blur(20px)}\n' +
'.pill{display:inline-block;padding:4px 10px;border-radius:999px;background:rgba(255,255,255,.1);font-size:13px}\n' +
'.drop{border:2px dashed rgba(255,255,255,.25);border-radius:14px;padding:22px;text-align:center;color:#C7CEDB}\n' +
'.drop.over{border-color:#fff}\n' +
'input[type=file]{display:none}\n' +
'label.btn,button{display:inline-flex;align-items:center;justify-content:center;min-height:44px;padding:10px 14px;border-radius:12px;border:0;background:#fff;color:#0B0D12;font-weight:600;font-size:15px;cursor:pointer}\n' +
'button.ghost{background:rgba(255,255,255,.12);color:#F4F5F8}\n' +
'button.danger{background:#E5484D;color:#fff}\n' +
'.grid{display:grid;grid-template-columns:repeat(3,1fr);gap:10px;margin-top:12px}\n' +
'.tile{position:relative;border-radius:12px;overflow:hidden;background:#141822;aspect-ratio:1/1}\n' +
'.tile img{width:100%;height:100%;object-fit:cover;display:block}\n' +
'.tile .acts{position:absolute;inset:auto 0 0 0;display:flex;gap:4px;justify-content:space-between;padding:6px;background:linear-gradient(transparent,rgba(0,0,0,.75))}\n' +
'.tile .acts button{min-height:34px;min-width:34px;padding:0 6px;font-size:16px;background:rgba(255,255,255,.18);color:#fff;border-radius:8px}\n' +
'.tile .acts button.on{background:#fff;color:#0B0D12}\n' +
'.msg{font-size:14px;margin-top:8px;min-height:18px}.err{color:#FF8A8F}.ok{color:#8FE3A1}\n' +
'.track{display:flex;justify-content:space-between;align-items:center;gap:8px;padding:8px 0;border-top:1px solid rgba(255,255,255,.08)}\n' +
'</style></head><body>\n' +
'<h1>LumenFrame</h1>\n' +
'<div class="sub">Add photos to your TV slideshow · v' + version + '</div>\n' +
'<div class="card"><div class="row" style="display:flex;justify-content:space-between;align-items:center">' +
'<span class="pill" id="slots">– / ' + maxPhotos + ' photos</span><span class="pill" id="live">connecting…</span></div>' +
'<div id="authbox" class="msg err" style="display:none">Scan the QR code shown on your TV to connect.</div></div>\n' +
'<div class="card"><div id="drop" class="drop">Drop photos or ambient MP3/AAC here<br><br>' +
'<label class="btn" for="file">Choose files</label>' +
'<input id="file" type="file" multiple accept="image/jpeg,image/png,image/webp,audio/mpeg,audio/aac,audio/mp4,.jpg,.jpeg,.png,.webp,.mp3,.aac,.m4a"></div>' +
'<div id="upmsg" class="msg"></div></div>\n' +
'<div class="card"><strong>Google Photos album</strong>' +
'<div style="display:flex;gap:8px;margin-top:8px"><input id="gurl" placeholder="https://photos.app.goo.gl/…" style="flex:1;min-height:44px;border-radius:12px;border:1px solid rgba(255,255,255,.15);background:#0E1119;color:#fff;padding:0 12px;font-size:15px">' +
'<button id="gbtn">Import</button></div><div id="gmsg" class="msg"></div></div>\n' +
'<div class="card"><strong>Photos</strong><div class="grid" id="grid"></div></div>\n' +
'<div class="card"><strong>Ambient tracks</strong><div id="tracks"></div></div>\n' +
'<script>\n' +
'(function(){\n' +
'  var MAX=' + maxPhotos + ';\n' +
'  var key=(new URLSearchParams(location.search)).get("k")||"";\n' +
'  var lib=null;\n' +
'  function h(u,o){o=o||{};o.headers=Object.assign({"X-Lumen-Key":key},o.headers||{});return fetch(u,o);}\n' +
'  function esc(s){return String(s).replace(/[&<>"]/g,function(c){return {"&":"&amp;","<":"&lt;",">":"&gt;","\\"":"&quot;"}[c];});}\n' +
'  function say(id,t,cls){var el=document.getElementById(id);el.textContent=t;el.className="msg "+(cls||"");}\n' +
'  function render(){\n' +
'    if(!lib)return;\n' +
'    document.getElementById("slots").textContent=lib.photos.length+" / "+MAX+" photos";\n' +
'    var g=document.getElementById("grid");\n' +
'    g.innerHTML=lib.photos.map(function(p){\n' +
'      var src="/media/"+(p.thumb?"derived/"+p.thumb:p.file)+"?k="+encodeURIComponent(key);\n' +
'      return \'<div class="tile"><img loading="lazy" src="\'+src+\'" alt=""><div class="acts">\'+\n' +
'        \'<button class="\'+(p.favorite?"on":"")+\'" data-a="fav" data-id="\'+p.id+\'" aria-label="Favorite">♥</button>\'+\n' +
'        \'<button data-a="rot" data-id="\'+p.id+\'" aria-label="Rotate">↻</button>\'+\n' +
'        \'<button class="danger" data-a="del" data-id="\'+p.id+\'" aria-label="Delete">✕</button></div></div>\';\n' +
'    }).join("")||\'<div class="msg">No photos yet.</div>\';\n' +
'    var t=document.getElementById("tracks");\n' +
'    t.innerHTML=lib.tracks.map(function(k){return \'<div class="track"><span>\'+esc(k.name)+\'</span><span><button class="ghost" data-a="play" data-id="\'+k.id+\'">\'+(lib.activeTrackId===k.id?"Active":"Use")+\'</button> <button class="danger" data-a="tdel" data-id="\'+k.id+\'">✕</button></span></div>\';}).join("")||\'<div class="msg">No ambient tracks.</div>\';\n' +
'  }\n' +
'  function load(){return h("/api/library").then(function(r){if(r.status===401){document.getElementById("authbox").style.display="block";throw new Error("auth");}return r.json();}).then(function(j){lib=j;render();}).catch(function(){});}\n' +
'  function upload(files){\n' +
'    var fd=new FormData();var n=0;Array.prototype.forEach.call(files,function(f){fd.append("files",f,f.name);n++;});\n' +
'    if(!n)return;say("upmsg","Uploading "+n+" file(s)…");\n' +
'    return h("/api/upload",{method:"POST",body:fd}).then(function(r){return r.json();}).then(function(j){\n' +
'      if(!j.ok){say("upmsg",j.error,"err");return;}\n' +
'      var msg="Added "+j.added.length+".";if(j.errors&&j.errors.length)msg+=" Skipped "+j.errors.length+": "+j.errors[0].error;\n' +
'      say("upmsg",msg,j.errors&&j.errors.length?"err":"ok");load();\n' +
'    }).catch(function(){say("upmsg","Upload failed — check Wi-Fi.","err");});\n' +
'  }\n' +
'  var file=document.getElementById("file");\n' +
'  file.addEventListener("change",function(){upload(file.files);file.value="";});\n' +
'  var drop=document.getElementById("drop");\n' +
'  ["dragenter","dragover"].forEach(function(e){drop.addEventListener(e,function(ev){ev.preventDefault();drop.classList.add("over");});});\n' +
'  ["dragleave","drop"].forEach(function(e){drop.addEventListener(e,function(ev){ev.preventDefault();drop.classList.remove("over");});});\n' +
'  drop.addEventListener("drop",function(ev){upload(ev.dataTransfer.files);});\n' +
'  document.getElementById("gbtn").addEventListener("click",function(){\n' +
'    var u=document.getElementById("gurl").value.trim();if(!u)return;say("gmsg","Importing album… this can take a minute.");\n' +
'    h("/api/gphotos/import",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({url:u})}).then(function(r){return r.json();}).then(function(j){\n' +
'      if(!j.ok){say("gmsg",j.error,"err");return;}say("gmsg","Imported "+j.imported+" photo(s)"+(j.failed?", "+j.failed+" failed":"")+".","ok");load();\n' +
'    }).catch(function(){say("gmsg","Import failed.","err");});\n' +
'  });\n' +
'  document.getElementById("grid").addEventListener("click",function(ev){\n' +
'    var b=ev.target.closest("button[data-a]");if(!b)return;var id=b.getAttribute("data-id"),a=b.getAttribute("data-a");\n' +
'    if(a==="del"&&!confirm("Delete this photo?"))return;\n' +
'    var req;\n' +
'    if(a==="fav")req=h("/api/photos/"+id+"/favorite",{method:"POST",headers:{"Content-Type":"application/json"},body:"{}"});\n' +
'    else if(a==="rot")req=h("/api/photos/"+id+"/rotate",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({direction:"cw"})});\n' +
'    else req=h("/api/photos/"+id,{method:"DELETE"});\n' +
'    req.then(load);\n' +
'  });\n' +
'  document.getElementById("tracks").addEventListener("click",function(ev){\n' +
'    var b=ev.target.closest("button[data-a]");if(!b)return;var id=b.getAttribute("data-id"),a=b.getAttribute("data-a");\n' +
'    var req=a==="play"?h("/api/tracks/"+id+"/activate",{method:"POST"}):h("/api/tracks/"+id+"/delete",{method:"POST"});\n' +
'    req.then(load);\n' +
'  });\n' +
'  if(window.EventSource){\n' +
'    var es=new EventSource("/events?k="+encodeURIComponent(key));\n' +
'    es.addEventListener("open",function(){document.getElementById("live").textContent="live";});\n' +
'    es.addEventListener("error",function(){document.getElementById("live").textContent="reconnecting…";});\n' +
'    es.addEventListener("library",function(ev){try{lib=JSON.parse(ev.data);render();}catch(e){}});\n' +
'  }\n' +
'  load();\n' +
'})();\n' +
'</script></body></html>';
}

module.exports = { render: render };
