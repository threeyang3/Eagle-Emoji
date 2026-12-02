const fs = require('fs');
const path = require('path');
const os = require('os');
const { pathToFileURL } = require('url');
const { randomUUID } = require('crypto');
const SETTINGS_KEY = 'wechat_sticker_settings';
const DEFAULT_TEXT_LAYER = {text:'',x:0.5,y:0.82,size:28,color:'#ffffff',fontFamily:'Microsoft YaHei',stroke:true,strokeWidth:3,background:false,backgroundColor:'#000000'};
const OUTPUT_SIZE = 300;
let cropper = null, selectedItems = [], currentIndex = 0;
let dragPointerId = null;
let dragOffset = { x: 0, y: 0 }, previewTimer = null, loadToken = 0, isProcessing = false;
const completedIndexes = new Set();
const skippedIndexes = new Set();
const itemEdits = new Map();
let croppedImage = null;
let activeItemIndex = -1;
let textLayers = [];
let activeLayerId = null;
let templates = [];
let dragLayerId = null;
const $ = (id) => document.getElementById(id);
const elements = {
 image:$('image-to-crop'), currentIndex:$('current-index'), totalCount:$('total-count'),
 format:$('export-format'), deleteOriginal:$('delete-original'), tags:$('tags'), folderId:$('folder-id'),
 prevBtn:$('prev-btn'), nextBtn:$('next-btn'), skipBtn:$('skip-btn'), loadingOverlay:$('loading-overlay'),
 settingsScroll:$('settings-scroll'), settingsToggle:$('settings-toggle'), rotateLeft:$('rotate-left'),
 rotateRight:$('rotate-right'), flipH:$('flip-h'), previewCanvas:$('preview-canvas'), textContent:$('text-content'),
 textSize:$('text-size'), textSizeValue:$('text-size-value'), textColor:$('text-color'),
 textStroke:$('text-stroke'), textOverlay:$('text-overlay'), thumbList:$('thumb-list'),
 fontFamily:$('font-family'), strokeWidth:$('stroke-width'), strokeWidthValue:$('stroke-width-value'),
 textBackground:$('text-background'), textBackgroundColor:$('text-background-color'),
 jpegQuality:$('jpeg-quality'), jpegQualityValue:$('jpeg-quality-value'), qualityGroup:$('quality-group'), maxFileSize:$('max-file-size'), maxFileSizeValue:$('max-file-size-value'),
 textArt:$('text-art'), layerTargets:$('layer-targets'), layerList:$('text-layer-list'), addLayer:$('add-text-layer'), deleteLayer:$('delete-text-layer'),
 templateDialog:$('template-dialog'), templateName:$('template-name'), templateSelect:$('text-template'), saveTemplate:$('save-template'), applyTemplate:$('apply-template'), deleteTemplate:$('delete-template')
};

eagle.onPluginCreate(async () => {
 try {
  loadSettings(); loadTemplates(); bindControls(); initDrag();
  renderLayerList(); syncLayerControls(); renderTextArtwork();
  selectedItems = await eagle.item.getSelected();
  if (!Array.isArray(selectedItems) || !selectedItems.length) {
   alert('请先在 Eagle 中选择至少一张图片。'); await closeAndFocus(); return;
  }
  elements.totalCount.textContent = String(selectedItems.length);
  renderThumbList(); await showItem(0);
 } catch (error) {
  console.error('插件初始化失败：', error);
  alert('插件初始化失败：' + getErrorMessage(error));
 }
});

