/*
 * Depth Studio Web — shared MP4 export (both modes).
 *
 * Mediabunny (WebCodecs) decodes the source, every frame is composed as "source frame (centre
 * crop to the chosen shape) + the HUD of that frame's time" (job.draw), encoded as H.264/HEVC at
 * the source's quality (pixel count of the source, at most 4K UHD), written to OPFS in chunks and
 * validated (container boxes, video track, size, audio) before the download link appears.
 * The output is always a new file: 原始檔名_DepthStudio.mp4, _02, _03… (app ExportNaming).
 */
'use strict';
let exportBusy=false;
/** 1.8.2 取消輸出: set while an export runs. */
let cancelActiveExport=null;
class ExportCancelled extends Error{constructor(){super('已取消輸出，沒有產生影片。可以重新輸出。');this.name='ExportCancelled';}}
const MEDIABUNNY_URL='https://cdn.jsdelivr.net/npm/mediabunny@1.65.2/+esm';
let mediabunnyModulePromise=null,activeExportUrl=null,lastExportFilename='DepthStudio_Export.mp4';
async function retireLegacyDownloadWorker(){
  if(!('serviceWorker' in navigator)||typeof navigator.serviceWorker.getRegistrations!=='function')return;
  try{
    const legacyScriptUrl=new URL('sw.js',new URL('./',window.location.href)).href;
    const registrations=await navigator.serviceWorker.getRegistrations();
    const legacyRegistrations=registrations.filter(registration=>
      [registration.active,registration.waiting,registration.installing]
        .some(worker=>worker&&worker.scriptURL===legacyScriptUrl)
    );
    await Promise.all(legacyRegistrations.map(registration=>registration.unregister()));
  }catch(error){
    console.warn('Depth Studio legacy download worker cleanup skipped:',error);
  }
}
async function loadMediabunny(){
  if(!mediabunnyModulePromise){
    mediabunnyModulePromise=import(MEDIABUNNY_URL).catch(error=>{mediabunnyModulePromise=null;throw new Error('無法載入影片處理模組。請確認網路連線後再試。'+(error?.message||String(error)));});
  }
  return mediabunnyModulePromise;
}
async function inspectVideoPackets(track){
  // Aggregate packet statistics only. Do not retain an array for every frame;
  // long 4K/60fps clips can contain hundreds of thousands of packets.
  const stats=await track.computePacketStats();
  const count=Number(stats.packetCount)||0;
  const fps=Number(stats.averagePacketRate)||0;
  const bitrate=Number(stats.averageBitrate)||0;
  return {count,fps,bitrate};
}

async function validateMp4Container(file){
  if(!(file instanceof Blob)||file.size<1024)throw new Error('MP4 檔案大小不足。');
  let offset=0,boxCount=0,ftypIndex=-1,moovIndex=-1,mdatIndex=-1;
  while(offset<file.size){
    if(++boxCount>10000)throw new Error('MP4 容器包含過多區塊，已停止檢查。');
    const remaining=file.size-offset;
    if(remaining<8)throw new Error('MP4 結尾資料不完整，缺少區塊標頭。');
    const headerBytes=new Uint8Array(await file.slice(offset,offset+Math.min(16,remaining)).arrayBuffer());
    if(headerBytes.length<8)throw new Error('無法讀取 MP4 區塊標頭。');
    const view=new DataView(headerBytes.buffer,headerBytes.byteOffset,headerBytes.byteLength);
    const size32=view.getUint32(0,false);
    const type=String.fromCharCode(headerBytes[4],headerBytes[5],headerBytes[6],headerBytes[7]);
    let boxSize=size32,headerSize=8;
    if(size32===1){
      if(headerBytes.length<16)throw new Error('MP4 64 位元區塊標頭不完整。');
      const wideSize=(BigInt(view.getUint32(8,false))<<32n)|BigInt(view.getUint32(12,false));
      if(wideSize>BigInt(Number.MAX_SAFE_INTEGER))throw new Error('MP4 區塊大小超出安全範圍。');
      boxSize=Number(wideSize);headerSize=16;
    }else if(size32===0){
      boxSize=remaining;
    }
    if(!Number.isSafeInteger(boxSize)||boxSize<headerSize)throw new Error(`MP4 ${type} 區塊大小無效。`);
    if(boxSize>remaining)throw new Error(`MP4 ${type} 區塊超出檔案結尾，檔案可能未完整寫入。`);
    if(boxCount===1&&type!=='ftyp')throw new Error('MP4 第一個區塊不是 ftyp，檔案格式不正確。');
    if(type==='ftyp')ftypIndex=boxCount-1;
    if(type==='moov')moovIndex=boxCount-1;
    if(type==='mdat'){
      if(boxSize<=headerSize)throw new Error('MP4 媒體資料區塊 mdat 是空的。');
      mdatIndex=boxCount-1;
    }
    offset+=boxSize;
  }
  if(offset!==file.size)throw new Error('MP4 區塊長度與實際檔案大小不一致。');
  if(ftypIndex!==0)throw new Error('MP4 缺少開頭 ftyp 區塊。');
  if(moovIndex<0)throw new Error('MP4 缺少 moov 影片索引中繼資料。');
  if(mdatIndex<0)throw new Error('MP4 缺少 mdat 媒體資料。');
  // V8.18 keeps fastStart:false, so moov may correctly appear after mdat.
  // Do not reject this valid layout: iOS should receive the entire completed file.
  return {boxCount,size:file.size,moovAfterMdat:moovIndex>mdatIndex};
}

