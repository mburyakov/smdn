import {showMap,clearMapSelection,mapView,stopMap} from './map.js';
import {card as renderUnit,propertyList,mapCardOption,highlightStatuses,cardNotes} from './presentation.js';
import {importantNotes} from '../profile.ts';
import {loadDocument, saveDocument, previewDocument, hydrate, openDocument, setNavigationGuard,readWorkspaceFile} from '../browser.ts';
import {escapeHTML as e} from './markdown.js';
import {filePicker} from './file-picker.js';
import {startProgress,stopProgress,updateProgress} from './loading.js';
import {readMapZones} from '../map-zones.ts';
import {renderMessagesFile,isMessagesFile} from '../conversations.ts';
import {documentView as defaultView,readMapView,mapViewHash} from '../navigation.ts';
const $=selector=>document.querySelector(selector), documentView=$('#document-content'), editor=$('#markdown-editor');
document.addEventListener('click',event=>{const menu=$('#storage-menu');if(!menu.contains(event.target)||event.target.closest('button'))menu.open=false;});
document.addEventListener('keydown',event=>{if(event.key==='Escape')$('#storage-menu').open=false;});
let snapshot, displayedCards=[], selectedId, baseline, loading=false, saving=false, view='map', navigation=0, renderedRevision='';
let conversationFile,restoringMap=false;
const dirty=()=>!!baseline&&editor.value!==baseline.source;
const canLeave=()=>!saving&&(!dirty()||confirm('В Markdown есть несохранённые изменения. Закрыть без сохранения?'));
setNavigationGuard(canLeave);
const files=filePicker($('#file-name'),$('#file-toggle'),$('#file-options'),file=>{if(!canLeave())return false;go(file);return true;});
function error(message){$('#error').textContent=message;$('#error').hidden=false;}
function relationLinks(relations){return relations.length?relations.map(relation=>`<p><span>${e(relation.type)} → </span>${relation.error?`<span class="missing-reference" title="${e(relation.error)}">${e(relation.label||relation.target)}</span>`:`<a href="${e(relation.targetUrl||('/'+relation.file+'#'+encodeURIComponent(relation.target)))}">${e(relation.label||relation.target)}</a>`}</p>`).join(''):'<p class="contents-note">Нет связей.</p>';}
function selectCard(id,scroll=false){
 const entry=displayedCards.find(card=>card.id===id);
 selectedId=entry?.id;
 const choices=$('#map-card-options').querySelectorAll('[data-map-card]');
 for(const button of choices)button.setAttribute('aria-pressed',String(button.dataset.mapCard===selectedId));
 for(const item of documentView.querySelectorAll('[data-card-id]'))item.classList.toggle('is-active',item.dataset.cardId===selectedId);
 $('#inspector').hidden=!displayedCards.length||view==='map'&&!entry;
 $('#selection-empty').hidden=!!entry;$('#card-view').hidden=!entry;
 if(!entry){$('#card-priority').replaceChildren();$('#card-priority').hidden=true;for(const media of $('#card-body').querySelectorAll('audio,video'))media.pause();$('#card-body').replaceChildren();if(view==='map')clearMapSelection();rememberMap();return;}
 const notes=[...(entry.unit?.important_notes||[]),...importantNotes(entry.properties||[])];
 $('#card-priority').innerHTML=cardNotes(notes);$('#card-priority').hidden=!notes.length;
 $('#card-name').textContent=entry.historical?entry.name:entry.unit?.title||entry.name;
 $('#card-name').hidden=!!entry.unit;
 $('#card-position').textContent=$('#map-card-options').hidden?`${displayedCards.indexOf(entry)+1} / ${displayedCards.length}`:`В этой точке: ${choices.length}`;
 $('#card-position').title=`Строка ${entry.line} в открытом документе`;
 $('#card-source').href=entry.url;$('#card-archive').hidden=!entry.use;
 for(const media of $('#card-body').querySelectorAll('audio,video'))media.pause();
 $('#card-body').innerHTML=entry.use?.error?`<p class="warning">${e(entry.use.error)}</p>`:entry.unit?renderUnit(entry.unit,entry.properties,entry.targetIdentity||entry.identity,{showNotes:false}):entry.properties?.length?propertyList(entry.properties):entry.targetHtml||entry.html;
 $('#outgoing').innerHTML=relationLinks(entry.relations||[]);$('#incoming').innerHTML=relationLinks(entry.incoming||[]);
 highlightStatuses($('#card-body'));
 hydrate($('#inspector'));
 loadConversations($('#inspector'));
 rememberMap();
 if(scroll)documentView.querySelector(`[data-card-id="${entry.id}"]`)?.scrollIntoView({block:'nearest'});
}
function draw(data,preview=false){
 if(view==='map')restoringMap=true;
 displayedCards=data.cards;
 for(const media of documentView.querySelectorAll('audio,video'))media.pause();
 documentView.innerHTML=data.html;
 for(const entry of displayedCards){
  if(!entry.use)continue;
  const item=documentView.querySelector(`[data-card-id="${entry.id}"]`);
  if(!item)continue;
  const embed=document.createElement('div');embed.className='use-presentation rental-markdown';
  embed.innerHTML=entry.use.error?`<p class="warning">${e(entry.use.error)}</p>`:entry.targetHtml||entry.unit?.body_html||entry.html;
  if(!entry.unit&&!entry.targetHtml&&!entry.use.error)embed.textContent='Предпросмотр ссылки появится после сохранения.';
  const heading=item.querySelector(':scope > p');
  if(heading)heading.after(embed);else item.append(embed);
 }
 $('#document-title').textContent=data.title;
 const isConversation=data.kind==='messages';
 document.body.dataset.documentKind=isConversation?'messages':'document';
 $('#open-zones').disabled=isConversation;$('#open-zones').hidden=isConversation;
 $('#render-tab').textContent=isConversation?'Переписка':'Документ';
 $('#search').placeholder=isConversation?'Найти в переписке…':'Найти в документе…';$('#search').setAttribute('aria-label',isConversation?'Найти в переписке':'Найти в документе');
 if(isConversation&&view==='map')mode('render',{redraw:false});
 if(isConversation&&conversationFile!==baseline?.file){conversationFile=baseline?.file;if(!location.hash)requestAnimationFrame(()=>{const timeline=documentView.querySelector('.message-timeline');if(timeline)timeline.scrollTop=timeline.scrollHeight;});}
 if(!isConversation)conversationFile=undefined;
 highlightStatuses(documentView);
 hydrate(documentView);
 const savedMap=readMapView(location.hash),hash=savedMap?.card||decodeURIComponent(location.hash.slice(1));
 const fromHash=displayedCards.find(card=>card.unit?.id===hash||card.unit?.all_listing_ids.includes(hash)||card.id===hash||card.targetIdentity===hash||card.identity===hash);
 selectCard(fromHash?.id||selectedId||(view==='map'?undefined:displayedCards[0]?.id),!!fromHash&&!preview);
 if(view==='map')void drawMap();
 find();
}
async function refresh(force=false){
 if(loading||saving)return;
 loading=true;$('#refresh').disabled=true;startProgress();
 const sequence=navigation,file=new URL(location.href).searchParams.get('file')||'index.md';
 try{
  const next=await loadDocument(file);
  if(sequence!==navigation)return;
  snapshot=next;
  files.update(next.files,file);
  if(!baseline||baseline.file!==file||!dirty()){
   baseline={file,source:next.source,version:next.sourceRevision};editor.value=next.source;
   if(renderedRevision!==next.revision||force){updateProgress({phase:'render',detail:file});await new Promise(resolve=>setTimeout(resolve,0));if(sequence!==navigation)return;draw(next);renderedRevision=next.revision;}
   $('#save-status').textContent=next.readOnly?'Только чтение':'Ctrl/Cmd+S — сохранить';
  }else if(baseline.version!==next.sourceRevision){$('#save-status').textContent='Файл изменён извне. Черновик сохранён; запись проверит версию.';}
  editor.readOnly=next.readOnly;$('#save-document').disabled=next.readOnly;
  $('#warnings').innerHTML=next.warnings.map(warning=>`<p class="warning">${e(warning)}</p>`).join('');
  $('#error').hidden=true;$('#freshness').textContent=`Проверено ${new Date().toLocaleTimeString('ru-RU',{hour:'2-digit',minute:'2-digit'})}`;
  document.title=`${next.title} · Квартиры`;
 }catch(reason){if(sequence===navigation)error(reason.message);}
 finally{loading=false;$('#refresh').disabled=false;stopProgress();if(sequence!==navigation)void refresh(true);}
}
function go(file,hash='',replace=false){
 if(view==='map'){stopMap();rememberMap();}
 navigation++;selectedId=undefined;baseline=undefined;renderedRevision='';$('#map-card-options').hidden=true;
 const url=new URL(location.href);url.searchParams.set('file',file);url.hash=hash;
 history[replace?'replaceState':'pushState'](null,'',url);mode(defaultView(file,url.hash),{redraw:false});void refresh(true);
}
window.addEventListener('rentals-navigate',event=>go(event.detail.file,event.detail.hash));
window.addEventListener('rentals-storage',()=>go(new URL(location.href).searchParams.get('file')||'index.md','',true));
window.addEventListener('rentals-auth-restored',()=>{void refresh(true);});
window.addEventListener('popstate',()=>{if(canLeave()){navigation++;selectedId=undefined;baseline=undefined;renderedRevision='';const url=new URL(location.href);mode(defaultView(url.searchParams.get('file')||'index.md',url.hash),{redraw:false});void refresh(true);}});
$('#home').onclick=event=>{event.preventDefault();openDocument('index.md');};
function mode(next,{remember=false,redraw=true}={}){
 view=next==='map'&&isMessagesFile(new URL(location.href).searchParams.get('file')||'')?'render':next;document.body.dataset.view=view;
 $('#map-panel').hidden=view!=='map';$('#render-panel').hidden=view!=='render';$('#markdown-panel').hidden=view!=='markdown';
 $('#open-zones').setAttribute('aria-pressed',String(view==='map'));$('#render-tab').setAttribute('aria-pressed',String(view==='render'));$('#markdown-tab').setAttribute('aria-pressed',String(view==='markdown'));
 $('#map-card-options').hidden=true;
 if(view!=='render')for(const media of documentView.querySelectorAll('audio,video'))media.pause();
 if(remember){const url=new URL(location.href);if(view!=='map')url.hash=view===defaultView(baseline?.file||'index.md')?'':`view=${view}`;history.replaceState(null,'',url);}
 if(!redraw)return;
 if(view==='render'&&dirty())preview();
 selectCard(selectedId);
 if(view==='map')void drawMap();
}
function selectMapUnits(units){
 const entries=units.map(unit=>displayedCards.find(card=>card.unit?.id===unit.id)).filter(Boolean);
 $('#map-card-options').innerHTML=entries.length>1?entries.map(entry=>mapCardOption(entry.unit,entry.id)).join(''):'';
 $('#map-card-options').hidden=entries.length<2;
 selectCard(entries[0]?.id);
}
function rememberMap(){
 if(view!=='map'||restoringMap||!baseline||baseline.file!==(new URL(location.href).searchParams.get('file')||'index.md'))return;
 const camera=mapView();if(!camera)return;
 const entry=displayedCards.find(card=>card.id===selectedId),url=new URL(location.href);
 url.hash=mapViewHash({...camera,card:entry?.unit?.id});history.replaceState(null,'',url);
}
window.addEventListener('rentals-map-view',rememberMap);
async function drawMap(){
 if(!snapshot||!baseline)return;
 const sequence=navigation;restoringMap=true;
 try{await showMap({units:[...new Map(snapshot.units.map(unit=>[unit.id,unit])).values()],context:baseline.file,mapZones:readMapZones(editor.value,baseline.file),selectedUnitId:displayedCards.find(card=>card.id===selectedId)?.unit?.id},selectMapUnits,readMapView(location.hash));}
 catch(reason){if(sequence===navigation)error(reason.message);}
 finally{if(sequence===navigation){restoringMap=false;rememberMap();}}
}
$('#map-card-options').onclick=event=>{const target=event.target.closest('[data-map-card]');if(target)selectCard(target.dataset.mapCard);};
$('#close-inspector').onclick=()=>selectCard(undefined);
window.addEventListener('keydown',event=>{if(event.key==='Escape'&&view==='map'&&!document.querySelector('dialog[open]'))selectCard(undefined);});
$('#render-tab').onclick=()=>mode('render',{remember:true});$('#markdown-tab').onclick=()=>mode('markdown',{remember:true});
function preview(){
 if(!baseline)return;
 try{
  const data=previewDocument(baseline.file,editor.value);
  data.cards=data.cards.map(entry=>{const original=snapshot?.cards.find(original=>entry.use&&original.targetFile===entry.targetFile&&original.targetIdentity===entry.targetIdentity);return {...entry,...(original?{unit:original.unit,properties:original.properties,targetHtml:original.targetHtml,incoming:original.incoming,relations:original.relations}:{} )};});
  draw(data,true);$('#save-status').textContent=dirty()?'Есть несохранённые изменения':'Нет изменений';
 }catch(reason){$('#save-status').textContent=reason.message;}
}
let previewTimer;
editor.addEventListener('input',()=>{clearTimeout(previewTimer);previewTimer=setTimeout(preview,300);});
function cursor(){const line=editor.value.slice(0,editor.selectionStart).split('\n').length;const entry=displayedCards.filter(card=>card.line<=line&&card.endLine>=line).at(-1);if(entry)selectCard(entry.id);}
editor.addEventListener('click',cursor);editor.addEventListener('keyup',cursor);
async function save(){
 if(!baseline||saving||editor.readOnly)return;
 saving=true;$('#save-document').disabled=true;clearTimeout(previewTimer);
 try{
  const source=editor.value;
  await saveDocument(baseline.file,source,baseline.version);
  baseline={...baseline,source};renderedRevision='';$('#save-status').textContent='Сохранено';
 }catch(reason){$('#save-status').textContent=reason.status===412?'Файл изменён извне. Черновик остаётся в редакторе. Скопируйте его перед повторным открытием.':reason.message;}
 finally{saving=false;$('#save-document').disabled=editor.readOnly;void refresh(true);}
}
$('#save-document').onclick=save;editor.addEventListener('keydown',event=>{if((event.ctrlKey||event.metaKey)&&event.key==='s'){event.preventDefault();void save();}});
window.addEventListener('beforeunload',event=>{if(dirty()){event.preventDefault();event.returnValue='';}});
for(const type of ['pointerover','focusin','click'])documentView.addEventListener(type,event=>{
 const entry=event.target.closest?.('[data-card-id]');
 if(entry&&documentView.contains(entry)&&entry.dataset.cardId!==selectedId)selectCard(entry.dataset.cardId);
});
documentView.addEventListener('keydown',event=>{if(!['ArrowDown','ArrowUp'].includes(event.key))return;const position=displayedCards.findIndex(card=>card.id===selectedId)+(event.key==='ArrowDown'?1:-1);if(displayedCards[position]){event.preventDefault();selectCard(displayedCards[position].id,true);documentView.querySelector(`[data-card-id="${displayedCards[position].id}"]`)?.focus();}});
function find(){const query=$('#search').value.trim().toLocaleLowerCase('ru');let count=0;for(const item of documentView.querySelectorAll('[data-card-id],.message-entry')){const match=!!query&&item.textContent.toLocaleLowerCase('ru').includes(query);item.classList.toggle('search-match',match);if(match)count++;}$('#search-count').textContent=query?`${count} совпадений`:'';}
$('#search').oninput=find;$('#search').onkeydown=event=>{if(event.key==='Enter')documentView.querySelector('.search-match')?.scrollIntoView({block:'center'});};
$('#refresh').onclick=()=>void refresh(true);
document.addEventListener('visibilitychange',()=>{if(!document.hidden)void refresh();});
setInterval(()=>{if(!document.hidden)void refresh();},30000);
$('#open-zones').onclick=()=>mode('map',{remember:true});
let galleryUnit,photoIndex=0;
function showPhoto(index){
 const photos=galleryUnit.photos;photoIndex=(index+photos.length)%photos.length;
 const photo=photos[photoIndex],image=$('#gallery-image');
 if(image.dataset.resource!==photo.url)image.removeAttribute('src');
 image.dataset.resource=photo.url;image.alt=`${galleryUnit.title} — фото ${photoIndex+1}`;
 $('#gallery-count').textContent=`${photoIndex+1} / ${photos.length}`;hydrate($('#gallery'));
}
function openGallery(id,index=0){galleryUnit=snapshot?.units.find(unit=>unit.id===id);if(!galleryUnit?.photos.length)return;$('#gallery-title').textContent=galleryUnit.title;$('#gallery-strip').innerHTML=galleryUnit.photos.map((photo,index)=>`<button data-photo="${index}"><img data-resource="${e(photo.url)}" loading="lazy" alt="Фото ${index+1}"></button>`).join('');if(!$('#gallery').open)$('#gallery').showModal();showPhoto(index);}
document.body.addEventListener('click',event=>{const target=event.target.closest?.('[data-gallery]');if(target)openGallery(target.dataset.gallery,Number(target.dataset.index));});
function loadConversations(container){
 for(const panel of container.querySelectorAll('.linked-conversation')){
  if(panel.dataset.loaded||panel.dataset.loading)continue;
  panel.dataset.loading='true';const content=panel.querySelector('.conversation-content');
  void readWorkspaceFile(panel.dataset.conversationFile).then(async resource=>{
   const html=renderMessagesFile(await resource.blob.text(),panel.dataset.conversationFile,true);
   if(!panel.isConnected)return;content.innerHTML=html;content.setAttribute('aria-busy','false');panel.dataset.loaded='true';hydrate(content);
   requestAnimationFrame(()=>{const timeline=content.querySelector('.message-timeline');if(timeline)timeline.scrollTop=timeline.scrollHeight;});
  },reason=>{if(panel.isConnected)content.textContent=`Не удалось открыть переписку: ${reason.message}`;}).catch(reason=>{if(panel.isConnected)content.textContent=`Не удалось прочитать переписку: ${reason.message}`;}).finally(()=>{delete panel.dataset.loading;if(content.isConnected)content.setAttribute('aria-busy','false');});
 }
}
$('#gallery-strip').onclick=event=>{const target=event.target.closest('[data-photo]');if(target)showPhoto(Number(target.dataset.photo));};
$('#close-gallery').onclick=()=>$('#gallery').close();$('#previous-photo').onclick=()=>showPhoto(photoIndex-1);$('#next-photo').onclick=()=>showPhoto(photoIndex+1);
mode(defaultView(new URL(location.href).searchParams.get('file')||'index.md',location.hash),{redraw:false});
void refresh();
