import {showMap} from './map.js';
import {card as renderUnit,publicationMeta} from './presentation.js';
import {loadDocument, saveDocument, previewDocument, hydrate, openDocument, setNavigationGuard} from '../browser.ts';
import {escapeHTML as e} from './markdown.js';
import {filePicker} from './file-picker.js';
import {startProgress,stopProgress,updateProgress} from './loading.js';
const $=selector=>document.querySelector(selector), documentView=$('#document-content'), editor=$('#markdown-editor');
let snapshot, displayedCards=[], selectedId, baseline, loading=false, saving=false, view='render', navigation=0, renderedRevision='';
const dirty=()=>!!baseline&&editor.value!==baseline.source;
const canLeave=()=>!saving&&(!dirty()||confirm('В Markdown есть несохранённые изменения. Закрыть без сохранения?'));
setNavigationGuard(canLeave);
const files=filePicker($('#file-name'),$('#file-toggle'),$('#file-options'),file=>{if(!canLeave())return false;go(file);return true;});
function error(message){$('#error').textContent=message;$('#error').hidden=false;}
function relationLinks(relations){return relations.length?relations.map(relation=>`<p><span>${e(relation.type)} → </span>${relation.error?`<span class="missing-reference" title="${e(relation.error)}">${e(relation.label||relation.target)}</span>`:`<a href="${e(relation.targetUrl||('/'+relation.file+'#'+encodeURIComponent(relation.target)))}">${e(relation.label||relation.target)}</a>`}</p>`).join(''):'<p class="contents-note">Нет связей.</p>';}
function selectCard(id,scroll=false){
 const entry=displayedCards.find(card=>card.id===id);
 selectedId=entry?.id;
 for(const item of documentView.querySelectorAll('[data-card-id]'))item.classList.toggle('is-active',item.dataset.cardId===selectedId);
 $('#selection-empty').hidden=!!entry;$('#card-view').hidden=!entry;
 if(!entry)return;
 $('#card-name').textContent=entry.historical?entry.name:entry.unit?.title||entry.name;
 $('#card-position').textContent=`${displayedCards.indexOf(entry)+1} / ${displayedCards.length} · строка ${entry.line}`;
 $('#card-source').href=entry.url;$('#card-source').hidden=!entry.use;
 $('#card-body').innerHTML=entry.use?.error?`<p class="warning">${e(entry.use.error)}</p>`:entry.unit?renderUnit(entry.unit):entry.targetHtml||entry.html;
 $('#outgoing').innerHTML=relationLinks(entry.relations||[]);$('#incoming').innerHTML=relationLinks(entry.incoming||[]);
 hydrate($('#inspector'));
 if(scroll)documentView.querySelector(`[data-card-id="${entry.id}"]`)?.scrollIntoView({block:'nearest'});
}
function draw(data,preview=false){
 displayedCards=data.cards;
 documentView.innerHTML=data.html;
 for(const entry of displayedCards){
  if(!entry.use)continue;
  const item=documentView.querySelector(`[data-card-id="${entry.id}"]`);
  if(!item)continue;
  const embed=document.createElement('div');embed.className='use-presentation';
  embed.innerHTML=entry.use.error?`<p class="warning">${e(entry.use.error)}</p>`:entry.unit?renderUnit(entry.unit):entry.targetHtml||entry.html;
  if(!entry.unit&&!entry.targetHtml&&!entry.use.error)embed.textContent='Предпросмотр ссылки появится после сохранения.';
  const heading=item.querySelector(':scope > p');
  if(heading)heading.after(embed);else item.append(embed);
 }
 $('#document-title').textContent=data.title;
 const ownUnit=/^listings\/[^/]+\/index\.md$/.test(data.file)?data.cards.find(card=>card.unit)?.unit:undefined;
 $('#document-publications').innerHTML=ownUnit?publicationMeta(ownUnit):'';
 hydrate(documentView);
 const hash=decodeURIComponent(location.hash.slice(1));
 const fromHash=displayedCards.find(card=>card.id===hash||card.targetIdentity===hash||card.identity===hash);
 selectCard(fromHash?.id||selectedId||displayedCards[0]?.id,!!fromHash&&!preview);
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
 navigation++;selectedId=undefined;baseline=undefined;renderedRevision='';
 const url=new URL(location.href);url.searchParams.set('file',file);url.hash=hash;
 history[replace?'replaceState':'pushState'](null,'',url);void refresh(true);
}
window.addEventListener('rentals-navigate',event=>go(event.detail.file,event.detail.hash));
window.addEventListener('rentals-storage',()=>go(new URL(location.href).searchParams.get('file')||'index.md','',true));
window.addEventListener('popstate',()=>{if(canLeave()){navigation++;baseline=undefined;renderedRevision='';void refresh(true);}});
$('#home').onclick=event=>{event.preventDefault();openDocument('index.md');};
function mode(next){
 view=next;$('#render-panel').hidden=view!=='render';$('#markdown-panel').hidden=view!=='markdown';
 $('#render-tab').setAttribute('aria-pressed',String(view==='render'));$('#markdown-tab').setAttribute('aria-pressed',String(view==='markdown'));
 if(view==='render'&&dirty())preview();
}
$('#render-tab').onclick=()=>mode('render');$('#markdown-tab').onclick=()=>mode('markdown');
function preview(){
 if(!baseline)return;
 try{
  const data=previewDocument(baseline.file,editor.value);
  data.cards=data.cards.map(entry=>{const original=snapshot?.cards.find(original=>entry.use&&original.targetFile===entry.targetFile&&original.targetIdentity===entry.targetIdentity);return {...entry,...(original?{unit:original.unit,targetHtml:original.targetHtml,incoming:original.incoming,relations:original.relations}:{} )};});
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
function find(){const query=$('#search').value.trim().toLocaleLowerCase('ru');let count=0;for(const item of documentView.querySelectorAll('[data-card-id]')){const match=!!query&&item.textContent.toLocaleLowerCase('ru').includes(query);item.classList.toggle('search-match',match);if(match)count++;}$('#search-count').textContent=query?`${count} совпадений`:'';}
$('#search').oninput=find;$('#search').onkeydown=event=>{if(event.key==='Enter')documentView.querySelector('.search-match')?.scrollIntoView({block:'center'});};
$('#refresh').onclick=()=>void refresh(true);
document.addEventListener('visibilitychange',()=>{if(!document.hidden)void refresh();});
setInterval(()=>{if(!document.hidden)void refresh();},30000);
$('#open-zones').onclick=()=>{if(snapshot)void showMap({units:[...new Map(snapshot.units.map(unit=>[unit.id,unit])).values()]},openGallery);};
let galleryUnit,photoIndex=0;
function showPhoto(index){const photos=galleryUnit.photos;photoIndex=(index+photos.length)%photos.length;const photo=photos[photoIndex];$('#gallery-image').removeAttribute('src');$('#gallery-image').dataset.resource=photo.url;$('#gallery-image').alt=`${galleryUnit.title} — фото ${photoIndex+1}`;$('#gallery-count').textContent=`${photoIndex+1} / ${photos.length}`;hydrate($('#gallery'));}
function openGallery(id,index=0){galleryUnit=snapshot?.units.find(unit=>unit.id===id);if(!galleryUnit?.photos.length)return;$('#gallery-title').textContent=galleryUnit.title;$('#gallery-strip').innerHTML=galleryUnit.photos.map((photo,index)=>`<button data-photo="${index}"><img data-resource="${e(photo.url)}" loading="lazy" alt="Фото ${index+1}"></button>`).join('');$('#gallery').showModal();showPhoto(index);}
document.body.addEventListener('click',event=>{const target=event.target.closest?.('[data-gallery]');if(target)openGallery(target.dataset.gallery,Number(target.dataset.index));});
$('#gallery-strip').onclick=event=>{const target=event.target.closest('[data-photo]');if(target)showPhoto(Number(target.dataset.photo));};
$('#close-gallery').onclick=()=>$('#gallery').close();$('#previous-photo').onclick=()=>showPhoto(photoIndex-1);$('#next-photo').onclick=()=>showPhoto(photoIndex+1);
void refresh();