async function verifyMp4Blob(MB,file,sourceStats,targetSize,sourceDuration,sourceHasAudio){
  const {Input,ALL_FORMATS,BlobSource}=MB;
  const verifyInput=new Input({formats:ALL_FORMATS,source:new BlobSource(file)});
  const outTrack=await verifyInput.getPrimaryVideoTrack();
  if(!outTrack)throw new Error('MP4 已建立，但無法讀取影片軌。');
  const actualW=await outTrack.getDisplayWidth(),actualH=await outTrack.getDisplayHeight();
  if(!(await outTrack.canDecode()))throw new Error('MP4 已建立，但瀏覽器無法辨識或解碼輸出影片編碼。');
  if(actualW!==targetSize.width||actualH!==targetSize.height){
    throw new Error(`輸出解析度不符：預期 ${targetSize.width}×${targetSize.height}，實際 ${actualW}×${actualH}。`);
  }
  const outRateSample=await outTrack.computePacketStats(Math.min(128,Math.max(1,sourceStats.count)));
  const packetCount=Number(outRateSample.packetCount)||0;
  if(packetCount<=0)throw new Error('MP4 影片軌存在，但讀不到有效影格封包。');
  const outAudio=await verifyInput.getPrimaryAudioTrack();
  if(sourceHasAudio&&!outAudio)throw new Error('來源影片含有音訊，但輸出 MP4 沒有可讀取的音訊軌。');
  const outDuration=typeof outTrack.getDurationFromMetadata==='function'
    ? await outTrack.getDurationFromMetadata().catch(()=>null)
    : null;
  const warnings=[];
  if(outDuration!==null&&Number.isFinite(outDuration)&&Math.abs(outDuration-sourceDuration)>Math.max(.15,2/Math.max(1,sourceStats.fps))){
    warnings.push(`片長中繼資料與來源不同（來源 ${sourceDuration.toFixed(2)} 秒、輸出 ${outDuration.toFixed(2)} 秒）`);
  }
  const sampledFps=Number(outRateSample.averagePacketRate)||0;
  if(sampledFps&&Math.abs(sampledFps-sourceStats.fps)/Math.max(.001,sourceStats.fps)>.03&&!(sourceStats.fps>60.5)){
    warnings.push(`輸出抽樣 FPS 約 ${sampledFps.toFixed(2)}，來源平均 ${sourceStats.fps.toFixed(2)}`);
  }
  return {actualW,actualH,outDuration,sampledFps,outAudio,warnings,packetCount};
}

