import {normalize,validate,formatTime,parseTime,cueList,followCue} from './model.js';
import {transport,mediaTimeMs} from './audio-clock.js';
import {cueSchedule,frameForMs,lyricLayout,lyricOpacity} from './preview-timing.js';
import {readAsset,pcmPeaks} from './storage-bytes.js';
import {verifiedVocal,checkVisual} from './material-check.js';
import {unpack} from './zip.js';
const $=id=>document.getElementById(id), audio=$('audio'), canvas=$('wave'), ctx=canvas.getContext('2d');
const clock='lumixx-pcm-ms-v1', clone=structuredClone;
const db=new Promise((resolve,reject)=>{
 const r=indexedDB.open('lumixx-mobile',2);
 r.onupgradeneeded=()=>{
  for(const name of ['projects','media','assetParts','imports'])if(!r.result.objectStoreNames.contains(name))
   r.result.createObjectStore(name,name==='projects'?{keyPath:'id'}:undefined);
 };
 r.onblocked=()=>queueMicrotask(()=>say('請關閉此網站的其他分頁，再開啟本頁以更新資料庫。現有草稿會保留。',true));
 r.onsuccess=()=>{r.result.onversionchange=()=>r.result.close();resolve(r.result);};r.onerror=()=>reject(r.error);
});
async function transact(stores,mode,fn){
 const connection=await db;
 return new Promise((resolve,reject)=>{
  const tx=connection.transaction(stores,mode);
  let result, requestError;
  tx.onerror=e=>{requestError=e.target.error??requestError;};
  tx.onabort=()=>reject(requestError??tx.error??Error('儲存交易未完成。'));
  try{result=fn(tx);}catch(e){tx.abort();reject(e);return;}
  tx.oncomplete=()=>resolve(result?.result);

 });
}
const get=(store,key)=>transact(store,'readonly',tx=>tx.objectStore(store).get(key));
const all=()=>transact('projects','readonly',tx=>tx.objectStore('projects').getAll());
let project, media, urls=[], busyLibrary=false, repairTarget=null, libraryRender=0, peaks, waveRevision=0, span=[0,1], zoomAnchor=0, drag;
const video=$('background'),stage=$('stage');
let backgroundUrl, scheduleRows=[], previewConfig, videoFailed=false;
let past=[],future=[], frame, lastPosition=0, writeChain=Promise.resolve(), changedRevision=0, storedRevision=0, timer, failed=false;
const say=(message,bad=false)=>{
 for(const id of ['message','tap-message']){$(id).textContent=message;$(id).classList.toggle('bad',bad);}
};
const saveStatus=(message,bad=false)=>{$('save-state').textContent=message;$('save-state').classList.toggle('bad',bad);};
const audioTime=()=>player.position;
const active=()=>project?.timeline.captions[project.selected];
const getDuration=()=>Number.isFinite(audio.duration)?Math.round(audio.duration*1000):project?.manifest.durationMs;
const progress=p=>{const rows=p.timeline.captions, issues=validate(p.timeline,p.manifest.durationMs),
 confirmed=rows.filter((c,i)=>!issues.has(i)&&c.needsReview===false&&c.endMs>c.startMs&&Number.isFinite(c.startMs)).length;return {confirmed,total:rows.length,percent:rows.length?Math.round(confirmed*100/rows.length):0};};
