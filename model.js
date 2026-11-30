export function formatTime(ms) {
  if (!Number.isFinite(ms)) return '—';
  const n=Math.round(ms);
  return `${String(Math.floor(n/60000)).padStart(2,'0')}:${String(Math.floor(n/1000)%60).padStart(2,'0')}.${String(n%1000).padStart(3,'0')}`;
}
export function parseTime(value) {
  const s=value.trim();
  if(!s || s==='—') return null;
  if(/^\d+$/.test(s)) return Number(s);
  const m=/^(\d+):([0-5]\d)\.(\d{1,3})$/.exec(s);
  if (!m) throw Error('時間格式請用 分:秒.毫秒，或直接輸入整數毫秒。');
  return Number(m[1])*60000+Number(m[2])*1000+Number(m[3].padEnd(3,'0'));
}
export function normalize(value) {
  const doc=Array.isArray(value)?{captions:value}:value;
  if(!doc||!Array.isArray(doc.captions)||doc.captions.length>10000||
    !doc.captions.every(c=>typeof c?.text==='string'&&c.text.trim()))
    throw Error('JSON 必須包含 captions 陣列，且每句須有 text。');
  return {...doc,captions:doc.captions.map(c=>({...c,startMs:c.startMs??null,endMs:c.endMs??null,display:c.display??(c.startMs!=null&&c.endMs!=null)}))};
}
export function validate(doc,duration) {
  const byRow=new Map();
  const add=(i,msg)=>byRow.set(i,[...(byRow.get(i)??[]),msg]);
  const timed=[];
  doc.captions.forEach((c,i)=>{
    const {startMs:s,endMs:e}=c;
    if(s===null&&e===null) {if(c.display) add(i,'啟用的歌詞需要起訖時間');return;}
    if(s===null||e===null){add(i,'缺少開始或結束時間');return;}
    if(!Number.isSafeInteger(s)||!Number.isSafeInteger(e)||s<0||e<0){add(i,'時間須為非負整數毫秒');return;}
    if(e<=s){add(i,'結束時間須晚於開始時間');return;}
    if(Number.isFinite(duration)&&e>duration+1) add(i,'超出音訊長度');
    if(c.display) timed.push({i,s,e});
  });
  timed.sort((a,b)=>a.s-b.s);
  let previous;
  for(const cue of timed) {
    if(previous&&cue.s<previous.e) {
      add(cue.i,`與第 ${previous.i+1} 句重疊`);
      add(previous.i,`與第 ${cue.i+1} 句重疊`);
    }
    if(!previous||cue.e>previous.e) previous=cue;
  }
  const gaps=instrumentals(doc);
  for(const {i,s,e} of timed) {
    if(!doc.captions[i].manualTiming && gaps.some(g=>s<g.endMs&&e>g.startMs)) add(i,'與純音樂區間重疊');
  }
  return byRow;
}
function instrumentals(doc) {
  return [...(Array.isArray(doc.instrumentals)?doc.instrumentals:[]),
    ...(Array.isArray(doc.sections)?doc.sections.filter(s=>s?.instrumental):[])].filter(Boolean);
}
export function previewSchedule(doc) {
  const snap=ms=>Math.ceil(ms*30/1000);
  const gaps=instrumentals(doc);
  const cues=doc.captions.filter(c=>c.display&&Number.isFinite(c.startMs)&&c.endMs>c.startMs&&
    (c.manualTiming||!gaps.some(g=>c.startMs<g.endMs&&c.endMs>g.startMs))).sort((a,b)=>a.startMs-b.startMs);
  return cues.map((c,i)=>{
    const start=snap(c.startMs),end=snap(c.endMs);
    const next=snap(cues[i+1]?.startMs??Infinity);
    const silent=Math.min(Infinity,...gaps.filter(g=>g.startMs>=c.endMs).map(g=>snap(g.startMs)));
    const tail=Math.max(0,Math.min(6,next-end,silent-end));
    return {text:c.text,startMs:c.startMs,endMs:c.endMs,start,end,tail,fade:Math.max(1,Math.min(6,Math.floor((end-start)/2)))};
  });
}

export function cueList(captions, chronological){
  const rows=captions.map((cue,index)=>({cue,index,timed:Number.isFinite(cue.startMs)&&cue.endMs>cue.startMs}));
  return chronological?rows.sort((a,b)=>Number(b.timed)-Number(a.timed)||
    (a.timed?a.cue.startMs-b.cue.startMs:0)||a.index-b.index):rows;
}

// Follow playback within the list without moving keyboard focus or changing the edited cue.
export function followCue(root,index,playing){
  const next=index==null?null:root.querySelector('[data-cue-index="'+index+'"]');
  const previous=root.querySelector('[data-playing]');
  if(previous===next)return;
  previous?.removeAttribute('data-playing');
  if(!next)return;
  next.setAttribute('data-playing','');
  if(playing){
    const pane=root.getBoundingClientRect(),row=next.getBoundingClientRect();
    if(row.top<pane.top)root.scrollTop+=row.top-pane.top;
    else if(row.bottom>pane.bottom)root.scrollTop+=row.bottom-pane.bottom;
  }
}