async function attachExportDownload(file,fileName,ui){
  if(!(file instanceof Blob)||file.size<1024)throw new Error('輸出影片資料為空或不完整，無法建立下載檔。');
  if(activeExportUrl){URL.revokeObjectURL(activeExportUrl);activeExportUrl=null;}
  lastExportFilename=fileName||file.name||'DepthStudio_DepthStudio.mp4';
  const link=ui.download;
  link.removeAttribute('href');
  link.removeAttribute('aria-disabled');
  link.removeAttribute('download');
  // Direct download of the completed File/Blob (including an OPFS-backed File) as a new file.
  activeExportUrl=URL.createObjectURL(file);
  link.href=activeExportUrl;
  link.download=lastExportFilename;
  link.style.display='inline-flex';
  link.style.visibility='visible';
  link.style.opacity='1';
  link.textContent=`下載輸出影片（${lastExportFilename}・${(file.size/1024/1024).toFixed(1)} MB）`;
  link.setAttribute('aria-label','下載已完成的 Depth Studio MP4 影片（另存新檔）');
  ui.status.textContent=`MP4 已建立並通過檢查：${lastExportFilename}。請按「下載輸出影片」另存新檔，原始影片不會被修改。`;
  return true;
}

async function makeOutputDestination(MB,fileName,estimatedMB){
  const {Output,Mp4OutputFormat,StreamTarget,BufferTarget}=MB;
  // iPhone Safari has no showSaveFilePicker. OPFS lets us write the MP4 to disk in chunks.
  if(navigator.storage&&typeof navigator.storage.getDirectory==='function'&&StreamTarget&&typeof WritableStream!=='undefined'){
    const estimate=await navigator.storage.estimate().catch(()=>null);
    const available=estimate&&Number.isFinite(estimate.quota)&&Number.isFinite(estimate.usage)
      ? Math.max(0,estimate.quota-estimate.usage)/1024/1024 : Infinity;
    const required=estimatedMB*1.25+64;
    if(available<required)throw new Error(`瀏覽器可用網站儲存空間約 ${available.toFixed(0)} MB，但這支影片預估需要約 ${required.toFixed(0)} MB。請先清出空間，或分段輸出。`);
    const root=await navigator.storage.getDirectory();
    const handle=await root.getFileHandle(fileName,{create:true});
    let fileWritable=null;
    try{
      fileWritable=await handle.createWritable({keepExistingData:false});
      let bytesWritten=0;
      const safeWritable=new WritableStream({
        async write(chunk){
          if(!chunk||!(chunk.data instanceof Uint8Array)||!Number.isFinite(chunk.position))throw new Error('MP4 串流區塊格式錯誤。');
          // WebKit has had a TypedArray view-offset bug in OPFS writes; use a fresh zero-offset copy.
          const safeData=new Uint8Array(chunk.data.byteLength);
          safeData.set(chunk.data);
          await fileWritable.write({type:'write',position:chunk.position,data:safeData});
          bytesWritten=Math.max(bytesWritten,chunk.position+safeData.byteLength);
        },
        async close(){await fileWritable.close();},
        async abort(reason){try{await fileWritable.abort(reason);}catch(_){}}
      });
      // fastStart:false places the regular MP4 moov box at the end and avoids an in-memory fast-start pass.
      const output=new Output({format:new Mp4OutputFormat({fastStart:false}),target:new StreamTarget(safeWritable,{chunked:true,chunkSize:8*1024*1024})});
      return {output,mode:'opfs',fileHandle:handle,getBytesWritten:()=>bytesWritten};
    }catch(error){
      try{if(fileWritable)await fileWritable.abort(error);}catch(_){}
      try{await handle.remove();}catch(_){}
      throw error;
    }
  }
  // Small-file fallback only. Avoid retaining hundreds of MB in a JavaScript buffer.
  if(estimatedMB>120)throw new Error('此瀏覽器沒有可用的私有檔案串流儲存功能，且預估影片超過 120 MB。為避免記憶體耗盡而拿不到成品，請改用支援 OPFS 的 Safari 版本或在電腦上輸出。');
  const output=new Output({format:new Mp4OutputFormat({fastStart:'in-memory'}),target:new BufferTarget()});
  return {output,mode:'memory',fileHandle:null};
}