function bindControls() {
 elements.settingsToggle.addEventListener('click', () => { elements.settingsScroll.classList.toggle('hidden-sidebar'); saveSettings(); });
 elements.addLayer.addEventListener('click', addTextLayer);
 elements.deleteLayer.addEventListener('click', deleteActiveLayer);
 elements.saveTemplate.addEventListener('click', () => {
  if (!getActiveLayer()) return;
  elements.templateName.value = '';
  elements.templateDialog.showModal();
 });
 $('cancel-template').addEventListener('click', () => elements.templateDialog.close());
 $('template-form').addEventListener('submit', event => {
  event.preventDefault();
  saveCurrentTemplate();
 });
 elements.applyTemplate.addEventListener('click', applySelectedTemplate);
 elements.deleteTemplate.addEventListener('click', deleteSelectedTemplate);
 elements.maxFileSize.addEventListener('input', () => { elements.maxFileSizeValue.textContent=elements.maxFileSize.value; saveSettings(); });
 const styleInputs = [elements.textSize, elements.textColor, elements.textStroke, elements.fontFamily,
  elements.strokeWidth, elements.textBackground, elements.textBackgroundColor];
 for (const input of styleInputs) {
  input.addEventListener('input', () => {
   readStyleControls();
   elements.textSizeValue.textContent = elements.textSize.value;
   elements.strokeWidthValue.textContent = elements.strokeWidth.value;
   renderTextArtwork();
   updatePreview();
   saveSettings();
  });
 }
 elements.jpegQuality.addEventListener('input', () => {
  elements.jpegQualityValue.textContent = elements.jpegQuality.value;
  saveSettings();
 });
 elements.format.addEventListener('change', () => {
  updateQualityVisibility();
  updatePreview();
  saveSettings();
 });
 updateQualityVisibility();
 elements.textContent.addEventListener('input', () => {
  const layer = getActiveLayer();
  if (!layer) return;
  layer.text = elements.textContent.value;
  renderTextArtwork();
  renderLayerList();
  updatePreview();
  saveSettings();
 });
 [elements.deleteOriginal, elements.tags, elements.folderId].forEach(input => {
  input.addEventListener('input', saveSettings);
 });
 elements.nextBtn.addEventListener('click', handleSaveAndNext);
 elements.prevBtn.addEventListener('click', () => showItem(currentIndex-1));
 elements.skipBtn.addEventListener('click', handleSkip);
 elements.rotateLeft.addEventListener('click', () => cropper && cropper.rotate(-90));
 elements.rotateRight.addEventListener('click', () => cropper && cropper.rotate(90));
 elements.flipH.addEventListener('click', () => {
  if (!cropper) return; const data=cropper.getData(); cropper.scaleX(data.scaleX===-1?1:-1);
 });
}


