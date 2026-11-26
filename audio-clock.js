export const mediaTimeMs=audio=>audio.currentTime*1000;
export const seekSeconds=(audio,ms)=>Math.max(0,Math.min(ms/1000,audio.duration));
export function transport(audio,onChange,onError){
  let intent=false,pending=false,loading=false,revision=0,timer,loop=null,restore=null;
  const ready=()=>!loading&&!pending&&!audio.seeking&&audio.readyState>=1;
  function resume(){
    if(!ready()||!intent||!audio.paused)return;
    const owner=revision;
    audio.play().catch(e=>{if(owner===revision&&e.name!=='AbortError'){intent=false;onError(e);onChange();}});
  }
  function arm(){
    clearTimeout(timer);
    if(!loop||!ready()||!intent||audio.paused)return;
    const left=loop.endMs-mediaTimeMs(audio);
    if(left<=0){seek(loop.startMs,true);return;}
    timer=setTimeout(arm,Math.max(1,left/audio.playbackRate));
  }
  function seek(ms,withinLoop=false){
    if(!Number.isFinite(ms)||audio.readyState<1||loading)return;
    const target=seekSeconds(audio,ms);
    if(!withinLoop&&loop&&(ms<loop.startMs||ms>=loop.endMs))loop=null;
    if(!pending&&!audio.seeking&&Math.abs(target-audio.currentTime)<1e-6){onChange();resume();arm();return;}
    revision++;clearTimeout(timer);audio.pause();pending=true;audio.currentTime=target;
    if(!audio.seeking){pending=false;onChange();resume();arm();}
  }
  audio.addEventListener('loadedmetadata',()=>{
    loading=false;
    const target=restore;restore=null;
    if(target!==null)seek(target,true);
    else{onChange();resume();}
  });
  audio.addEventListener('seeked',()=>{if(!audio.seeking){pending=false;onChange();resume();arm();}});
  audio.addEventListener('playing',()=>{onChange();arm();});
  audio.addEventListener('pause',onChange);
  audio.addEventListener('timeupdate',onChange);
  audio.addEventListener('ratechange',arm);
  audio.addEventListener('ended',()=>{if(loop&&intent)seek(loop.startMs,true);else{intent=false;onChange();}});
  audio.addEventListener('error',()=>{loading=pending=intent=false;clearTimeout(timer);onError(Error('音訊無法播放。'));onChange();});
  return {
    get ready(){return ready();},get playing(){return intent;},get looping(){return Boolean(loop);},
    get position(){return ready()?mediaTimeMs(audio):null;},
    load(url,{position=0,rate=1,keep=false}={}){
      revision++;loading=true;pending=false;restore=position;clearTimeout(timer);audio.pause();
      if(!keep){intent=false;loop=null;}
      audio.defaultPlaybackRate=rate;audio.playbackRate=rate;audio.src=url;audio.load();onChange();
    },
    seek,
    toggle(){
      if(intent){intent=false;revision++;clearTimeout(timer);audio.pause();onChange();}
      else{intent=true;if(loop&&(mediaTimeMs(audio)<loop.startMs||mediaTimeMs(audio)>=loop.endMs))seek(loop.startMs,true);else resume();onChange();}
    },
    stop(){intent=false;revision++;loop=null;clearTimeout(timer);audio.pause();onChange();},
    rate(rate){audio.defaultPlaybackRate=rate;audio.playbackRate=rate;arm();},
    repeat(cue){if(loop){loop=null;clearTimeout(timer);}else if(Number.isFinite(cue?.startMs)&&cue.endMs>cue.startMs){
      loop={startMs:cue.startMs,endMs:cue.endMs};intent=true;seek(loop.startMs,true);}
      onChange();
    },
    clearLoop(){loop=null;clearTimeout(timer);}
  };
}