/** Whether this browser can encode `codec` at the frame size and rate (WebCodecs, any level that fits). */
async function supportsFrameRate(codec,width,height,bitrate,fps){
  if(typeof VideoEncoder==='undefined'||typeof VideoEncoder.isConfigSupported!=='function')return true;
  const strings=codec==='hevc'?['hvc1.1.6.L156.B0','hvc1.1.6.L153.B0','hev1.1.6.L156.B0','hvc1.1.6.L183.B0']:['avc1.640034','avc1.640033','avc1.64003C','avc1.4d0034'];
  for(const c of strings){try{const r=await VideoEncoder.isConfigSupported({codec:c,width,height,bitrate,framerate:fps});if(r&&r.supported)return true;}catch(_){}}
  return false;
}
async function pickHardwareAcceleration(codec,width,height,bitrate){
  const codecStrings=codec==='hevc'?['hvc1.1.6.L153.B0','hev1.1.6.L153.B0']:['avc1.640033','avc1.4d0033'];
  if(typeof VideoEncoder==='undefined'||typeof VideoEncoder.isConfigSupported!=='function')return 'no-preference';
  for(const c of codecStrings){
    try{const r=await VideoEncoder.isConfigSupported({codec:c,width,height,bitrate,hardwareAcceleration:'prefer-hardware'});if(r&&r.supported)return 'prefer-hardware';}catch(_){}
  }
  return 'no-preference';
}
async function exportVideo(job){
  if(exportBusy)return;
  const ui=job.ui,sourceFile=job.sourceFile;
  if(!sourceFile){ui.status.textContent='請先匯入原始 MP4／MOV 影片。';return;}
  const jobError=job.validate?job.validate():null;
  if(jobError){ui.status.textContent=jobError;if(job.onError)job.onError(jobError);return;}
  exportBusy=true;ui.btn.disabled=true;ui.info.classList.remove('help');
  ui.progress.hidden=false;ui.progress.value=0;
  ui.download.style.display='none';ui.download.removeAttribute('href');ui.download.removeAttribute('download');
  if(activeExportUrl){URL.revokeObjectURL(activeExportUrl);activeExportUrl=null;}
  const startedAt=Date.now();let lastUiAt=0,lastProgress=0,currentPhase='正在準備輸出';
  let heartbeat=null,frameUiTimer=null,conversion=null,blob=null,destination=null,outputFileName='',outputVerified=false,mediaModule=null,verificationContext=null;
  const setProgress=(value,message,force=false)=>{
    const now=Date.now();
    const next=Math.max(lastProgress,Math.max(0,Math.min(99.5,Number(value)||0)));
    lastProgress=next;ui.progress.value=next;ui.elapsed.textContent=DSHud.progressLabel(next/100,startedAt,now);
    if(message&&(force||now-lastUiAt>=350)){ui.status.textContent=message;currentPhase=message;lastUiAt=now;}
  };
  let cancelRequested=false;
  const checkCancel=()=>{if(cancelRequested)throw new ExportCancelled();};
  const phase=(message,value)=>{checkCancel();setProgress(value,message,true);};
  cancelActiveExport=()=>{
    if(cancelRequested||outputVerified)return;
    cancelRequested=true;
    if(ui.cancel){ui.cancel.disabled=true;ui.cancel.textContent='正在停止輸出…';}
    if(conversion&&typeof conversion.cancel==='function')conversion.cancel().catch(()=>{});
  };
  if(ui.cancel){ui.cancel.hidden=false;ui.cancel.disabled=false;ui.cancel.textContent='取消輸出';ui.cancel.onclick=()=>cancelActiveExport&&cancelActiveExport();}
  ui.status.textContent='正在準備輸出…';
  heartbeat=setInterval(()=>{
    const elapsed=Math.floor((Date.now()-startedAt)/1000);
    ui.elapsed.textContent=DSHud.progressLabel(lastProgress/100,startedAt);
    if(Date.now()-lastUiAt>8000)ui.status.textContent=`${currentPhase}（已經過 ${elapsed} 秒；請保持瀏覽器在前景並避免鎖定螢幕。）`;
  },3000);
  try{
    phase('正在載入影片處理模組…',2);
    if(typeof VideoEncoder==='undefined'||typeof VideoDecoder==='undefined')throw new Error('此瀏覽器尚未提供完整 WebCodecs 編碼／解碼功能。');
    mediaModule=await loadMediabunny();
    const MB=mediaModule;
    const {Input,ALL_FORMATS,BlobSource,Conversion,Quality,canEncodeVideo}=MB;
    phase('正在分析原始影片…',3);
    const input=new Input({formats:ALL_FORMATS,source:new BlobSource(sourceFile)});
    const videoTrack=await input.getPrimaryVideoTrack();
    if(!videoTrack)throw new Error('找不到來源影片軌。');
    const audioTrack=await input.getPrimaryAudioTrack();
    if(!(await videoTrack.canDecode()))throw new Error('目前裝置無法解碼來源影片。');
    const sourceWidth=await videoTrack.getDisplayWidth(),sourceHeight=await videoTrack.getDisplayHeight();
    const srcStats=await inspectVideoPackets(videoTrack);
    const sourceDuration=await videoTrack.computeDuration();
    if(!sourceWidth||!sourceHeight||!srcStats.count||!Number.isFinite(sourceDuration)||sourceDuration<=0)throw new Error('無法讀取來源影片尺寸、影格率或時間長度。');
    // 版型與畫質：依選擇的版型裁切（置中、填滿），像素量等於來源（最高 4K UHD 的像素量）。
    const ratio=DSHud.aspectRatio(job.aspect,sourceWidth/sourceHeight);
    const targetSize=DSHud.ExportSizing.renderSize(ratio,sourceWidth,sourceHeight),outW=targetSize.width,outH=targetSize.height;
    const qualityLabel=DSHud.ExportSizing.qualityLabel(outW,outH);
    verificationContext={srcStats,targetSize,sourceDuration,sourceHasAudio:!!audioTrack};
    const sourceBitrate=Math.max(1,Math.round(srcStats.bitrate));
    const pixelsPerSecond=outW*outH*srcStats.fps;
    const targetBitrate=Math.ceil(Math.max(sourceBitrate*1.05,pixelsPerSecond*.10));
    const approxSizeMB=targetBitrate*sourceDuration/8/1e6;
    outputFileName=job.fileName||DSHud.ExportNaming.next(job.originalName||sourceFile.name);
    ui.info.textContent=`來源 ${sourceWidth} × ${sourceHeight}；輸出 ${outW} × ${outH}（${qualityLabel}，依來源畫質，${job.aspectTitle||'原始'} 版型置中裁切）；來源 ${srcStats.fps.toFixed(3)} FPS、${srcStats.count.toLocaleString()} 幀；預估檔案約 ${approxSizeMB.toFixed(0)} MB；輸出檔名 ${outputFileName}（另存新檔，原始影片不變）。`;
    phase('正在檢查編碼能力…',6);
    const quality=new Quality({bitrate:targetBitrate});let codec=null;
    // 影格率（App 1.6）：保留來源影格率（最高 120 FPS，4K 級最高 60 FPS）；超過 30 FPS 且超出 H.264 能力時優先 HEVC。
    const ratePlan=DSHud.ExportFrameRate.plan(srcStats.fps,outW,outH);
    let outFps=ratePlan.target,reduceReason=ratePlan.reason;
    const order=ratePlan.preferHEVC?['hevc','avc']:['avc','hevc'];
    const pickCodec=async(fps)=>{for(const candidate of order){try{if(await canEncodeVideo(candidate,{width:outW,height:outH,quality})&&await supportsFrameRate(candidate,outW,outH,targetBitrate,fps))return candidate;}catch(_){}}return null;};
    codec=await pickCodec(outFps);
    if(!codec){
      for(const lower of [60,50,30,25]){
        if(lower>=outFps-0.01)continue;
        codec=await pickCodec(lower);
        if(codec){reduceReason=`此瀏覽器無法以 ${DSHud.ExportFrameRate.label(outFps)} 編碼 ${outW} × ${outH}`;outFps=lower;break;}
      }
    }
    if(!codec)throw new Error(`此裝置無法以 H.264 或 HEVC 編碼 ${outW} × ${outH}。本次不會偷偷降低解析度。`);
    const reduced=outFps<ratePlan.source-0.01;
    if(reduced){
      // 降幀前一定先告知（App：無法支援時明確提示；網頁：輸出前確認）。
      const ok=job.confirmFrameRate?await job.confirmFrameRate(ratePlan.source,outFps,reduceReason):window.confirm(`影格率提醒\n\n來源影片為 ${DSHud.ExportFrameRate.label(ratePlan.source)}，但 ${reduceReason}。\n本次將以 ${DSHud.ExportFrameRate.label(outFps)} 輸出，要繼續嗎？`);
      if(!ok)throw new Error(`已取消輸出：來源 ${DSHud.ExportFrameRate.label(ratePlan.source)}，${reduceReason}。`);
    }
    ui.info.textContent+=` 輸出影格率 ${DSHud.ExportFrameRate.label(outFps)}${reduced?`（來源 ${DSHud.ExportFrameRate.label(ratePlan.source)}，已確認降幀）`:'（與來源相同）'}、${codec==='hevc'?'HEVC':'H.264'}。`;
    // 電腦上不一定有硬體編碼器（例如部分 Windows／Linux）。硬體不支援此尺寸時改用瀏覽器預設編碼器，避免輸出失敗。
    const hardwareAcceleration=await pickHardwareAcceleration(codec,outW,outH,targetBitrate);

    phase('正在準備直接寫入檔案…',8);
    destination=await makeOutputDestination(MB,outputFileName,approxSizeMB);
    ui.info.textContent+=destination.mode==='opfs'?' 輸出將分塊寫入瀏覽器的網站私有儲存空間，不會把所有影片區塊堆在記憶體。':destination.mode==='direct-file'?' 輸出將直接寫入你選擇的檔案位置。':' 此瀏覽器不支援檔案串流，將使用小檔案記憶體備援。';

    const renderCache=job.buildCache(outW,outH);
    let renderCanvas=null,renderCtx=null,processedFrames=0;
    const conversionOptions={input,output:destination.output,tracks:'primary',video:{
      forceTranscode:true,codec,quality,hardwareAcceleration,processedWidth:outW,processedHeight:outH,...(reduced?{frameRate:outFps}:{}),
      process:sample=>{
        if(!renderCanvas){
          renderCanvas=document.createElement('canvas');renderCanvas.width=outW;renderCanvas.height=outH;
          renderCtx=renderCanvas.getContext('2d',{alpha:false,desynchronized:true});
          if(!renderCtx)throw new Error('無法建立輸出合成畫布。');
          renderCtx.imageSmoothingEnabled=true;renderCtx.imageSmoothingQuality='high';
        }
        // Fill the output frame and crop the overflow evenly (same as the preview's cover fit).
        const fill=Math.max(outW/sourceWidth,outH/sourceHeight),dw=sourceWidth*fill,dh=sourceHeight*fill;
        renderCtx.setTransform(1,0,0,1,0,0);
        renderCtx.fillStyle='#000';renderCtx.fillRect(0,0,outW,outH);
        sample.draw(renderCtx,(outW-dw)/2,(outH-dh)/2,dw,dh);
        job.draw(renderCtx,outW,outH,sample.timestamp,renderCache);
        processedFrames++;
        return renderCanvas;
      }
    }};
    phase('正在建立編碼工作…',9);
    conversion=await Conversion.init(conversionOptions);
    checkCancel();
    if(!conversion.isValid){const reasons=(conversion.discardedTracks||[]).map(x=>x.reason||x.track?.type||'不支援的軌道').join('、');throw new Error('來源影片無法安全轉換為 MP4。'+(reasons?'無法保留的軌道：'+reasons:'請確認影片編碼格式。'));}
    const audioDiscarded=audioTrack&&(conversion.discardedTracks||[]).some(x=>x===audioTrack||x.track===audioTrack||x.track?.id===audioTrack.id);
    if(audioTrack&&audioDiscarded)throw new Error('來源影片含有音訊，但目前裝置無法把音訊加入 MP4。');
    conversion.onProgress=(p,processedTime)=>{
      const pct=Number.isFinite(p)?Math.max(0,Math.min(1,p)):0;
      setProgress(10+pct*82,`合成／編碼中：${Math.round(pct*100)}%（${Math.max(0,processedTime||0).toFixed(1)}／${sourceDuration.toFixed(1)} 秒；${processedFrames.toLocaleString()} 幀）`);
    };
    frameUiTimer=setInterval(()=>{
      if(srcStats.count>0){const pct=Math.min(1,processedFrames/srcStats.count);setProgress(10+pct*55,`逐影格合成中：${processedFrames.toLocaleString()}／${srcStats.count.toLocaleString()} 幀（${Math.round(pct*100)}%）`);}
    },750);
    phase('開始離線逐影格合成…',10);
    try{await conversion.execute();}catch(error){if(cancelRequested)throw new ExportCancelled();throw error;}
    checkCancel();
    if(frameUiTimer){clearInterval(frameUiTimer);frameUiTimer=null;}
    phase('影格已完成，正在取得 MP4 檔案…',93);

    if(destination.fileHandle){
      // The destination stream has been finalized by Mediabunny. Fetch a File backed by
      // OPFS or the user-selected path instead of assembling all chunks into a Blob.
      blob=await destination.fileHandle.getFile();
    }else if(destination.mode==='memory'){
      const buffer=destination.output.target.buffer;
      if(!buffer)throw new Error('影片編碼已結束，但記憶體輸出緩衝區是空的。');
      blob=new File([buffer],outputFileName,{type:'video/mp4'});
    }
    if(!blob||blob.size<1024)throw new Error('MP4 檔案為空或尚未完整寫入。');
    if(destination?.mode==='opfs'){
      const written=Number(destination.getBytesWritten?.());
      if(Number.isFinite(written)&&written>0&&written!==blob.size){
        throw new Error(`OPFS 寫入量與檔案大小不一致（最後寫入位置 ${written.toLocaleString()} bytes，實際檔案 ${blob.size.toLocaleString()} bytes）。`);
      }
    }
    phase('正在檢查 MP4 容器結構…',94);
    const containerCheck=await validateMp4Container(blob);
    phase('正在檢查影片軌道、編碼與影格封包…',97);
    const verification=await verifyMp4Blob(MB,blob,srcStats,targetSize,sourceDuration,!!audioTrack);
    checkCancel();
    // 影格率檢查（App 1.6）：低於預期 85% 視為失敗，不默默降到 30 FPS。
    if(verification.sampledFps&&verification.sampledFps<outFps*0.85)throw new Error(`輸出影格率約 ${verification.sampledFps.toFixed(2)} FPS，低於預期的 ${DSHud.ExportFrameRate.label(outFps)}。`);
    await attachExportDownload(blob,outputFileName,ui);
    outputVerified=true;
    lastExportFilename=outputFileName;DSHud.ExportNaming.record(outputFileName,job.originalName||sourceFile.name);if(job.onDone)job.onDone(outputFileName);
    ui.progress.value=100;
    const durationText=Number.isFinite(verification.outDuration)?`${verification.outDuration.toFixed(2)} 秒`:'片長中繼資料未提供';
    const fpsText=`${DSHud.ExportFrameRate.label(outFps)}・${codec==='hevc'?'HEVC':'H.264'}`+(verification.sampledFps?`（抽樣 ${verification.sampledFps.toFixed(2)} FPS）`:'');
    const moovText=containerCheck.moovAfterMdat?'moov 位於檔案尾端':'moov 位於媒體資料前';
    ui.info.textContent=`MP4 已通過結構與影片軌道檢查（${(blob.size/1024/1024).toFixed(1)} MB）。${verification.actualW} × ${verification.actualH}；${fpsText}；${durationText}；${moovText}；抽樣封包 ${verification.packetCount} 個。${verification.warnings.length?'提醒：'+verification.warnings.join('；'):'影片軌道與音訊軌道檢查通過。'} ${destination.mode==='opfs'?'檔案已分塊寫入網站私有儲存空間，下載連結直接讀取完成的檔案。':destination.mode==='direct-file'?'檔案已寫入選定位置。':'檔案由瀏覽器記憶體建立。'}`;
    ui.status.textContent=`MP4 結構與影片軌道檢查通過：${outputFileName}。請按「下載輸出影片」另存新檔，原始影片不會被修改。影片已完成，可下載或另存。`;
    ui.info.textContent+=` 耗時：MP4 完成 ${DSHud.durationText((Date.now()-startedAt)/1000)}。`;
  }catch(err){
    if(cancelRequested||err instanceof ExportCancelled){
      // 1.8.2: cancelled at any stage before the MP4 was done — nothing is kept.
      ui.status.textContent='已取消輸出，沒有產生影片。可以重新輸出。';
      ui.info.textContent='已取消輸出，沒有產生影片。可以重新輸出。';
      ui.progress.value=0;
      ui.download.style.display='none';ui.download.removeAttribute('href');ui.download.removeAttribute('download');
      if(destination?.fileHandle&&destination.mode==='opfs'){try{await destination.fileHandle.remove();}catch(_){}}
      blob=null;outputVerified=false;
    }else{
    // If an error happened after the file was committed but before the normal hand-off,
    // try to recover the stored File and validate it before discarding anything.
    if(!blob&&destination?.fileHandle&&destination.mode==='opfs'){
      try{
        const recovered=await destination.fileHandle.getFile();
        if(recovered&&recovered.size>1024&&mediaModule&&verificationContext){
          await validateMp4Container(recovered);
          await verifyMp4Blob(mediaModule,recovered,verificationContext.srcStats,verificationContext.targetSize,verificationContext.sourceDuration,verificationContext.sourceHasAudio);
          blob=recovered;
          await attachExportDownload(blob,outputFileName,ui);
          outputVerified=true;
          lastExportFilename=outputFileName;DSHud.ExportNaming.record(outputFileName,job.originalName||sourceFile.name);if(job.onDone)job.onDone(outputFileName);
        }
      }catch(recoveryError){
        console.warn('Depth Studio recovered export failed MP4 verification:',recoveryError);
      }
    }
    if(blob&&blob.size>1024&&outputVerified){
      ui.progress.value=100;
      ui.status.textContent='MP4 已通過驗證並保留。交付流程另有提醒：'+(err?.message||String(err))+'；請使用已顯示的下載按鈕。';
      ui.info.textContent=`已建立並通過檢查 ${(blob.size/1024/1024).toFixed(1)} MB MP4。`;
    }else{
      ui.status.textContent='輸出檔案未通過 MP4 完整性檢查，已停止提供下載：'+(err?.message||String(err));
      ui.info.textContent='本次影片未通過容器或影片軌道檢查，因此沒有提供下載。請保留這段錯誤訊息供後續排查。';
      ui.progress.value=0;
      ui.download.style.display='none';ui.download.removeAttribute('href');ui.download.removeAttribute('download');
      if(destination?.fileHandle&&destination.mode==='opfs'){try{await destination.fileHandle.remove();}catch(_){}}
      ui.elapsed.dataset.failed='1';
    }
    }
  }finally{
    cancelActiveExport=null;
    if(ui.cancel){ui.cancel.hidden=true;ui.cancel.onclick=null;}
    if(heartbeat)clearInterval(heartbeat);if(frameUiTimer)clearInterval(frameUiTimer);
    // 進度列不停在 97%：完成時顯示 100% 與用時，失敗時清除（App：輸出結束後改顯示結果）。
    ui.elapsed.textContent=outputVerified?`輸出進度 100%，已完成（用時 ${DSHud.durationText((Date.now()-startedAt)/1000)}）。`:(ui.elapsed.dataset.failed?'輸出中斷，請重新輸出。':'');
    delete ui.elapsed.dataset.failed;
    if(!outputVerified)ui.progress.hidden=true;
    if(typeof job.dispose==='function'){try{job.dispose();}catch(_){}}
    exportBusy=false;ui.btn.disabled=false;
  }
}


window.DSExport={exportVideo,isBusy:()=>exportBusy,cancel:()=>{if(cancelActiveExport)cancelActiveExport();},retireLegacyDownloadWorker};