function getActiveLayer() { return textLayers.find(layer=>layer.id===activeLayerId)||null; }
function createLayerId() { return 'layer-' + randomUUID(); }
function addTextLayer() {
 const layer = {...DEFAULT_TEXT_LAYER, id:createLayerId(), text:'新文字', y:0.5};
 textLayers.push(layer);
 selectLayer(layer.id);
 updatePreview();
 saveSettings();
}
function deleteActiveLayer() {
 if (!activeLayerId) return;
 textLayers = textLayers.filter(layer => layer.id !== activeLayerId);
 selectLayer(textLayers.at(-1)?.id ?? null);
 updatePreview();
 saveSettings();
}
function selectLayer(id) {
 activeLayerId = id;
 renderLayerList();
 syncLayerControls();
 renderTextArtwork();
}
function renderLayerList() {
 elements.layerList.replaceChildren();
 textLayers.forEach((layer,index)=>{
  const button=document.createElement('button');button.type='button';
  button.className='layer-list-item'+(layer.id===activeLayerId?' active':'');
  button.textContent=(index+1)+'. '+(layer.text.trim()||'（空文字图层）');
  button.addEventListener('click',()=>selectLayer(layer.id));elements.layerList.appendChild(button);
 });
 elements.deleteLayer.disabled = !activeLayerId;
}
function syncLayerControls() {
 const layer=getActiveLayer();
 [elements.textContent,elements.textSize,elements.textColor,elements.textStroke,elements.fontFamily,elements.strokeWidth,elements.textBackground,elements.textBackgroundColor].forEach(el=>el.disabled=!layer);
 elements.saveTemplate.disabled = !layer;
 if(!layer){elements.textContent.value='';return;}
 elements.textContent.value=layer.text;elements.textSize.value=layer.size;elements.textSizeValue.textContent=layer.size;
 elements.textColor.value=layer.color;elements.textStroke.checked=layer.stroke;elements.fontFamily.value=layer.fontFamily;
 elements.strokeWidth.value=layer.strokeWidth;elements.strokeWidthValue.textContent=layer.strokeWidth;
 elements.textBackground.checked=layer.background;elements.textBackgroundColor.value=layer.backgroundColor;
}
function readStyleControls() {
 const layer=getActiveLayer();if(!layer)return;
 layer.size=clamp(Number(elements.textSize.value)||28,12,96);layer.color=elements.textColor.value;
 layer.stroke=elements.textStroke.checked;layer.fontFamily=['Microsoft YaHei','Arial','serif','sans-serif'].includes(elements.fontFamily.value)?elements.fontFamily.value:'Microsoft YaHei';
 layer.strokeWidth=clamp(Number(elements.strokeWidth.value)||0,0,12);layer.background=elements.textBackground.checked;
 layer.backgroundColor=elements.textBackgroundColor.value;
}
function saveCurrentTemplate() {
 const layer=getActiveLayer();if(!layer){alert('请先添加或选择一个文字图层。');return;}
 const name = elements.templateName.value.trim();
 if (!name) { elements.templateName.focus(); return; }
 const template = {id: createLayerId(), name, style: templateStyle(layer)};
 if (persistTemplates([...templates, template])) {
  elements.templateSelect.value = template.id;
  elements.templateDialog.close();
 }
}
function templateStyle({size, color, fontFamily, stroke, strokeWidth, background, backgroundColor}) {
 return {size, color, fontFamily, stroke, strokeWidth, background, backgroundColor};
}
function deleteSelectedTemplate() {
 const id = elements.templateSelect.value;
 if (id) persistTemplates(templates.filter(template => template.id !== id));
}
function applySelectedTemplate() {
 const template=templates.find(item=>item.id===elements.templateSelect.value),layer=getActiveLayer();
 if(!template||!layer){alert('请选择模板并选中一个文字图层。');return;}
 Object.assign(layer, templateStyle({...layer, ...template.style}));
 syncLayerControls();
 renderTextArtwork();
 updatePreview();
 saveSettings();
}
function loadTemplates() {
 try{const saved=JSON.parse(localStorage.getItem('wechat_sticker_templates')||'[]');templates=Array.isArray(saved)?saved.filter(item=>item&&item.id&&item.name&&item.style):[];}
 catch(error){templates=[];console.warn('读取文字模板失败：',error);}
 renderTemplateOptions();
}
function persistTemplates(nextTemplates) {
 try {
  localStorage.setItem('wechat_sticker_templates', JSON.stringify(nextTemplates));
  templates = nextTemplates;
  renderTemplateOptions();
  return true;
 } catch (error) {
  alert('模板保存失败：' + getErrorMessage(error));
  return false;
 }
}
function renderTemplateOptions() {
 const selected=elements.templateSelect.value;elements.templateSelect.replaceChildren();
 const placeholder=document.createElement('option');placeholder.value='';placeholder.textContent='选择样式模板';elements.templateSelect.appendChild(placeholder);
 templates.forEach(template=>{const option=document.createElement('option');option.value=template.id;option.textContent=template.name;elements.templateSelect.appendChild(option);});
 if(templates.some(item=>item.id===selected))elements.templateSelect.value=selected;
}

async function showItem(index, allowProcessing = false) {
 if ((isProcessing && !allowProcessing) || index<0 || index>=selectedItems.length) return;
 if (cropper && activeItemIndex === currentIndex) {
  itemEdits.set(currentIndex, cropper.getData());
 }
 const token = ++loadToken;
 currentIndex = index;
 destroyCropper();
 elements.currentIndex.textContent = String(index + 1);
 elements.prevBtn.disabled = isProcessing || index === 0;
 elements.skipBtn.disabled = isProcessing;
 updateSaveButton();
 updateThumbState();
 try {
  const item = selectedItems[index];
  if (!item?.filePath) throw new Error('无法读取当前图片的文件路径。');
  elements.image.src = pathToFileURL(path.resolve(item.filePath)).href;
  await elements.image.decode();
  if (token !== loadToken) return;
  cropper = new Cropper(elements.image, {
   aspectRatio: 1, viewMode: 1, autoCropArea: 1, responsive: true, background: false,
   data: itemEdits.get(index),
   ready() {
    if (token !== loadToken) return;
    activeItemIndex = index;
    updateSaveButton();
    positionOverlay();
    updatePreview();
   },
   crop() {
    if (token !== loadToken) return;
    croppedImage = null;
    positionOverlay();
    updatePreview();
   }
  });
 } catch (error) {
  if (token !== loadToken) return;
  console.error('图片加载失败：', error);
  alert('图片加载失败，请检查文件或跳过此项。\n' + getErrorMessage(error));
 }
}