function write(){
 clearTimeout(timer);
 if(!project||changedRevision===storedRevision&&!failed)return writeChain;
 const revision=changedRevision,snapshot=clone(project);snapshot.updatedAt=new Date().toISOString();
 writeChain=writeChain.catch(()=>{}).then(async()=>{
  try{
   await transact('projects','readwrite',tx=>{
    const records=tx.objectStore('projects'), r=records.get(snapshot.id);
    r.onsuccess=()=>{
     const current=r.result;
     if(!current){tx.abort();return;}
     records.put({...current,timeline:snapshot.timeline,selected:snapshot.selected,position:snapshot.position,
       rate:snapshot.rate,track:snapshot.track,previewMode:snapshot.previewMode,updatedAt:snapshot.updatedAt});
    };
   });
   if(project?.id===snapshot.id&&revision===changedRevision){storedRevision=revision;failed=false;project.updatedAt=snapshot.updatedAt;saveStatus('本機已儲存 '+new Date(snapshot.updatedAt).toLocaleTimeString('zh-TW'));}
  }catch(e){
   if(project?.id===snapshot.id){failed=true;saveStatus('本機儲存失敗。請先匯出 JSON。'+(e.name==='QuotaExceededError'?' 裝置空間不足。':''),true);}
  }
 });
 return writeChain;
}
function schedule(edit=true){
 if(!project)return;
 const ms=audioTime();if(ms!==null)project.position=Math.round(ms);
 changedRevision++;if(edit)saveStatus('儲存中…');
 clearTimeout(timer);timer=setTimeout(write,edit?80:350);
}
window.addEventListener('pagehide',()=>{if(project){schedule(false);void write();}});
document.addEventListener('visibilitychange',()=>{if(document.hidden&&project){schedule(false);void write();}});
window.addEventListener('beforeunload',e=>{if(failed||changedRevision!==storedRevision){e.preventDefault();e.returnValue='';}});
const roleKeys=['mix','vocal','original','lyrics','background','vocalOriginal','cover'];
const range=generation=>IDBKeyRange.bound([generation],[generation,[]]);
function eraseGeneration(tx,generation){if(generation)tx.objectStore('assetParts').delete(range(generation));}
async function asset(p,role,legacy){
 const info=p.overrides?.[role]??p.assets?.[role];
 if(!info&&!p.assets)return role==='cover'?p.cover:legacy?.[role];
 if(!info)return null;
 const parts=[];
 for(let i=0;i<info.parts;i++){
  const bytes=await get('assetParts',[info.generation??p.generation,role,i]);
  if(!bytes||bytes.byteLength!==Math.min(2*1024**2,info.size-i*2*1024**2))
   throw Error('儲存的 '+role+' 素材不完整。請從專案卡片修復素材。');
  parts.push(bytes);
 }
 return new Blob(parts,{type:info.type});
}
async function coverSource(blob){
 if(!blob||blob.size>2*1024**2)return null;
 return new Promise((resolve,reject)=>{
   const f=new FileReader();f.onload=()=>resolve(f.result);f.onerror=()=>reject(f.error);f.readAsDataURL(blob);
 });
}
const bytesLabel=b=>new Intl.NumberFormat('zh-TW',{maximumFractionDigits:1}).format((b??0)/1024**2)+' MB';
async function estimate(){try{return await navigator.storage?.estimate?.();}catch{return null;}}
async function library(){
 const serial=++libraryRender;
 const [entries,usage]=await Promise.all([all(),estimate()]);
 if(serial!==libraryRender||project)return;
 $('library').hidden=false;$('editor').hidden=true;
 entries.sort((a,b)=>b.updatedAt.localeCompare(a.updatedAt));
 $('storage-usage').textContent=entries.length+' 首歌曲'+(usage?.quota?
  ' · 網站已用約 '+bytesLabel(usage.usage)+'／'+bytesLabel(usage.quota)+'（瀏覽器估算）':
  ' · 已記錄素材約 '+bytesLabel(entries.reduce((sum,p)=>sum+Object.values(p.assets??{}).reduce((n,a)=>n+a.size,0),0))+'（舊專案未計入）');
 $('projects').replaceChildren();
 if(!entries.length){const p=document.createElement('p');p.textContent='目前還沒有專案。請匯入桌面版產生的 ZIP。';$('projects').append(p);}
 for(const p of entries){
  const card=document.createElement('article');card.className='project';
  const button=document.createElement('button');button.className='project-open';
  const cover=document.createElement('div');cover.className='project-cover';cover.textContent='LumiXX';
  void asset(p,'cover').then(coverSource).then(src=>{
   if(!src||!cover.isConnected)return;
   const img=document.createElement('img');img.alt='';
   img.onload=()=>{if(cover.isConnected)cover.replaceChildren(img);};
   img.src=src;
  }).catch(()=>{});
  const name=document.createElement('strong');name.textContent=p.manifest.title;
  const detail=document.createElement('small'), state=progress(p);
  detail.textContent=p.manifest.artist+' · '+formatTime(p.manifest.durationMs)+' · '+state.confirmed+'／'+state.total+' 句 · '+state.percent+'%';
  const edited=document.createElement('small');edited.textContent=(state.percent===100?'已確認':'校正中')+' · '+new Date(p.updatedAt).toLocaleString('zh-TW');
  const meter=document.createElement('progress');meter.max=100;meter.value=state.percent;meter.setAttribute('aria-label','校正進度');
  button.append(cover,name,detail,meter,edited);button.onclick=()=>open(p).catch(e=>say(e.message+' 如素材無法讀取，可從專案卡片修復；歌詞仍可匯出。',true));
  const actions=document.createElement('div');actions.className='actions';
  const repair=document.createElement('button');repair.textContent='修復素材';repair.onclick=()=>{
   if(busyLibrary||project)return;repairTarget=p;$('import').click();
  };
  const remove=document.createElement('button');remove.textContent='刪除專案';remove.onclick=async()=>{
   if(busyLibrary||project||!confirm('刪除「'+p.manifest.title+'」及這份裝置上的校正草稿？'))return;
   busyLibrary=true;
   try{
    await transact(['projects','media','assetParts'],'readwrite',tx=>{
     tx.objectStore('projects').delete(p.id);tx.objectStore('media').delete(p.id);eraseGeneration(tx,p.generation);
     for(const data of Object.values(p.overrides??{}))eraseGeneration(tx,data.generation);
    });say('已刪除選取的本機專案。');await library();
   }catch(e){say('刪除失敗：'+e.message,true);}finally{busyLibrary=false;}
  };
  actions.append(repair,remove);card.append(button,actions);$('projects').append(card);
 }
}
async function isWav(blob){if(!blob||blob.size<12)return false;const header=new DataView(await blob.slice(0,12).arrayBuffer());return header.getUint32(0)===0x52494646&&header.getUint32(8)===0x57415645;}
$('import-normal').onclick=()=>{if(!busyLibrary&&!project){repairTarget=null;$('import').click();}};
$('import').onchange=async e=>{
 const file=e.target.files[0], target=repairTarget;e.target.value='';repairTarget=null;
 if(!file||busyLibrary||project)return;
 busyLibrary=true;$('import-normal').disabled=true;
 const generation=crypto.randomUUID();
 let committed=false;
 try{
  say('正在檢查編輯包…');
  const items=await unpack(file);
  if(!items['manifest.json']||!items['timeline.json']||!await isWav(items['mix.wav'])||!items['lyrics.txt'])
   throw Error('缺少專案資訊、歌詞、時間軸或校時用 PCM。');
  const manifest=JSON.parse(await items['manifest.json'].text());
  if(manifest.schema!=='lumixx-mobile-package'||manifest.version!==1||manifest.clock!==clock||typeof manifest.projectId!=='string'||
      !Number.isFinite(manifest.durationMs)||manifest.durationMs<=0||typeof manifest.title!=='string'||!/^[a-f0-9]{64}$/.test(manifest.audioHash)||
      !/^[a-f0-9]{64}$/.test(manifest.baseDigest))throw Error('編輯包版本或時間基準不支援。');
  if(target&&(target.manifest.projectId!==manifest.projectId||target.manifest.audioHash!==manifest.audioHash||
      target.manifest.clock!==manifest.clock||['mixHash','backgroundHash','vocalHash'].some(k=>target.manifest[k]&&target.manifest[k]!==manifest[k])))
   throw Error('請選擇該專案原本的 ZIP。歌曲或素材基準不符，現有資料未變更。');
  const raw=JSON.parse(await items['timeline.json'].text());
  if((await readAsset(new Blob([JSON.stringify(raw)]))).hash!==manifest.baseDigest)throw Error('原始時間軸驗證失敗。');
  const timeline=normalize(raw), original=items['original.mp3']??items['original.wav'], background=items['background.mp4'];
  if(!original?.size)throw Error('找不到原始音檔。');
  if(manifest.preview){
   const c=manifest.preview;
   if(!background?.size||c.width!==1920||c.height!==1080||c.fps!==30||!Number.isInteger(c.backgroundFrames)||c.backgroundFrames<=0||
      !Number.isFinite(c.backgroundFps)||c.backgroundFps<=0||!c.typography?.lyric||
      !/^[a-f0-9]{64}$/.test(manifest.backgroundHash)||!/^[a-f0-9]{64}$/.test(manifest.mixHash))
    throw Error('行動影片背景、音訊或樣式不完整。');
  }
  const vocal=items['vocal.wav'];
  if((vocal&&!await isWav(vocal))||(vocal&&!manifest.vocalHash)||(manifest.vocalHash&&!vocal))throw Error('純人聲 PCM 不完整。');
  const incoming={mix:items['mix.wav'],vocal,original,lyrics:items['lyrics.txt'],background,
   vocalOriginal:items['vocal-original.mp3']??items['vocal-original.wav'],
   cover:Object.entries(items).find(([key])=>key.startsWith('cover.'))?.[1]};
  const total=Object.values(incoming).reduce((sum,blob)=>sum+(blob?.size??0),0), usage=await estimate();
  if(usage?.quota&&Number.isFinite(usage.usage)&&total>usage.quota-usage.usage)
   throw Error('裝置剩餘空間不足以匯入 '+bytesLabel(total)+'。現有專案與草稿已保留。');
  await transact('imports','readwrite',tx=>tx.objectStore('imports').add(Date.now(),generation));
  const digests={original:manifest.audioHash,mix:manifest.mixHash,background:manifest.backgroundHash,vocal:manifest.vocalHash}, assets={};
  for(const role of roleKeys){
   const blob=incoming[role];if(!blob)continue;
   say('正在保存素材 '+(Object.keys(assets).length+1)+'／'+Object.values(incoming).filter(Boolean).length+'…');
   const info=await readAsset(blob,(bytes,i)=>transact('assetParts','readwrite',tx=>
    tx.objectStore('assetParts').add(bytes,[generation,role,i])));
   if(digests[role]&&info.hash!==digests[role])throw Error('素材驗證失敗（'+role+'）。現有專案未變更。');
   assets[role]=info;
  }
  const item={id:generation,manifest,timeline,selected:0,position:0,rate:1,track:'mix',
   updatedAt:new Date().toISOString()};
  // A project becomes visible only after all byte records have committed.
  await transact(['projects','media','assetParts','imports'],'readwrite',tx=>{
   tx.objectStore('imports').delete(generation);
   const projects=tx.objectStore('projects');
   if(!target){projects.add({...item,generation,assets});return;}
   const r=projects.get(target.id);
   r.onsuccess=()=>{
    const latest=r.result;
    if(!latest||latest.manifest.projectId!==manifest.projectId||latest.manifest.audioHash!==manifest.audioHash){tx.abort();return;}
    const {cover,...preserved}=latest;
    projects.put({...preserved,generation,assets});
    tx.objectStore('media').delete(latest.id);eraseGeneration(tx,latest.generation);
   };
  });
  committed=true;say(target?'已修復素材，原有歌詞及校正進度已保留。':'已匯入獨立專案。');await library();
 }catch(error){
  if(!committed){
   await transact(['assetParts','imports'],'readwrite',tx=>{
    eraseGeneration(tx,generation);tx.objectStore('imports').delete(generation);
   }).catch(()=>{});
   say(error.name==='QuotaExceededError'?'本機空間不足，匯入已取消。既有專案已保留。':error.message,true);
  }else say('已儲存，重新開啟可查看專案。'+error.message,true);
 }finally{busyLibrary=false;$('import-normal').disabled=false;}
};
async function open(p){
 if(project||busyLibrary)return;
 busyLibrary=true;
 try{
  say('');
  const latest=await get('projects',p.id);
  if(!latest)throw Error('找不到該專案。');
  p=latest;
  const legacy=p.assets?null:await get('media',p.id).catch(()=>null);
  const issues=[], load=async role=>{
   try{return await asset(p,role,legacy);}
   catch(e){issues.push(e.message);return null;}
  };
  const background=await load('background');
  const track=p.track==='vocal'&&(p.overrides?.vocal||p.assets?.vocal||legacy?.vocal)?'vocal':'mix';
  const sound=await load(track);
  if(!sound)issues.push('缺少本機音訊。');
  if(p.manifest.preview&&!background)issues.push('缺少本機背景。');
  project=p;media={background,vocal:p.overrides?.vocal??p.assets?.vocal??legacy?.vocal,initial:sound,track,legacy};
  past=[];future=[];changedRevision=storedRevision=0;failed=false;lastPosition=0;
  $('title').textContent=p.manifest.title;$('artist').textContent=p.manifest.artist??'';
  $('rate').value=p.rate===1?'1':String(p.rate).replace(/^0/,'');
  $('track-label').hidden=!media.vocal;$('track').value=track;
  $('library').hidden=true;$('editor').hidden=false;
  loadPreview();
  saveStatus('上次儲存 '+new Date(p.updatedAt).toLocaleString('zh-TW'));render();
  await loadTrack(track,p.position,false);
  if(issues.length)say(issues.join(' ')+' 草稿仍可編輯與匯出。可返回首頁選擇「修復素材」。',true);
 }finally{busyLibrary=false;}
}
$('back').onclick=async()=>{
 if(materialBusy)return;
 player.stop();schedule(false);await write();
 if(failed){say('草稿尚未儲存。請先匯出 JSON。',true);return;}
 project=null;media=null;waveRevision++;trackGeneration++;loadingTrack=false;video.pause();video.removeAttribute('src');video.load();
 if(backgroundUrl)URL.revokeObjectURL(backgroundUrl);backgroundUrl=null;audio.removeAttribute('src');audio.load();urls.forEach(url=>URL.revokeObjectURL(url));urls=[];
 await library().catch(e=>say(e.message,true));
};
const player=transport(audio,()=>{if(project){paint();syncVideoPlayback();animate();}},e=>say(e.message,true));
let trackGeneration=0, loadingTrack=false;
async function loadTrack(track,position,keep){
 const owner=project, data=media, revision=++trackGeneration;
 loadingTrack=true;$('track').disabled=true;
 try{
  const blob=data.initial&&data.track===track?data.initial:await asset(owner,track,data.legacy);
  data.initial=null;
  if(project!==owner||revision!==trackGeneration)return;
  if(!blob){$('track').value=owner.track;return;}
  const url=URL.createObjectURL(blob);urls.push(url);
  zoomAnchor=0;peaks=null;player.load(url,{position,rate:owner.rate,keep});
  owner.track=track;schedule(false);
  void readWave(blob);
 }catch(e){if(project===owner)say(e.message,true);}
 finally{if(revision===trackGeneration){loadingTrack=false;paint();}}
}
audio.addEventListener('loadedmetadata',()=>{
 const keep=audio.src;
 urls=urls.filter(url=>{if(url===keep)return true;URL.revokeObjectURL(url);return false;});
});
async function readWave(blob){
 const revision=++waveRevision;peaks=null;$('wave-state').textContent='讀取波形…';
 try{
  const result=await pcmPeaks(blob,()=>revision!==waveRevision);
  if(revision!==waveRevision||!result)return;
  peaks=result;$('wave-state').textContent='';paint();
 }catch{if(revision===waveRevision)$('wave-state').textContent='波形無法解碼，仍可使用播放進度條。';}
}
function animate(){
 if(frame||audio.paused||!project)return;
 frame=requestAnimationFrame(()=>{
  frame=0;if(!project)return;paint();
  const t=audioTime();if(t!==null&&Math.abs(lastPosition-t)>=1250){lastPosition=t;schedule(false);}
  animate();
 });
}
audio.addEventListener('pause',()=>{if(project&&player.ready)schedule(false);});
audio.addEventListener('seeked',()=>{if(project&&player.ready)schedule(false);});
function draw(ms){
 const duration=getDuration()||1, requested=Number($('zoom').value)||duration, widthMs=Math.min(duration,requested);
 if(ms<zoomAnchor||ms>zoomAnchor+widthMs)zoomAnchor=Math.min(duration-widthMs,Math.max(0,ms-widthMs*.2));
 const from=Math.min(Math.max(0,zoomAnchor),duration-widthMs),to=from+widthMs;
 span=[from,to];$('window-start').textContent=formatTime(from);$('window-end').textContent=formatTime(to);
 const rect=canvas.getBoundingClientRect(), width=Math.max(1,Math.round(rect.width)), height=Math.max(1,Math.round(rect.height));
 if(canvas.width!==width||canvas.height!==height){canvas.width=width;canvas.height=height;}
 const x=t=>(t-from)/widthMs*width, y=height/2;ctx.clearRect(0,0,width,height);
 const cue=active();
 if(Number.isFinite(cue?.startMs)&&Number.isFinite(cue.endMs)){
  const left=x(drag?.key==='startMs'?drag.value:cue.startMs),right=x(drag?.key==='endMs'?drag.value:cue.endMs);
  ctx.fillStyle='#4b3563';ctx.fillRect(left,0,right-left,height);
  ctx.fillStyle='#ad83ed';ctx.fillRect(left-2,0,4,height);ctx.fillRect(right-2,0,4,height);
 }
 if(peaks){
  ctx.beginPath();ctx.strokeStyle='#b9a0de';
  for(let i=0;i<width;i++){
   const start=Math.max(0,Math.floor((from+i/width*widthMs)/peaks.binMs));
   const end=Math.min(peaks.min.length,Math.max(start+1,Math.ceil((from+(i+1)/width*widthMs)/peaks.binMs)));
   let lo=0,hi=0;for(let j=start;j<end;j++){lo=Math.min(lo,peaks.min[j]);hi=Math.max(hi,peaks.max[j]);}
   ctx.moveTo(i,y-hi*y*.93);ctx.lineTo(i,y-lo*y*.93);
  }
  ctx.stroke();
 }
 ctx.fillStyle='#fff2bd';ctx.fillRect(x(ms),0,2,height);
}
function paint(){
 if(!project)return;
 $('play').textContent=player.playing?'暫停':'播放';$('play').disabled=!player.ready&&!player.playing;
 $('loop').textContent=player.looping?'取消循環':'循環本句';
 $('track').disabled=loadingTrack||!player.ready;
 const ms=audioTime();if(ms===null)return;
 $('clock').textContent=$('tap-clock').textContent=formatTime(ms);
 $('position').max=getDuration()||1;$('position').value=Math.round(ms);
 paintPreview(ms);
 draw(ms);
}
function projectStyle(element,source,keys){
 for(const key of keys){
  const v=source?.[key];
  if(typeof v==='number'&&Number.isFinite(v))element.style[key]=['lineHeight','fontWeight','opacity'].includes(key)?String(v):v+'px';
  else if(typeof v==='string'&&!/url\s*\(|[;{}]/i.test(v))element.style[key]=v;
 }
}
function loadPreview(){
 const typography=project.manifest.preview?.typography??{fadeSeconds:.2,lyric:{fontFamily:'Montserrat, sans-serif',fontSize:64,fontWeight:500,color:'#FFF8FF',maxWidth:'80%',textAlign:'center'}};
 const branding=project.manifest.preview?.branding??{};
 previewConfig={...project.manifest.preview,typography,fps:30};
 for(const id of ['stage-lyric','brand','brand-artist','brand-title']) $(id).removeAttribute('style');
 projectStyle($('stage-lyric'),typography.lyric,['fontFamily','fontSize','fontWeight','letterSpacing','lineHeight','color','textAlign','maxWidth','textShadow']);
 Object.assign($('stage-lyric').style,lyricLayout);
 projectStyle($('brand'),typography.brand,['position','top','left','fontFamily','color','opacity','textShadow','pointerEvents']);
 projectStyle($('brand-artist'),typography.artist,['fontSize','fontWeight','letterSpacing','lineHeight']);
 projectStyle($('brand-title'),typography.title,['fontSize','fontWeight','letterSpacing','lineHeight','marginTop']);
 $('brand-artist').textContent=branding.artist??'';$('brand-title').textContent=branding.title??'';
 videoFailed=false;video.muted=true;
 if(backgroundUrl){video.pause();video.removeAttribute('src');video.load();URL.revokeObjectURL(backgroundUrl);}
 backgroundUrl=media.background?URL.createObjectURL(media.background):null;
 $('preview-mode').options[0].disabled=!backgroundUrl;
 $('preview-mode').value=backgroundUrl&&project.previewMode!=='text'?'video':'text';
 if(!backgroundUrl)$('video-status').textContent='這是舊版編輯包，只有純文字預覽。';
 setPreviewMode();
}
function setPreviewMode(){
 const visible=$('preview-mode').value==='video'&&Boolean(backgroundUrl);
 video.hidden=!visible;$('brand').hidden=!visible;
 if(visible&&video.getAttribute('src')!==backgroundUrl){video.src=backgroundUrl;video.load();}
 else if(!visible&&video.hasAttribute('src')){video.pause();video.removeAttribute('src');video.load();}
 if(visible)$('video-status').textContent='';
 paint();syncVideoPlayback();
}
function syncVideoPlayback(){
 if(video.hidden||videoFailed||!player.ready||audio.paused){if(!video.paused)video.pause();return;}
 if(video.playbackRate!==audio.playbackRate)video.playbackRate=audio.playbackRate;
 if(video.paused)video.play().catch(e=>{
  if(e.name!=='AbortError'&&!video.hidden){
   videoFailed=true;$('video-status').textContent='背景影片無法連續播放，可切換純文字預覽。';
  }
 });
}
video.loop=true;
video.addEventListener('loadedmetadata',()=>{paint();syncVideoPlayback();});
video.addEventListener('error',()=>{if(!video.hidden){videoFailed=true;$('video-status').textContent='背景影片無法解碼，請改用純文字預覽。';}});
$('preview-mode').onchange=()=>{
 project.previewMode=$('preview-mode').value;videoFailed=false;setPreviewMode();schedule(false);
};
function paintPreview(ms){
 const {fps,typography,backgroundFps,backgroundFrames}=previewConfig;
 const frame=frameForMs(ms,fps), lyric=$('stage-lyric');
 const row=scheduleRows.find(r=>frame>=r.start&&frame<r.end+r.tail);
 followCue($('cues'),row?project.timeline.captions.indexOf(row.cue):null,!audio.paused);
 lyric.textContent=row?.cue.text??'';
 lyric.style.opacity=row?lyricOpacity(frame-row.start,row.end-row.start,row.tail,typography.fadeSeconds,fps):0;
 if(video.hidden||videoFailed||video.readyState<1||video.seeking||!Number.isFinite(video.duration)||(!backgroundFps&&!project.overrides?.background))return;
 const cycle=Math.max(1,Math.round(project.overrides?.background?video.duration*fps:backgroundFrames*fps/backgroundFps));
 const target=(frame%cycle)/fps;
 if(Math.abs(video.currentTime-target)>(audio.paused?.012:.085))video.currentTime=Math.min(target,video.duration-.001);
}
new ResizeObserver(()=>paint()).observe(canvas);
new ResizeObserver(()=>{
 stage.style.transform='scale('+($('preview').clientWidth/1920)+')';
}).observe($('preview'));
function render(){
 if(!project)return;
 const cues=project.timeline.captions, cue=active();
 const issues=validate(project.timeline,getDuration());
 scheduleRows=cueSchedule(project.timeline,30,previewConfig.typography.fadeSeconds,Math.ceil(getDuration()*30/1000));
 const chronological=$('cue-order').value==='time';
 let heading=false;
 $('cues').replaceChildren(...cueList(cues,chronological).flatMap(({cue:c,index:i,timed})=>{
  if($('only-review').checked&&c.needsReview===false&&!issues.has(i))return [];
  const button=document.createElement('button'),text=document.createElement('span'),badge=document.createElement('small');
  button.className='cue';button.setAttribute('aria-current',String(i===project.selected));text.textContent=c.text;
  button.dataset.cueIndex=i;
  badge.textContent=formatTime(c.startMs)+'–'+formatTime(c.endMs)+' · '+(issues.has(i)?'時間異常':c.needsReview===false?'已確認':'待確認');
  button.append(text,badge);button.onclick=()=>select(i,true);
  if(!chronological||timed||heading)return [button];
  heading=true;const label=document.createElement('h3');label.className='cue-group';label.textContent='未對時';
  return [label,button];
 }));
 $('lyric-text').value=cue?.text??'';for(const key of ['startMs','endMs'])$(key).value=Number.isFinite(cue?.[key])?formatTime(cue[key]):'';
 $('confirmed').checked=cue?.needsReview===false;$('display').checked=Boolean(cue?.display);
 $('issue').textContent=issues.get(project.selected)?.join('、')??'';
 for(const id of ['lyric-text','startMs','endMs','delete','confirmed','display'])$(id).disabled=!cue;
 $('undo').disabled=$('tap-undo').disabled=!past.length;$('redo').disabled=!future.length;
 $('tap-prev').textContent=cues[project.selected-1]?.text??'';
 $('tap-current').textContent=cue?.text??'尚無歌詞';
 $('tap-next').textContent=cues[project.selected+1]?.text??'';
 const stats=progress(project);$('tap-progress').value=stats.percent;$('tap-count').textContent=stats.confirmed+'／'+stats.total+' 句已確認 · '+stats.percent+'%';
 paint();
}
function select(i,jump=false){
 if(!project||i<0||i>=project.timeline.captions.length)return;
 player.clearLoop();project.selected=i;
 const cue=active();if(jump&&Number.isFinite(cue.startMs))player.seek(cue.startMs);
 render();schedule(false);$('cues').querySelector('[aria-current=true]')?.scrollIntoView({block:'nearest'});
}
function snapshot(){return {rows:clone(project.timeline.captions),selected:project.selected};}
function mutate(fn){
 past.push(snapshot());if(past.length>100)past.shift();future=[];
 fn(project.timeline.captions);render();schedule();
}
function patch(change,advance=false){
 if(!active())return;
 mutate(rows=>{
  const prior=rows[project.selected], next={...prior,...change};
  if('startMs'in change||'endMs'in change){
   next.timestampMs=next.startMs;next.manualTiming=true;
   if(next.words)next.words=next.words.map(w=>({...w,needsReview:true}));
  }
  rows[project.selected]=next;
  if(advance)project.selected=Math.min(rows.length-1,project.selected+1);
 });
}
function history(redo){
 const stack=redo?future:past;if(!stack.length)return;
 (redo?past:future).push(snapshot());const state=stack.pop();
 project.timeline.captions=state.rows;project.selected=state.selected;player.clearLoop();render();schedule();
}
function capture(key,mode){
 const t=audioTime(), cue=active();
 if(t===null||!cue){say('請等音訊定位完成。',true);return;}
 const time=Math.round(t), quick=mode==='tap'&&$('quick').checked;
 if(mode==='tap'&&(quick||key==='endMs'))player.clearLoop();
 if(quick){
  patch({startMs:time,endMs:cue.endMs>time?cue.endMs:null,needsReview:true,display:cue.endMs>time},true);
 }else if(mode==='tap'&&key==='endMs'){
  if(!Number.isFinite(cue.startMs)||time<=cue.startMs){say('請先記錄有效的開始時間。',true);return;}
  patch({endMs:time,needsReview:false,display:true},true);
 }else patch({[key]:time,needsReview:true});
}
$('play').onclick=$('tap-play').onclick=()=>player.toggle();
$('loop').onclick=()=>player.repeat(active());
$('position').oninput=e=>player.seek(Number(e.target.value));
$('zoom').onchange=()=>{zoomAnchor=Math.max(0,(audioTime()??0)-(Number($('zoom').value)||0)/3);paint();};
$('rate').onchange=e=>{project.rate=Number(e.target.value);player.rate(project.rate);schedule(false);};
$('track').onchange=e=>{const ms=audioTime();if(ms===null){e.target.value=project.track;return;}void loadTrack(e.target.value,ms,true);};
$('prev').onclick=()=>select(project.selected-1,true);$('next').onclick=()=>select(project.selected+1,true);
$('only-review').onchange=render;
$('cue-order').onchange=render;
$('lyric-text').onchange=e=>{if(!e.target.value.trim()){render();return;}patch({text:e.target.value,needsReview:true});};
$('confirmed').onchange=e=>{
 if(e.target.checked&&(validate(project.timeline,getDuration()).has(project.selected)||!Number.isFinite(active()?.startMs)||!Number.isFinite(active()?.endMs))){
  say('請先補齊時間並修正異常。',true);render();return;
 }
 patch({needsReview:!e.target.checked});
};
$('display').onchange=e=>patch({display:e.target.checked});
for(const key of ['startMs','endMs'])$(key).onchange=e=>{try{patch({[key]:parseTime(e.target.value),needsReview:true});}catch(err){say(err.message,true);render();}};
for(const btn of document.querySelectorAll('[data-capture]'))btn.onclick=()=>capture(btn.dataset.capture);
for(const box of document.querySelectorAll('[data-boundary]')){
 for(const delta of [-500,-100,-50,50,100,500]){
  const btn=document.createElement('button');btn.textContent=(delta>0?'+':'−')+Math.abs(delta/1000)+' 秒';
  btn.onclick=()=>{const key=box.dataset.boundary,value=active()?.[key];if(Number.isFinite(value))patch({[key]:Math.max(0,value+delta),needsReview:true});};box.append(btn);
 }
}
$('add').onclick=()=>{
 const text=prompt('新增歌詞文字');if(!text?.trim())return;
 mutate(rows=>{rows.splice(active()?project.selected+1:0,0,{text:text.trim(),startMs:null,endMs:null,needsReview:true,display:false});project.selected=Math.min(rows.length-1,project.selected+1);});
};
$('delete').onclick=()=>{if(active()&&confirm('刪除這句歌詞？')){player.clearLoop();mutate(rows=>{rows.splice(project.selected,1);project.selected=Math.max(0,Math.min(project.selected,rows.length-1));});}};
$('undo').onclick=$('tap-undo').onclick=()=>history(false);$('redo').onclick=()=>history(true);
$('batch').onclick=()=>{
 const delta=Number($('shift').value), from=$('scope').value==='all'?0:project.selected;
 if(!Number.isSafeInteger(delta)||!delta){say('請輸入非零的整數毫秒。',true);return;}
 const shift=t=>Number.isFinite(t)?t+delta:t;
 const rows=project.timeline.captions.map((c,i)=>i<from||(!Number.isFinite(c.startMs)&&!Number.isFinite(c.endMs))?c:{...c,
  startMs:shift(c.startMs),endMs:shift(c.endMs),timestampMs:shift(c.startMs),manualTiming:true,needsReview:true,
  ...(c.words?{words:c.words.map(w=>({...w,startMs:shift(w.startMs),endMs:shift(w.endMs)}))}:{})});
 if(validate({...project.timeline,captions:rows},getDuration()).size){say('偏移會產生時間異常。請先檢查起訖。',true);return;}
 if(confirm('套用批次偏移 '+delta+' ms？')){player.clearLoop();mutate(()=>{project.timeline.captions=rows;});}
};
function pointerTime(e){
 const rect=canvas.getBoundingClientRect(), [start,end]=drag?.span??span;
 return Math.round(start+Math.max(0,Math.min(1,(e.clientX-rect.left)/rect.width))*(end-start));
}
canvas.onpointerdown=e=>{
 const t=pointerTime(e),cue=active(), tolerance=(span[1]-span[0])*16/canvas.clientWidth;
 const key=['startMs','endMs'].sort((a,b)=>Math.abs(t-(cue?.[a]??Infinity))-Math.abs(t-(cue?.[b]??Infinity)))
   .find(k=>Number.isFinite(cue?.[k])&&Math.abs(cue[k]-t)<tolerance);
 canvas.setPointerCapture(e.pointerId);
 drag={key,value:t,span:[...span]};if(!key)player.seek(t);
};
canvas.onpointermove=e=>{
 if(!drag)return;
 const next=pointerTime(e);drag.value=next;if(drag.key)paint();else player.seek(next);
};
canvas.onpointerup=()=>{if(drag?.key)patch({[drag.key]:drag.value,needsReview:true});drag=null;paint();};
canvas.onpointercancel=()=>{drag=null;paint();};
$('tap').onclick=()=>{$('tap-view').showModal();render();};
$('tap-close').onclick=()=>$('tap-view').close();
$('quick').onchange=e=>{$('tap-end').disabled=e.target.checked;};
$('tap-start').onclick=()=>capture('startMs','tap');$('tap-end').onclick=()=>capture('endMs','tap');
$('tap-replay').onclick=()=>{const cue=active();if(!cue)return;player.seek(Math.max(0,(cue.startMs??audioTime()??0)-500));if(!player.playing)player.toggle();};
$('tap-skip').onclick=()=>{player.clearLoop();select(project.selected+1);};
let materialBusy=false;
$('materials').onclick=()=>{$('material-status').textContent='';$('material-view').showModal();};
$('material-close').onclick=()=>{if(!materialBusy)$('material-view').close();};
$('material-view').oncancel=e=>{if(materialBusy)e.preventDefault();};
for(const role of ['vocal','background','cover'])$('material-'+role).onchange=async e=>{
 const file=e.target.files[0];e.target.value='';
 if(!file||!project||materialBusy)return;
 const limits={vocal:64,background:256,cover:2}, filters={vocal:/\.(wav|mp3)$/i,background:/\.mp4$/i,cover:/\.(png|jpe?g|webp)$/i};
 const status=$('material-status');
 if(!file.size||file.size>limits[role]*1024**2||!filters[role].test(file.name)){
  status.textContent='檔案格式或大小不符（上限 '+limits[role]+' MB）。';return;
 }
 const owner=project, generation=crypto.randomUUID(), position=audioTime()??project.position;
 let committed=false;
 materialBusy=true;
 for(const input of $('material-view').querySelectorAll('input,button'))input.disabled=true;
 try{
  status.textContent='正在驗證素材…';
  const types={mp3:'audio/mpeg',wav:'audio/wav',mp4:'video/mp4',png:'image/png',jpg:'image/jpeg',jpeg:'image/jpeg',webp:'image/webp'};
  const source=file.slice(0,file.size,types[file.name.split('.').at(-1).toLowerCase()]);
  const blobs={};let alignment;
  if(role==='vocal'){
   const mix=await asset(owner,'mix',media.legacy);
   if(!mix)throw Error('請先修復完整歌曲素材，才能檢查純人聲的時間基準。');
   alignment=await verifiedVocal(source,mix);
   blobs.vocal=alignment.vocal;blobs.vocalOriginal=source;
  }else{await checkVisual(source,role);blobs[role]=source;}
  const usage=await estimate(),total=Object.values(blobs).reduce((sum,b)=>sum+b.size,0);
  if(usage?.quota&&Number.isFinite(usage.usage)&&total>usage.quota-usage.usage)
   throw Error('裝置空間不足，未變更素材。');
  await transact('imports','readwrite',tx=>tx.objectStore('imports').add(Date.now(),generation));
  status.textContent='正在儲存素材…';
  const updates={};
  for(const [key,blob] of Object.entries(blobs)){
   const info=await readAsset(blob,(bytes,i)=>transact('assetParts','readwrite',tx=>
    tx.objectStore('assetParts').add(bytes,[generation,key,i])));
   updates[key]={...info,generation};
  }
  await transact(['projects','assetParts','imports'],'readwrite',tx=>{
   const records=tx.objectStore('projects'), r=records.get(owner.id);
   r.onsuccess=()=>{
    const current=r.result;
    if(!current){tx.abort();return;}
    const overrides={...current.overrides,...updates};
    records.put({...current,overrides});
    for(const key of Object.keys(updates)){
     const old=current.overrides?.[key]?.generation;
     if(old&&!Object.values(overrides).some(x=>x.generation===old))eraseGeneration(tx,old);
    }
    tx.objectStore('imports').delete(generation);
   };
  });
  committed=true;
  owner.overrides={...owner.overrides,...updates};
  if(role==='background'){
   media.background=await asset(owner,'background');loadPreview();
  }else if(role==='vocal'){
   media.vocal=updates.vocal;$('track-label').hidden=false;
   if(owner.track==='vocal')await loadTrack('vocal',position,true);
  }
  status.textContent=alignment?'純人聲已更新。比對 '+alignment.fits+' 段，時間偏差 '+alignment.offset+' ms，已對齊歌曲時間。':'素材已更新，歌詞及樣式已保留。';
 }catch(error){
  if(!committed)await transact(['assetParts','imports'],'readwrite',tx=>{
   eraseGeneration(tx,generation);tx.objectStore('imports').delete(generation);
  }).catch(()=>{});
  status.textContent=committed?'素材已儲存。請重新開啟此專案。':error.name==='QuotaExceededError'?'裝置空間不足，未變更素材。':error.message;
 }finally{
  materialBusy=false;
  for(const input of $('material-view').querySelectorAll('input,button'))input.disabled=false;
 }
};
$('export').onclick=()=>{
 const {projectId,baseVersion,baseDigest,audioHash,variant}=project.manifest;
 const mobileExchange={schema:'lumixx-mobile-result',version:1,clock,projectId,baseVersion,baseDigest,audioHash,variant};
 const blob=new Blob([JSON.stringify({...project.timeline,mobileExchange},null,2)+'\n'],{type:'application/json'});
 const url=URL.createObjectURL(blob),link=document.createElement('a');
 link.href=url;link.download=project.manifest.title+' - Mobile.json';document.body.append(link);link.click();link.remove();setTimeout(()=>URL.revokeObjectURL(url),30000);
};
if('serviceWorker'in navigator){
 navigator.serviceWorker.register('./sw.js').then(()=>navigator.serviceWorker.ready).then(()=>{
   $('offline').textContent='離線快取已就緒';
 }).catch(()=>$('offline').textContent='離線快取失敗');
}else $('offline').textContent='此瀏覽器無法建立離線快取';
transact(['imports','assetParts'],'readwrite',tx=>{
 const cursor=tx.objectStore('imports').openCursor(), cutoff=Date.now()-86400000;
 cursor.onsuccess=()=>{
  const item=cursor.result;if(!item)return;
  if(item.value<cutoff){eraseGeneration(tx,item.key);item.delete();}
  item.continue();
 };
}).catch(()=>{}).then(library).catch(e=>say('本機資料庫無法開啟。'+e.message,true));
