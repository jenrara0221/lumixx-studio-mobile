const chunkSize=2*1024*1024;
const K=Uint32Array.from([0x428a2f98,0x71374491,0xb5c0fbcf,0xe9b5dba5,0x3956c25b,0x59f111f1,0x923f82a4,0xab1c5ed5,0xd807aa98,0x12835b01,0x243185be,0x550c7dc3,0x72be5d74,0x80deb1fe,0x9bdc06a7,0xc19bf174,0xe49b69c1,0xefbe4786,0x0fc19dc6,0x240ca1cc,0x2de92c6f,0x4a7484aa,0x5cb0a9dc,0x76f988da,0x983e5152,0xa831c66d,0xb00327c8,0xbf597fc7,0xc6e00bf3,0xd5a79147,0x06ca6351,0x14292967,0x27b70a85,0x2e1b2138,0x4d2c6dfc,0x53380d13,0x650a7354,0x766a0abb,0x81c2c92e,0x92722c85,0xa2bfe8a1,0xa81a664b,0xc24b8b70,0xc76c51a3,0xd192e819,0xd6990624,0xf40e3585,0x106aa070,0x19a4c116,0x1e376c08,0x2748774c,0x34b0bcb5,0x391c0cb3,0x4ed8aa4a,0x5b9cca4f,0x682e6ff3,0x748f82ee,0x78a5636f,0x84c87814,0x8cc70208,0x90befffa,0xa4506ceb,0xbef9a3f7,0xc67178f2]);
const rotate=(x,n)=>(x>>>n)|(x<<(32-n));
export async function readAsset(blob,onChunk=()=>{}){
 const state=Uint32Array.from([0x6a09e667,0xbb67ae85,0x3c6ef372,0xa54ff53a,0x510e527f,0x9b05688c,0x1f83d9ab,0x5be0cd19]);
 const w=new Uint32Array(64);
 function consume(view,limit){
  for(let at=0;at<limit;at+=64){
   for(let i=0;i<16;i++)w[i]=view.getUint32(at+i*4);
   for(let i=16;i<64;i++){
    const a=w[i-15],b=w[i-2];
    w[i]=(rotate(a,7)^rotate(a,18)^(a>>>3))+w[i-16]+(rotate(b,17)^rotate(b,19)^(b>>>10))+w[i-7];
   }
   let [a,b,c,d,e,f,g,h]=state;
   for(let i=0;i<64;i++){
    const t=(h+(rotate(e,6)^rotate(e,11)^rotate(e,25))+((e&f)^(~e&g))+K[i]+w[i])|0;
    const u=((rotate(a,2)^rotate(a,13)^rotate(a,22))+((a&b)^(a&c)^(b&c)))|0;
    h=g;g=f;f=e;e=(d+t)|0;d=c;c=b;b=a;a=(t+u)|0;
   }
   state[0]+=a;state[1]+=b;state[2]+=c;state[3]+=d;state[4]+=e;state[5]+=f;state[6]+=g;state[7]+=h;
  }
 }
 let parts=0, tail=new Uint8Array();
 for(let at=0;at<blob.size;at+=chunkSize){
  const bytes=await blob.slice(at,at+chunkSize).arrayBuffer();
  const limit=bytes.byteLength-bytes.byteLength%64;
  consume(new DataView(bytes),limit);
  if(limit<bytes.byteLength)tail=new Uint8Array(bytes.slice(limit));
  await onChunk(bytes,parts++);
 }
 const pad=new Uint8Array(tail.length<56?64:128);pad.set(tail);pad[tail.length]=128;
 const bits=blob.size*8, view=new DataView(pad.buffer);
 view.setUint32(pad.length-8,Math.floor(bits/2**32));view.setUint32(pad.length-4,bits>>>0);
 consume(view,pad.length);
 return {size:blob.size,type:blob.type,parts,hash:Array.from(state,w=>w.toString(16).padStart(8,'0')).join('')};
}
export async function pcmPeaks(blob,cancelled){
 let channels,bits,rate,format,offset,length,align;
 for(let pos=12;pos+8<=blob.size;){
  const v=new DataView(await blob.slice(pos,pos+8).arrayBuffer());
  const tag=String.fromCharCode(...new Uint8Array(v.buffer,0,4)),size=v.getUint32(4,true);
  if(pos+8+size>blob.size)throw Error('PCM truncated');
  if(tag==='fmt '){
   const fmt=new DataView(await blob.slice(pos+8,pos+8+Math.min(40,size)).arrayBuffer());
   format=fmt.getUint16(0,true);channels=fmt.getUint16(2,true);rate=fmt.getUint32(4,true);
   align=fmt.getUint16(12,true);bits=fmt.getUint16(14,true);
   if(format===65534)format=fmt.getUint16(24,true);
  }else if(tag==='data'){offset=pos+8;length=size;break;}
  pos+=8+size+(size%2);
 }
 if(!offset||!channels||!rate||!align||![16,24,32].includes(bits)||(format!==1&&!(format===3&&bits===32)))throw Error('PCM format');
 const step=Math.max(128,Math.ceil(length/align/36000));
 const count=Math.ceil(length/align/step), min=new Float32Array(count),max=new Float32Array(count);
 const block=Math.floor(chunkSize/align)*align;
 for(let at=0;at<length;at+=block){
  if(cancelled())return null;
  const view=new DataView(await blob.slice(offset+at,offset+Math.min(at+block,length)).arrayBuffer());
  for(let i=0;i+align<=view.byteLength;i+=align){
   const bin=Math.floor((at+i)/align/step);
   for(let ch=0;ch<channels;ch++){
    const j=i+ch*bits/8;
    const sample=format===3?view.getFloat32(j,true):bits===16?view.getInt16(j,true)/32768:
      bits===32?view.getInt32(j,true)/2147483648:
      ((view.getUint8(j)|(view.getUint8(j+1)<<8)|(view.getInt8(j+2)<<16))/8388608);
    min[bin]=Math.min(min[bin],sample);max[bin]=Math.max(max[bin],sample);
   }
  }
 }
 return {min,max,binMs:step*1000/rate};
}
