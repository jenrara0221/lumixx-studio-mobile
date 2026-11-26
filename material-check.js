const rate=1000, outputRate=24000, margin=600, windowSize=1500;
async function wavReader(blob){
 let fmt,start,size;
 for(let i=12;i+8<=blob.size;){
  const h=new DataView(await blob.slice(i,i+8).arrayBuffer());
  const n=h.getUint32(4,true), id=h.getUint32(0);
  if(i+8+n>blob.size)throw Error('完整歌曲的 PCM 資料不完整。');
  if(id===0x666d7420)fmt=new DataView(await blob.slice(i+8,i+8+Math.min(n,40)).arrayBuffer());
  if(id===0x64617461){start=i+8;size=n;break;}
  i+=8+n+(n%2);
 }
 if(!fmt||!start)throw Error('找不到完整歌曲的 PCM 資料。');
 const kind=fmt.getUint16(0,true),format=kind===65534?fmt.getUint16(24,true):kind;
 const hz=fmt.getUint32(4,true), stride=fmt.getUint16(12,true), bits=fmt.getUint16(14,true), ch=fmt.getUint16(2,true);
 if(!hz||!stride||!ch||![16,24,32].includes(bits)||!(format===1||format===3&&bits===32))throw Error('完整歌曲不是支援的 PCM 格式。');
 return {ms:size/stride/hz*1000,async segment(ms,len){
  const first=Math.floor(ms*hz/rate),last=Math.floor((ms+len)*hz/rate);
  const data=new DataView(await blob.slice(start+first*stride,start+last*stride).arrayBuffer());
  const out=new Float32Array(len);
  for(let i=0;i<len;i++){
   const a=Math.floor((ms+i)*hz/rate)-first,b=Math.floor((ms+i+1)*hz/rate)-first;
   let sum=0;
   for(let j=a;j<b;j++)for(let c=0;c<ch;c++){
    const k=j*stride+c*bits/8;
    sum+=format===3?data.getFloat32(k,true):bits===16?data.getInt16(k,true)/32768:bits===32?data.getInt32(k,true)/2147483648:
     (data.getUint8(k)|(data.getUint8(k+1)<<8)|(data.getInt8(k+2)<<16))/8388608;
   }
   out[i]=sum/((b-a)*ch);
  }
  return out;
 }};
}
function match(ref,stem){
 let best=-1,offset=0,xx=0;
 for(const x of stem)xx+=x*x;
 for(let j=0;j<=margin*2;j++){
  let xy=0,yy=0;
  for(let i=0;i<stem.length;i++){const y=ref[j+i];xy+=stem[i]*y;yy+=y*y;}
  const r=xy/Math.sqrt(xx*yy);
  if(r>best){best=r;offset=j-margin;}
 }
 return {offset,score:best};
}
export async function verifiedVocal(file,mix){
 const reader=await wavReader(mix);
 const Context=window.AudioContext||window.webkitAudioContext;
 const decoder=new Context({sampleRate:outputRate});
 let decoded;
 try{decoded=await decoder.decodeAudioData(await file.arrayBuffer());}finally{await decoder.close().catch(()=>{});}
 if(Math.abs(decoded.duration*1000-reader.ms)>1000||decoded.duration<7)
  throw Error('純人聲與完整歌曲的解碼長度差超過 1 秒，或音訊過短。');
 const hz=decoded.sampleRate,channels=Array.from({length:decoded.numberOfChannels},(_,i)=>decoded.getChannelData(i));
 function value(i){let sum=0;for(const ch of channels)sum+=ch[i]??0;return sum/channels.length;}
 function segment(ms){
  const y=new Float32Array(windowSize);
  for(let i=0;i<y.length;i++){
   const a=Math.floor((ms+i)*hz/rate),b=Math.floor((ms+i+1)*hz/rate);
   let sum=0;for(let j=a;j<b;j++)sum+=value(j);y[i]=sum/(b-a);
  }
  return y;
 }
 const fits=[];
 for(const part of [.12,.28,.44,.60,.76,.90]){
  let pick=null;
  for(let delta=-1500;delta<=1500;delta+=500){
   const ms=Math.round(reader.ms*part+delta);
   if(ms<margin||ms+windowSize+margin>=Math.min(reader.ms,decoded.duration*1000))continue;
   const y=segment(ms);let energy=0;for(const v of y)energy+=v*v;
   if(!pick||energy>pick.energy)pick={ms,y,energy};
  }
  if(pick?.energy>.001){const fit=match(await reader.segment(pick.ms-margin,windowSize+2*margin),pick.y);if(fit.score>=.30)fits.push(fit.offset);}
 }
 fits.sort((a,b)=>a-b);const offset=fits[Math.floor(fits.length/2)];
 if(fits.length<3||fits.at(-1)-fits[0]>3||Math.abs(offset)>=margin)
  throw Error('無法確認人聲與歌曲的共同時間軸。請使用未裁切的 Suno 音軌，或使用桌面版驗證後的 ZIP。');
 const count=Math.round(reader.ms*hz/1000), delay=Math.round(offset*hz/1000);
 const h=new DataView(new ArrayBuffer(44));
 for(const [i,x] of [[0,0x52494646],[8,0x57415645],[12,0x666d7420],[36,0x64617461]])h.setUint32(i,x);
 for(const [i,x] of [[4,36+count*2],[16,16],[24,hz],[28,hz*2],[40,count*2]])h.setUint32(i,x,true);
 for(const [i,x] of [[20,1],[22,1],[32,2],[34,16]])h.setUint16(i,x,true);
 const parts=[h.buffer];
 for(let at=0;at<count;at+=262144){
  const data=new DataView(new ArrayBuffer(Math.min(count-at,262144)*2));
  for(let j=0;j<data.byteLength/2;j++)data.setInt16(j*2,Math.round(Math.max(-1,Math.min(1,value(at+j-delay)))*32767),true);
  parts.push(data.buffer);
 }
 return {vocal:new Blob(parts,{type:'audio/wav'}),offset,fits:fits.length};
}
export async function checkVisual(blob,role){
 const el=document.createElement(role==='background'?'video':'img'),url=URL.createObjectURL(blob);
 try{
  if(role==='background'){el.preload='metadata';el.muted=true;}
  await new Promise((resolve,reject)=>{
   const t=setTimeout(()=>reject(Error('無法讀取素材。')),10000);
   const done=(error)=>{clearTimeout(t);error?reject(error):resolve();};
   el[role==='background'?'onloadedmetadata':'onload']=()=>done();
   el.onerror=()=>done(Error('裝置無法解碼此檔案。'));el.src=url;
  });
  if(role==='background'){
   if(!el.videoWidth||!Number.isFinite(el.duration)||el.duration<=0)throw Error('影片缺少有效時長或畫面。');
   return el.duration;
  }
 }finally{el.removeAttribute('src');if(role==='background')el.load();URL.revokeObjectURL(url);}
}
