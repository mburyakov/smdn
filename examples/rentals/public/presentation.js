import {escapeHTML as e,renderMarkdown} from './markdown.js';
import {importantNotes} from '../profile.ts';
import {mapColor,mapColorText} from '../map-style.ts';
import {objectStatusColor} from '../statuses.ts';
const statusLabels={awaiting_reply:'Ждём ответа',needs_reply:'Нужно ответить',viewed:'Был просмотр',viewing_scheduled:'Назначен просмотр',rented:'Неактуально',not_interested:'Неинтересно',short_term:'Краткосрочное'};
const safeURL=url=>{try{const u=new URL(url,location.origin);return ['http:','https:'].includes(u.protocol)?u.href:'#';}catch{return '#';}};
const money=(price,currency)=>price!=null?new Intl.NumberFormat('ru-RU',{...(currency?{style:'currency',currency}:{}),maximumFractionDigits:0}).format(price):'';
const beds=n=>/^(?:0|studio|студия)$/i.test(String(n))?'Студия':`${n} ${Number(n)===1?'спальня':Number(n)>=2&&Number(n)<=4?'спальни':'спален'}`;
const values=(unit,key)=>[...new Set(unit.listings.map(l=>l[key]).filter(x=>x!=null))];
export const priceText=unit=>{const currencies=values(unit,'currency'),prefix=unit.listings.some(l=>l.pricing?.kind==='from')?'от ':'';if(currencies.length>1)return prefix+[...new Set(unit.listings.filter(l=>l.price!=null).map(l=>money(l.price,l.currency)))].join(' / ');const prices=values(unit,'price').sort((a,b)=>a-b),currency=currencies[0];return prefix+(prices.length>1?`${money(prices[0],currency)} – ${money(prices.at(-1),currency)}`:money(prices[0],currency));};
const bedText=unit=>values(unit,'bedrooms').map(beds).join(' / ')||'Квартира';
export function cardNotes(notes=[]){
 const unique=[...new Map(notes.filter(note=>note.text?.trim()).map(note=>[note.text.trim(),note])).values()];
 return unique.length?`<section class="card-notes" aria-label="Комментарии">${unique.map(note=>note.markdown?renderMarkdown(note.text):`<p>${e(note.text)}</p>`).join('')}</section>`:'';
}
export function mapCardOption(unit,id){
 const primary=(unit.publications||unit.listings).find(p=>p.id===unit.primary_listing_id);
 const price=primary?.price!=null?priceText({listings:[primary]}):priceText(unit);
 return `<button type="button" class="map-card-option" data-map-card="${e(id)}" aria-pressed="false" title="${e(unit.title)}"><strong>${e(price||'Цена не указана')}</strong><span>${e(primary?.seller||'Контакт не указан')}</span></button>`;
}
export function mapPriceList(units){
 return `<span class="map-price${units.length>1?' map-price-list':''}">${units.map(unit=>{
  const primary=(unit.publications||unit.listings).find(p=>p.id===unit.primary_listing_id);
  const price=primary?.price!=null?priceText({listings:[primary]}):priceText(unit),contact=primary?.seller||'Контакт не указан';
  return `<span class="map-price-row" style="--price-row-color:${e(mapColor(unit.map_color)||'#64748b')}"><strong>${e(price||'Цена не указана')}</strong><small title="${e(contact)}">${e(contact)}</small></span>`;
 }).join('')}</span>`;
}
const mapURL=coords=>`https://www.google.com/maps/search/?api=1&query=${coords.latitude},${coords.longitude}`;
const coordsText=coords=>`${Number(coords.latitude).toFixed(6)}, ${Number(coords.longitude).toFixed(6)}`;
const highlight=(text,color,classes='')=>`<span class="${classes}${color?' status-highlight':''}"${color?` style="--status-color:${e(color)};--status-ink:${mapColorText(color)}"`:''}>${e(text)}</span>`;
export function highlightStatuses(root){
 for(const element of root.querySelectorAll('[data-property="object-status"]')){
  const color=objectStatusColor(element.textContent);
  element.classList.toggle('status-highlight',!!color);
  if(color){element.style.setProperty('--status-color',color);element.style.setProperty('--status-ink',mapColorText(color));}else{element.style.removeProperty('--status-color');element.style.removeProperty('--status-ink');}
 }
}
export function publicationMeta(unit,preferredId=unit.primary_listing_id,{compact=false}={}){
 const all=unit.publications||unit.listings;
 const publications=[all.find(p=>p.id===preferredId)||all[0]].filter(Boolean);
 const others=all.filter(p=>p!==publications[0]);
 const link=p=>{const id=p.display_id||(!p.id?.startsWith('publication-')?p.id:'')||'',label=[p.source,id].filter(Boolean).join(' · '),url=p.url?safeURL(p.url):'#';return url==='#'?`<span>${e(label)}</span>`:`<a class="publication-link" href="${e(url)}" target="_blank" rel="noreferrer" title="Открыть объявление ${e(label)}">${compact?'':'Объявление · '}${e(label)} ↗</a>`;};
 const links=publications.map(link).join('');
 const more=others.length?`<details class="other-sources"><summary>Ещё объявлений: ${others.length}</summary><nav class="publication-links">${others.map(link).join('')}</nav></details>`:'';
 const date=unit.published_at,known=date&&Number.isFinite(Date.parse(date)),hasTime=known&&date.includes('T');
 const label=known?new Intl.DateTimeFormat('ru-RU',{day:'2-digit',month:'2-digit',year:'numeric',...(hasTime?{hour:'2-digit',minute:'2-digit',timeZoneName:'short',timeZone:unit.time_zone}:{timeZone:'UTC'})}).format(new Date(date)):'';
 return `<div class="publication-meta"><nav class="publication-links" aria-label="Объявления в источниках">${links}</nav>${more}<small class="appearance-date">Первое объявление: ${known?`<time datetime="${e(date)}" title="Самая ранняя известная дата публикации среди всех объявлений этой квартиры">${e(label)}</time>`:'дата неизвестна'}</small></div>`;
}
const previewLocation=unit=>unit.location_certainty==='confirmed'?({entrance:'Подъезд подтверждён',building:'Дом подтверждён',complex:'Комплекс подтверждён',street:'Известна только улица',area:'Известен только район'}[unit.location_precision]||'Место подтверждено'):({unverified:'Место не подтверждено',approximate:'Метка приблизительная',conflicting:'Метки противоречат друг другу',fake:'Расположение неизвестно · фиктивная точка',unknown:'Расположение неизвестно'}[unit.location_certainty]||unit.map_note||'Место не подтверждено');
function cardSummary(unit,preferredId=unit.primary_listing_id,price=priceText(unit)){
 const lead=unit.listings.find(l=>l.id===unit.primary_listing_id)||unit.listings[0],features=lead?.features||{},photos=unit.photos||[];
 const facts=[bedText(unit),features['Property area']&&!/^0\s/.test(features['Property area'])?features['Property area']:'',features.Floor?`Этаж: ${features.Floor}`:''].filter(Boolean);
 const undecided=!unit.status||unit.status.value==='none',precise=unit.location_certainty==='confirmed'&&!['area','street'].includes(unit.location_precision);
 return `<header class="card-summary">
  <div class="card-summary-heading">
   ${photos.length?`<button type="button" class="card-summary-photo" data-gallery="${e(unit.id)}" data-index="0" aria-label="Открыть фотографии: ${e(unit.title)}"><img data-resource="${e(photos[0].url)}" alt="${e(unit.title)}" loading="lazy"><span>${photos.length} фото</span></button>`:''}
   <div class="card-summary-main"><strong class="card-summary-price">${e(price||'Цена не указана')}</strong><h3>${e(unit.title)}</h3></div>
  </div>
  <p class="card-summary-facts">${facts.map(e).join(' · ')}</p>
  <div class="card-summary-status">${highlight(unit.status_text||'Без решения',undecided?undefined:mapColor(unit.map_color),'card-summary-state'+(undecided?' is-undecided':''))}<span class="card-summary-location${precise?' is-confirmed':''}" title="${e(unit.map_note||'')}">${e(previewLocation(unit))}</span></div>
  ${publicationMeta(unit,preferredId,{compact:true})}
 </header>`;
}
export function mapPreview(unit){
 return `<article class="map-preview">${cardSummary(unit)}${cardNotes(unit.important_notes)}<button type="button" class="map-preview-open" data-map-open="${e(unit.id)}">Открыть карточку →</button></article>`;
}
function complexHeading(unit){const info=unit.complex_info,lead=unit.listings.find(l=>l.id===unit.primary_listing_id)||unit.listings[0],c=unit.coordinates;return `<header class="location"><div><p class="eyebrow">ЛОКАЦИЯ / КОМПЛЕКС</p><h2>${e(unit.title)}</h2>${info?`<p>${e(info.description)}</p><small>${e(info.construction)}</small>`:''}${lead.location&&lead.location!==unit.complex?`<p>${e(lead.location)}</p>`:''}${c?`<small>${e(coordsText(c))}</small>`:''}</div>${c?`<div class="location-map">${unit.map_image?`<a href="${e(unit.map_image)}" target="_blank" title="Открыть карту крупно"><img data-resource="${e(unit.map_image)}" loading="lazy" alt="Карта: ${e(unit.complex)}"></a>`:''}<a href="${e(mapURL(c))}" target="_blank" rel="noreferrer">Открыть на карте ↗</a></div>`:''}</header>`;}
function photos(unit){const all=unit.photos;if(!all.length)return '<div class="no-photo">Фотографий в архиве нет</div>';return `<button class="hero-photo" data-gallery="${e(unit.id)}" data-index="0" aria-label="Открыть все ${all.length} фото"><img data-resource="${e(all[0].url)}" loading="lazy" alt="${e(unit.title)} — фото 1"><span class="photo-count">${all.length} фото · Смотреть</span></button><div class="thumbnails">${all.slice(1,5).map((p,i)=>`<button data-gallery="${e(unit.id)}" data-index="${i+1}" aria-label="Фото ${i+2} из ${all.length}"><img data-resource="${e(p.url)}" loading="lazy" alt="${e(unit.title)} — фото ${i+2}">${i===3&&all.length>5?`<span class="more">+${all.length-5}</span>`:''}</button>`).join('')}</div>`;}
function featureList(lead){const f=lead.features,items=[];if(f['Property area']&&!/^0\s/.test(f['Property area']))items.push(f['Property area']);if(f.Floor)items.push(`Этаж: ${f.Floor}`);if(f.Bathrooms)items.push(`Санузлов: ${f.Bathrooms}`);if(lead.availability?.available_from_text)items.push(lead.availability.available_from_text);return items.map(x=>`<span class="feature">${e(x)}</span>`).join('');}
const translationURL=text=>'https://translate.google.com/?sl=auto&tl=ru&text='+encodeURIComponent(text)+'&op=translate';
function negotiationHTML(n){if(!n)return '';const fields=[['Агент / владелец',n.seller],['Мы',n.user],['Итог',n.conclusion]].filter(([,text])=>text);return fields.length?`<div class="negotiation">${fields.map(([label,text])=>`<p><strong>${e(label)}:</strong> ${e(text)}</p>`).join('')}</div>`:'';}
function chatLinksHTML(unit){const links=unit.chat_links||[];return links.length?`<nav class="chat-links" aria-label="Чаты по квартире">${links.map(c=>`<a href="${e(safeURL(c.url))}" target="_blank" rel="noreferrer" class="chat-link ${e(c.channel)}">Открыть ${c.channel==='bazaraki'?'чат Bazaraki':'WhatsApp'} · ${e(c.contact)} ↗</a>`).join('')}</nav>`:'';}
function communicationHTML(unit){const review=unit.communication_review;if(!review?.chats?.length)return '';return `<details class="conversation" data-detail="whatsapp-${e(unit.id)}"><summary>Переписка · оригиналы и перевод</summary>${review.chats.map(c=>`<h4>${e(c.contact)}${c.channel==='bazaraki'?' · Bazaraki':' · WhatsApp'}</h4>${c.association_certainty==='probable'?'<p class="contents-note">Связь чата с объявлением предположительная.</p>':''}${(c.messages||[]).map(m=>`<div class="message"><small>${e(m.header)} · ${m.from_me?'Мы':'Собеседник'}</small><p>${e(m.text)}</p><a href="${e(translationURL(m.text))}" target="_blank" rel="noreferrer">Перевести на русский ↗</a></div>`).join('')}`).join('')}</details>`;}
function publicationsHTML(unit){const publications=unit.publications||unit.listings;
 return `<div class="sources">${publications.map(p=>{const status=p.advertised_status==='rented'?'Сдано по данным источника':p.advertised_status==='inactive'?'Объявление снято':p.status_text||'';return `<div class="source-row"><a href="${e(safeURL(p.url))}" target="_blank" rel="noreferrer">${e(p.source)}${p.display_id?' · '+e(p.display_id):''} ↗</a><span>${e(money(p.price,p.currency))}${p.seller?' · '+e(p.seller):''}</span>${status?`<span class="publication-status ${p.advertised_status==='rented'?'rented':''}">${e(status)}</span>`:''}${p.available_from_text?`<span>Доступность в объявлении: ${e(p.available_from_text)}</span>`:''}<a href="${e(p.record_url)}" target="_blank">Архив и исследование ↗</a></div>`;}).join('')}${publications.length>1?'<span>Публикации одной квартиры. Условия и доступность указаны по каждому источнику.</span>':''}</div>`;
}
const propertyLabels={price:'Цена','object-status':'Решение',status:'Объявление',source:'Источник',url:'Ссылка на объявление','published-at':'Опубликовано','checked-at':'Проверено',bedrooms:'Спальни',floor:'Этаж',area:'Площадь',bathrooms:'Санузлы',address:'Адрес',building:'Здание',location:'Метка источника','location-status':'Точность исходной метки','object-location':'Принятая локация','object-location-precision':'Точность принятой локации','object-fake-location':'Фиктивная позиция',duplicate:'Основная карточка',seller:'Продавец','available-from':'Доступно с',pets:'Животные',parking:'Парковка',furnishing:'Мебель','object-viewing-at':'Просмотр','object-viewed':'Просмотр состоялся',verdict:'Краткий вывод','next-action':'Дальнейшее действие'};
const propertyOrder=['price','object-status','status','source','url','published-at','bedrooms','floor','area','bathrooms','object-viewing-at','available-from','address','building','object-location','object-location-precision','location','location-status','checked-at'];
export function propertyList(rows=[]){
 const rank=name=>{const index=propertyOrder.indexOf(name);return index<0?propertyOrder.length:index;};
 return `<dl class="inspector-properties">${rows.filter(row=>row.name!=='source').map((row,index)=>({...row,index})).sort((a,b)=>rank(a.name)-rank(b.name)||a.index-b.index).map(row=>{
  let href=row.url;
  if(href?.startsWith('geo:'))href='https://www.google.com/maps/search/?api=1&query='+encodeURIComponent(href.slice(4));
  const internal=href?.startsWith('/'),external=href&&/^https?:/i.test(href);
  const color=row.name==='object-status'?objectStatusColor(row.value):undefined;
  const value=color?highlight(row.value,color):internal||external?`<a href="${e(href)}"${external?' target="_blank" rel="noreferrer"':''}>${e(row.value)}${external?' ↗':''}</a>`:e(row.value);
  return `<dt title="${e(row.name)}">${e(propertyLabels[row.name]||row.name)}${row.scope==='comments'?'<small>из заметок</small>':''}</dt><dd data-field="${e(row.name)}">${value}${row.note?`<small class="property-note">${e(row.note)}</small>`:''}</dd>`;
 }).join('')}</dl>`;
}
function conversationFiles(unit){
 const files=unit.message_files||[];
 return files.length?`<section class="conversation-files"><h4>Переписки</h4>${files.map(chat=>`<section class="linked-conversation" data-conversation-file="${e(chat.file)}" aria-label="${e(chat.label)}"><div class="conversation-content" aria-busy="true"><p class="conversation-loading">Загрузка переписки…</p></div><p class="conversation-open"><a href="/${chat.file.split('/').map(encodeURIComponent).join('/')}" target="_blank" rel="noopener noreferrer">Открыть отдельно ↗</a></p></section>`).join('')}</section>`:'';
}
export function card(unit,properties=[],selectedId=unit.primary_listing_id){if(unit.format==='markdown'){
 const selected=(unit.publications||unit.listings).find(p=>p.id===selectedId);
 const shownPrice=selected&&selected.price!=null?priceText({listings:[selected]}):priceText(unit);
 return `<article class="apartment property-card" id="apartment-${e(unit.id)}">${cardSummary(unit,selectedId,shownPrice)}${cardNotes([...(unit.important_notes||[]),...importantNotes(properties)])}${conversationFiles(unit)}${propertyList(properties)}</article>`;
 }const lead=unit.listings.find(l=>l.id===unit.primary_listing_id)||unit.listings[0],summary=lead.summary||lead.notes[0]||lead.description;
 return `<article class="apartment ${unit.antitags.length?'flagged':''}" id="apartment-${e(unit.id)}"><header class="apartment-heading"><div>${publicationMeta(unit)}<h3>${e(bedText(unit))}${!unit.complex?` · ${e(unit.title)}`:''}</h3></div><div class="price">${e(priceText(unit))}<small>в месяц</small></div></header><div class="apartment-body"><div>${photos(unit)}</div><div>${unit.source_inactive?'<div class="status"><strong>Неактуально</strong>Объявление снято или недоступно</div>':''}${unit.status&&!unit.source_inactive?`<div class="status ${e(unit.status.value)}"><strong>${e(statusLabels[unit.status.value]||unit.status.value)}</strong>${e(unit.status.summary||unit.status.reason||'')}</div>`:''}${chatLinksHTML(unit)}${negotiationHTML(unit.viewing_negotiation)}${unit.comments.length?`<div class="comments"><strong>Ваши комментарии</strong>${unit.comments.map(c=>`<p>${e(c)}</p>`).join('')}</div>`:''}${unit.antitags.length?`<div class="antitags">${unit.antitags.map(t=>`<span class="antitag">Антиметка: ${e(t)}</span>`).join('')}</div>`:''}<div class="features">${featureList(lead)}</div><p class="summary">${e(summary)}</p>${!unit.complex&&unit.coordinates?`<a href="${e(mapURL(unit.coordinates))}" target="_blank" rel="noreferrer">Расположение на карте ↗</a>`:''}</div></div>${publicationsHTML(unit)}${communicationHTML(unit)}<details data-detail="${e(unit.id)}"><summary>Описание, условия и результаты исследования</summary><div class="detail-content">${unit.listings.map(l=>`<h4>${e(l.source)} ${e(l.display_id||l.id.replace('facebook-',''))}</h4>${l.location?`<p>${e(l.location)}</p>`:''}<p>${e(l.description)}</p>${l.notes.length?`<ul>${l.notes.map(n=>`<li>${e(n)}</li>`).join('')}</ul>`:''}${l.photo_note?`<p>${e(l.photo_note)}</p>`:''}<dl>${Object.entries(l.features).map(([k,v])=>`<dt>${e(k)}</dt><dd>${e(v)}</dd>`).join('')}</dl>`).join('')}${unit.all_listing_ids.some(id=>!unit.listings.some(l=>l.id===id))?`<p>Другие публикации этой квартиры в архиве: ${unit.all_listing_ids.filter(id=>!unit.listings.some(l=>l.id===id)).map(id=>`<a href="/listings/${e(id)}.md" target="_blank">${e(id)}</a>`).join(', ')}.</p>`:''}</div></details></article>`;
}