function destroyCropper() {
 clearTimeout(previewTimer);
 previewTimer = null;
 activeItemIndex = -1;
 croppedImage = null;
 dragPointerId = null;
 dragLayerId = null;
 if (cropper) { cropper.destroy(); cropper = null; }
 elements.image.removeAttribute('src');
 elements.textOverlay.hidden = true;
 elements.previewCanvas.getContext('2d').clearRect(0, 0, OUTPUT_SIZE, OUTPUT_SIZE);
}
function renderThumbList() {
 elements.thumbList.replaceChildren();
 selectedItems.forEach((item,index)=>{
  const button=document.createElement('button'); button.type='button'; button.className='thumb-item';
  button.title=item?.name||('图片 '+(index+1));
  const image=document.createElement('img'); image.alt=''; image.loading='lazy';
  if (item?.thumbnailURL) image.src = item.thumbnailURL;
  else if (item?.filePath) image.src = pathToFileURL(path.resolve(item.filePath)).href;
  const label=document.createElement('span'); label.className='thumb-index'; label.textContent=String(index+1);
  button.append(image,label); button.addEventListener('click',()=>showItem(index)); elements.thumbList.appendChild(button);
 });
 updateThumbState();
}
function updateThumbState() {
 elements.thumbList.querySelectorAll('.thumb-item').forEach((item,index)=>{
  item.classList.toggle('active',index===currentIndex);
  item.classList.toggle('done', completedIndexes.has(index));
  item.classList.toggle('skipped', skippedIndexes.has(index));
  item.setAttribute('aria-current',index===currentIndex?'true':'false');
 });
}
function nextPendingIndex() {
 for (let offset = 1; offset < selectedItems.length; offset++) {
  const index = (currentIndex + offset) % selectedItems.length;
  if (!completedIndexes.has(index) && !skippedIndexes.has(index)) return index;
 }
 return -1;
}

function updateSaveButton() {
 const completed = completedIndexes.has(currentIndex);
 elements.nextBtn.disabled = isProcessing || activeItemIndex !== currentIndex || completed;
 elements.nextBtn.textContent = completed ? '已导入' : (nextPendingIndex() < 0 ? '保存并完成' : '保存并下一个');
}

async function advanceQueue() {
 const next = nextPendingIndex();
 if (next >= 0) {
  await showItem(next, true);
 } else {
  alert('队列处理完成，已导入 ' + completedIndexes.size + ' 张，已跳过 ' + skippedIndexes.size + ' 张。');
  await closeAndFocus();
 }
}

async function handleSaveAndNext() {
 if (isProcessing || activeItemIndex !== currentIndex || completedIndexes.has(currentIndex)) return;
 setProcessing(true);
 try {
  let result;
  try {
   result = await processAndSave();
  } catch (error) {
   console.error('保存失败：', error);
   alert('保存失败，原图未删除。\n' + getErrorMessage(error));
   return;
  }
  completedIndexes.add(currentIndex);
  skippedIndexes.delete(currentIndex);
  updateThumbState();
  if (result.warning) alert('表情包已成功导入，但原图未能移入回收站：' + result.warning);
  await advanceQueue();
 } catch (error) {
  console.error('队列切换失败：', error);
  alert('表情包已成功导入，请从队列选择下一项。\n' + getErrorMessage(error));
 } finally {
  setProcessing(false);
 }
}

async function handleSkip() {
 if (isProcessing || !selectedItems.length) return;
 if (!completedIndexes.has(currentIndex)) skippedIndexes.add(currentIndex);
 await advanceQueue();
}

