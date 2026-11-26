const allowed=/^(manifest\.json|timeline\.json|background\.mp4|lyrics\.txt|original\.(?:mp3|wav)|mix\.wav|vocal\.wav|vocal-original\.(?:mp3|wav)|cover\.(?:png|jpe?g|webp))$/;
export async function unpack(file){
 if(file.size>512*1024**2||file.size<22)throw Error('ZIP 大小超出支援範圍。');
 const tail=new DataView(await file.slice(Math.max(0,file.size-65557)).arrayBuffer());
 let pos=tail.byteLength-22;
 while(pos>=0&&(tail.getUint32(pos,true)!==0x06054b50||pos+22+tail.getUint16(pos+20,true)!==tail.byteLength))pos--;
 if(pos<0||tail.getUint16(pos+4,true)||tail.getUint16(pos+6,true))throw Error('ZIP 目錄無效。');
 const count=tail.getUint16(pos+10,true), offset=tail.getUint32(pos+16,true), size=tail.getUint32(pos+12,true);
 if(count>32||offset+size>file.size||size>65536)throw Error('ZIP 目錄超出支援範圍。');
 const dir=new DataView(await file.slice(offset,offset+size).arrayBuffer()), result={}, decoder=new TextDecoder();
 let at=0;
 for(let i=0;i<count;i++){
  if(at+46>size||dir.getUint32(at,true)!==0x02014b50)throw Error('ZIP 項目無效。');
  const n=dir.getUint16(at+28,true),extra=dir.getUint16(at+30,true),comment=dir.getUint16(at+32,true);
  if(at+46+n+extra+comment>size)throw Error('ZIP 檔名無效。');
  const name=decoder.decode(new Uint8Array(dir.buffer,at+46,n));
  const flags=dir.getUint16(at+8,true), method=dir.getUint16(at+10,true);
  const length=dir.getUint32(at+24,true), block=dir.getUint32(at+42,true);
  if(!allowed.test(name)||Object.hasOwn(result,name)||(flags&1)||method!==0||length!==dir.getUint32(at+20,true)||block+30>offset)
   throw Error('請使用桌面版直接匯出的行動編輯包。');
  const head=new DataView(await file.slice(block,block+30).arrayBuffer());
  if(head.getUint32(0,true)!==0x04034b50)throw Error('ZIP 檔案頭無效。');
  const start=block+30+head.getUint16(26,true)+head.getUint16(28,true);
  if(start+length>offset)throw Error('ZIP 檔案超出範圍。');
  const type=name.endsWith('.mp4')?'video/mp4':name.endsWith('.wav')?'audio/wav':name.endsWith('.mp3')?'audio/mpeg':name.startsWith('cover.')?'image/'+(name.endsWith('.jpg')?'jpeg':name.split('.').at(-1)):'application/octet-stream';
  result[name]=file.slice(start,start+length,type);at+=46+n+extra+comment;
 }
 return result;
}
