import {compareListingIds} from './listing_sources.mjs';
// Apartment-level state is independent of the availability of individual adverts.
export const STATUS_LABELS = {not_interested:'неинтересно',awaiting_reply:'ждём ответа',needs_reply:'нужно ответить',viewed:'был просмотр',viewing_scheduled:'назначен просмотр',rented:'неактуально'};
export function statusText(apartment) {
  const s=apartment?.status;
  return s ? [STATUS_LABELS[s.value] || s.value,s.summary || s.reason].filter(Boolean).join(': ') : '';
}
export function closedByUser(apartment) {return ['not_interested','rented'].includes(apartment?.status?.value);}
export function reconcileApartments(metadata,registry) {
  const parent=new Map([...metadata.keys()].map(i=>[i,i]));
  const find=i=>{while(parent.get(i)!==i)i=parent.get(i);return i;};
  const union=(i,j)=>{if(parent.has(i)&&parent.has(j))parent.set(find(j),find(i));};
  for(const a of registry.apartments)for(const i of a.listing_ids)union(a.listing_ids[0],i);
  for(const [i,d] of metadata) {
    for(const j of d.likely_duplicates||[])union(i,String(j));
    for(const alias of d.aliases||[])union(i,String(alias.id));
  }
  const groups=new Map();for(const i of metadata.keys()){const key=find(i);if(!groups.has(key))groups.set(key,[]);groups.get(key).push(i);}
  const apartments=[];
  for(const ids of groups.values()) {
    ids.sort(compareListingIds);const previous=registry.apartments.filter(a=>a.listing_ids.some(i=>ids.includes(i)));
    // A newly found repost inherits an existing rejection or closed state.
    previous.sort((a,b)=>Number(closedByUser(b))-Number(closedByUser(a)) || (Date.parse(b.status?.updated_at)||0)-(Date.parse(a.status?.updated_at)||0) || b.listing_ids.length-a.listing_ids.length);
    const current=previous.length?structuredClone(previous[0]):{id:ids[0]};current.listing_ids=ids;
    const combined=[...new Set(previous.flatMap(a=>a.user_comments||[]))];if(combined.length)current.user_comments=combined;
    const history=previous.flatMap(a=>[...(a.status_history||[]),...(a!==previous[0]&&a.status?[{event:'duplicate_apartments_merged',status:a.status}]:[])]);
    if(history.length)current.status_history=history;
    apartments.push(current);
  }
  return {...registry,apartments:apartments.sort((a,b)=>compareListingIds(a.id,b.id))};
}
export function priceAntitag(tag) {return /цена выше/i.test(tag);}
export function geographyAntitag(tag) {
  if (priceAntitag(tag)) return false;
  if (/Анаваргос|Агиос|Пафос|Paphos Town Center|Pafos Park|геолокация|Universal|Хлорака|Муталлос|Героскипу|Кония|Тремитуса|Полис|Пейя|Като-Акурдалия|Тала|Old Town|Aphrodite Hills|Куклия|Киссонерга/i.test(tag)) return true;
  if (/гипсокартон|подвесной потолок|студи|газовая плита|пол мозаико|этаж|ground floor|таунхаус|дубликат|доступность|одинарные ст[её]кла|тесн|запах|курят в квартире|аренда на \d+ месяцев|окна на дорогу|рядом заправка|сырост|высол|штукатур|мебел|стройк|строительн|гипсовая пыль/i.test(tag)) return false;
  throw new Error(`Не определена категория антиметки: ${tag}`);
}
export function exclusionStatistics(metadata,registry) {
  const categories=[['geography','Геолокация'],['price','Цена выше €2000'],['ground_floor','Ground floor'],['rejected_before_viewing','Неинтересно без просмотра'],['rejected_after_viewing','Неинтересно после просмотра'],['rented','Неактуально'],['studio','Студия'],['other','Другие причины']];
  const rows=categories.map(([key,label])=>({key,label,count:0,reasons:{},apartments:[]}));
  let remaining=0;
  for (const a of registry.apartments) {
    const ds=a.listing_ids.map(i=>metadata.get(i)).filter(Boolean);
    const live=ds.filter(d=>!['inactive','hard_filter'].includes(d.screening?.level));
    const allReasons=ds.map(d=>d.screening?.reason || '').join('; ');
    const tags=ds.flatMap(d=>d.screening?.antitags || []);
    let key=null,reason=null;
    if (tags.some(geographyAntitag) || ds.some(d=>d.screening?.level==='hard_filter'&&/локаци/i.test(d.screening?.reason||''))) key='geography';
    else if ((live.length?live:ds).every(d=>Number(d.price)>2000)) key='price';
    else if (ds.some(d=>['hard_filter','inactive'].includes(d.screening?.level)&&/ground floor/i.test(d.screening?.reason||''))) key='ground_floor';
    else if (a.status?.value==='not_interested') {
      key=a.status.viewed===true?'rejected_after_viewing':'rejected_before_viewing';
      reason=a.status.reason || 'Причина не указана';
    } else if (a.status?.value==='rented') key='rented';
    else if (/студия/i.test(allReasons)) key='studio';
    else if (!live.length) key=ds.some(d=>d.screening?.level==='inactive')?'rented':'other';
    if (!key) {remaining++;continue;}
    const row=rows.find(r=>r.key===key);row.count++;row.apartments.push(a.id);
    if(reason)row.reasons[reason]=(row.reasons[reason]||0)+1;
  }
  const result={created_at:new Date().toISOString(),scope:'Все архивные ID; объединены только установленные дубликаты. Вероятные совпадения не объединены.',unit:'apartments',total_listings:metadata.size,total_apartments:registry.apartments.length,remaining,excluded:registry.apartments.length-remaining,categories:rows,priority:categories.map(x=>x[0]),notes:['Каждая квартира учтена один раз по первой подходящей причине в порядке приоритета.','Геолокация включает объекты вне зон интереса и географический отсев. Возможное, но неподтверждённое попадание в зоны учитывается отдельно как сомнительное.','Сдано и неактуально — единая категория. Если есть активный дубликат, квартира остаётся актуальной.']};
  return result;
}
export function statisticsMarkdown(s) {
  return `В архиве ${s.total_listings} объявлений / ${s.total_apartments} квартир по установленным дубликатам. В основных разделах: ${s.remaining}; отсечено от них: ${s.excluded}.\n\n| Причина в порядке приоритета | Квартир |\n| --- | ---: |\n${s.categories.map(r=>`| ${r.label} | ${r.count} |`+(Object.keys(r.reasons).length?'\n'+Object.entries(r.reasons).map(([reason,n])=>`| ↳ ${reason} | ${n} |`).join('\n'):'' )).join('\n')}\n\n${s.notes.join(' ')}\n`;
}