async function processAndSave() {
 const format = elements.format.value === 'image/jpeg' ? 'image/jpeg' : 'image/png';
 const canvas = document.createElement('canvas');
 canvas.width = canvas.height = OUTPUT_SIZE;
 renderSticker(canvas, format);
 const extension = format === 'image/jpeg' ? 'jpg' : 'png';
 const maxBytes = Number(elements.maxFileSize.value) * 1024;
 const {buffer} = await encodeWithSizeLimit(canvas, format, maxBytes);
 const tempFilePath = path.join(os.tmpdir(), 'eagle-sticker-' + randomUUID() + '.' + extension);
 const originalItem = selectedItems[currentIndex];
 try {
  await fs.promises.writeFile(tempFilePath, buffer);
  const options = {
   name: (originalItem.name || '图片') + '_表情包',
   tags: elements.tags.value.split(/[,，]/).map(tag => tag.trim()).filter(Boolean)
  };
  const folderId = elements.folderId.value.trim();
  if (folderId) options.folders = [folderId];
  const importedId = await eagle.item.addFromPath(tempFilePath, options);
  if (typeof importedId !== 'string' || !importedId.trim()) throw new Error('Eagle 未返回新素材 ID。');
  if (elements.deleteOriginal.checked) {
   try {
    // 部分 Eagle 版本成功时没有返回值，显式 false 表示失败。
    const result = await originalItem.moveToTrash();
    if (result === false) throw new Error('Eagle 未能将原图移入回收站。');
   } catch (error) {
    return {warning: getErrorMessage(error)};
   }
  }
  return {};
 } finally {
  try {
   await fs.promises.unlink(tempFilePath);
  } catch (error) {
   if (error.code !== 'ENOENT') console.warn('临时文件清理失败：', error);
  }
 }
}
async function encodeWithSizeLimit(canvas,format,maxBytes) {
 let quality=Number(elements.jpegQuality.value)/100;
 let buffer=await canvasToBuffer(canvas,format,format==='image/jpeg'?quality:undefined);
 while(format==='image/jpeg'&&buffer.length>maxBytes&&quality>0.4){
  quality=Math.max(0.4,Math.round((quality-0.05)*100)/100);
  buffer=await canvasToBuffer(canvas,format,quality);
 }
 if(buffer.length>maxBytes){
  const actual=(buffer.length/1024).toFixed(1),limit=(maxBytes/1024).toFixed(0);
  throw new Error('导出文件为 '+actual+' KB，超过设定上限 '+limit+' KB。请提高文件大小上限、降低 JPG 质量或更换格式。');
 }
 return {buffer,quality};
}
function canvasToBuffer(canvas,format,quality) {
 return new Promise((resolve,reject)=>{
  canvas.toBlob(blob=>{
   if(!blob)return reject(new Error('图片编码失败，请尝试更换导出格式。'));
   blob.arrayBuffer().then(data=>resolve(Buffer.from(data))).catch(reject);
  },format,quality);
 });
}
function renderTextArtwork() {
 const ctx = elements.textArt.getContext('2d');
 ctx.clearRect(0, 0, OUTPUT_SIZE, OUTPUT_SIZE);
 const targets = elements.layerTargets;
 let count = 0;
 for (const layer of textLayers) {
  if (!layer.text.trim()) continue;
  const size = Number(layer.size) || 28;
  const font = layer.fontFamily || 'Microsoft YaHei';
  const family = ['serif', 'sans-serif'].includes(font) ? font : '"' + font + '"';
  ctx.font = 'bold ' + size + 'px ' + family + ', "PingFang SC", sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.lineJoin = 'round';
  const x = clamp(layer.x, 0, 1) * OUTPUT_SIZE;
  const y = clamp(layer.y, 0, 1) * OUTPUT_SIZE;
  const lines = wrapCanvasText(ctx, layer.text, OUTPUT_SIZE - 24);
  const lineHeight = size * 1.2;
  const startY = y - ((lines.length - 1) * lineHeight) / 2;
  const padding = size * 0.28;
  const width = Math.min(OUTPUT_SIZE - 8, lines.reduce((max, line) =>
   Math.max(max, ctx.measureText(line).width), 0) + padding * 2);
  const height = lines.length * lineHeight + padding * 2;
  if (layer.background) {
   ctx.fillStyle = layer.backgroundColor;
   ctx.fillRect(x - width / 2, y - height / 2, width, height);
  }
  lines.forEach((line, index) => {
   const lineY = startY + index * lineHeight;
   if (layer.stroke && layer.strokeWidth > 0) {
    ctx.lineWidth = layer.strokeWidth;
    ctx.strokeStyle = '#000000';
    ctx.strokeText(line, x, lineY);
   }
   ctx.fillStyle = layer.color;
   ctx.fillText(line, x, lineY);
  });
  const target = targets.children[count++] || targets.appendChild(document.createElement('div'));
  target.dataset.layerId = layer.id;
  target.className = 'text-layer-overlay' + (layer.id === activeLayerId ? ' active' : '');
  target.style.left = x / OUTPUT_SIZE * 100 + '%';
  target.style.top = y / OUTPUT_SIZE * 100 + '%';
  target.style.width = width / OUTPUT_SIZE * 100 + '%';
  target.style.height = height / OUTPUT_SIZE * 100 + '%';
 }
 while (targets.children.length > count) targets.lastElementChild.remove();
}

