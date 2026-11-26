export const frameForMs=(ms,fps)=>Math.floor(ms*fps/1000+1e-9);
export function cueSchedule(lyrics,fps,fadeSeconds,durationInFrames){
 const gaps=[...(lyrics.instrumentals??[]),...(lyrics.sections??[]).filter(s=>s.instrumental)];
 const snap=ms=>Math.ceil(ms*fps/1000);
 const captions=lyrics.captions.filter(c=>c.display&&Number.isFinite(c.startMs)&&c.endMs>c.startMs&&
   (c.manualTiming||!gaps.some(g=>c.startMs<g.endMs&&c.endMs>g.startMs))).sort((a,b)=>a.startMs-b.startMs);
 return captions.map((cue,index)=>{
   const start=snap(cue.startMs),end=snap(cue.endMs),next=snap(captions[index+1]?.startMs??Infinity);
   const silence=Math.min(Infinity,...gaps.filter(g=>g.startMs>=cue.endMs).map(g=>snap(g.startMs)));
   const tail=Math.max(0,Math.min(Math.round(fadeSeconds*fps),next-end,silence-end,durationInFrames-end));
   return {cue,start,end,tail};
 }).filter(c=>c.end>c.start);
}
export function lyricOpacity(frame,sungFrames,tailFrames,fadeSeconds,fps){
 const fade=Math.max(1,Math.min(Math.round(fadeSeconds*fps),Math.floor(sungFrames/2)));
 return Math.min(1,frame/fade,tailFrames?Math.max(0,(sungFrames+tailFrames-frame)/tailFrames):1);
}
export const lyricLayout={display:'-webkit-box',WebkitBoxOrient:'vertical',WebkitLineClamp:2,
 overflow:'hidden',textWrap:'pretty',whiteSpace:'pre-line'};