const graphemes = typeof Intl.Segmenter === 'function'
 ? new Intl.Segmenter(undefined, {granularity: 'grapheme'}) : null;

function wrapCanvasText(ctx, text, maxWidth) {
 const result = [];
 for (const paragraph of text.split(/\r?\n/)) {
  let line = '';
  for (const part of graphemes ? graphemes.segment(paragraph) : paragraph) {
   const character = part.segment ?? part;
   const candidate = line + character;
   if (line && ctx.measureText(candidate).width > maxWidth) {
    result.push(line);
    line = character;
   } else {
    line = candidate;
   }
  }
  result.push(line);
 }
 return result;
}

function renderSticker(canvas, format) {
 if (!croppedImage) {
  croppedImage = cropper.getCroppedCanvas({
   width: OUTPUT_SIZE, height: OUTPUT_SIZE, imageSmoothingEnabled: true, imageSmoothingQuality: 'high'
  });
 }
 if (!croppedImage) throw new Error('无法生成裁剪结果。');
 const ctx = canvas.getContext('2d');
 if (format === 'image/jpeg') {
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
 } else {
  ctx.clearRect(0, 0, canvas.width, canvas.height);
 }
 ctx.drawImage(croppedImage, 0, 0, canvas.width, canvas.height);
 ctx.drawImage(elements.textArt, 0, 0);
}

function updatePreview() {
 if (previewTimer !== null || activeItemIndex !== currentIndex) return;
 previewTimer = setTimeout(() => {
  previewTimer = null;
  try {
   renderSticker(elements.previewCanvas, elements.format.value);
  } catch (error) {
   console.warn('预览更新失败：', error);
  }
 }, 80);
}
function setProcessing(processing) {
 isProcessing = processing;
 document.querySelector('main').inert = processing;
 elements.loadingOverlay.classList.toggle('hidden', !processing);
 elements.settingsToggle.disabled = processing;
 elements.prevBtn.disabled = processing || currentIndex === 0;
 elements.skipBtn.disabled = processing;
 updateSaveButton();
}
function saveSettings() {
 const settings={
  format:elements.format.value,deleteOriginal:elements.deleteOriginal.checked,tags:elements.tags.value,
  folderId:elements.folderId.value,jpegQuality:elements.jpegQuality.value,maxFileSize:elements.maxFileSize.value,
  textLayers,activeLayerId,settingsVisible:!elements.settingsScroll.classList.contains('hidden-sidebar')
 };
 try{localStorage.setItem(SETTINGS_KEY,JSON.stringify(settings));}
 catch(error){console.warn('保存设置失败：',error);}
}
function loadSettings() {
 try {
  const raw=localStorage.getItem(SETTINGS_KEY);
  if(!raw){textLayers=[{...DEFAULT_TEXT_LAYER,id:createLayerId()}];activeLayerId=textLayers[0].id;return;}
  const s=JSON.parse(raw);
  elements.format.value=s.format==='image/jpeg'?'image/jpeg':'image/png';
  elements.deleteOriginal.checked=s.deleteOriginal===true;elements.tags.value=s.tags||'';
  elements.folderId.value=s.folderId||'';
  elements.jpegQuality.value=String(clamp(Number(s.jpegQuality)||90,40,100));
  elements.jpegQualityValue.textContent=elements.jpegQuality.value;
  elements.maxFileSize.value=String(clamp(Number(s.maxFileSize)||500,50,2048));
  elements.maxFileSizeValue.textContent=elements.maxFileSize.value;
  if(Array.isArray(s.textLayers)){
   textLayers=s.textLayers.filter(layer=>layer&&typeof layer.text==='string').map(layer=>({...DEFAULT_TEXT_LAYER,...layer,id:layer.id||createLayerId()}));
  } else if(typeof s.textContent==='string'&&s.textContent.trim()){
   textLayers=[{...DEFAULT_TEXT_LAYER,id:createLayerId(),text:s.textContent,
    size:clamp(Number(s.textSize)||28,12,96),color:s.textColor||'#ffffff',
    fontFamily:s.fontFamily||'Microsoft YaHei',stroke:s.textStroke!==false,
    strokeWidth:clamp(Number(s.strokeWidth??3),0,12),
    background:s.textBackground===true,backgroundColor:s.textBackgroundColor||'#000000',
    x:s.textPos?.x??0.5,y:s.textPos?.y??0.82}];
  } else textLayers=[];
  activeLayerId=textLayers.some(layer=>layer.id===s.activeLayerId)?s.activeLayerId:(textLayers[0]?.id||null);
  elements.settingsScroll.classList.toggle('hidden-sidebar',s.settingsVisible!==true);
 } catch(error) {
  console.warn('读取设置失败，将使用默认设置：',error);
  textLayers=[{...DEFAULT_TEXT_LAYER,id:createLayerId()}];activeLayerId=textLayers[0].id;
 }
}
function initDrag() {
 const host = elements.textOverlay;
 host.addEventListener('pointerdown', event => {
  const node = event.target.closest('.text-layer-overlay');
  if (!node || isProcessing || dragPointerId !== null || event.button !== 0) return;
  event.preventDefault();
  dragPointerId = event.pointerId;
  dragLayerId = node.dataset.layerId;
  const rect = node.getBoundingClientRect();
  dragOffset = {
   x: event.clientX - (rect.left + rect.width / 2),
   y: event.clientY - (rect.top + rect.height / 2)
  };
  selectLayer(dragLayerId);
  host.setPointerCapture(event.pointerId);
 });
 host.addEventListener('pointermove', event => {
  if (event.pointerId !== dragPointerId || isProcessing) return;
  const layer = textLayers.find(item => item.id === dragLayerId);
  const box = host.getBoundingClientRect();
  if (!layer || !box.width || !box.height) return;
  layer.x = clamp((event.clientX - dragOffset.x - box.left) / box.width, 0, 1);
  layer.y = clamp((event.clientY - dragOffset.y - box.top) / box.height, 0, 1);
  renderTextArtwork();
  updatePreview();
 });
 const stop = event => {
  if (event.pointerId !== dragPointerId) return;
  dragLayerId = null;
  dragPointerId = null;
  saveSettings();
 };
 host.addEventListener('pointerup', stop);
 host.addEventListener('pointercancel', stop);
 host.addEventListener('lostpointercapture', stop);
}

function positionOverlay() {
 if (activeItemIndex !== currentIndex) return;
 const box = cropper.getCropBoxData();
 const host = elements.textOverlay;
 host.hidden = false;
 host.style.left = box.left + 'px';
 host.style.top = box.top + 'px';
 host.style.width = box.width + 'px';
 host.style.height = box.height + 'px';
}
function updateQualityVisibility(){elements.qualityGroup.classList.toggle('hidden-control',elements.format.value!=='image/jpeg');}
function clamp(value,min,max){return Math.min(max,Math.max(min,value));}
function getErrorMessage(error){return error&&error.message?error.message:String(error||'未知错误');}
async function closeAndFocus() {
 try{
  if(eagle.mainWindow&&typeof eagle.mainWindow.focus==='function')eagle.mainWindow.focus();
  const folderId=elements.folderId.value.trim();
  if(folderId&&eagle.folder&&typeof eagle.folder.open==='function')await eagle.folder.open(folderId);
 }catch(error){console.warn('聚焦 Eagle 或打开文件夹失败：',error);}
 window.close();
}
