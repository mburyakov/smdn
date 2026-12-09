import {catalogueSection} from './interest_zones.mjs';
import {isMovingDoors,movingDoorsEligible,availabilityWindow} from './movingdoors.mjs';
import fs from 'node:fs/promises';
import path from 'node:path';
import {commentsFromWorkingIndex,mergeComments} from './working_comments.mjs';
import {listingIdFromLine,isListingId,sourceLabel,displayListingId} from './listing_sources.mjs';
import {closedByUser,statusText,exclusionStatistics,geographyAntitag,priceAntitag} from './apartment_model.mjs';
import {chatLinks,knownWhatsAppContacts} from './chat_links.mjs';

const optionalJSON=async(file,fallback)=>{try{return JSON.parse(await fs.readFile(file,'utf8'));}catch(e){if(e.code==='ENOENT')return fallback;throw e;}};
export function workingRows(text) {
  const rows=[];let started=false,section=null;
  for(const line of text.split('\n')) {
    if(/^# Текущая рабочая выборка/.test(line)){started=true;continue;}
    if(!started)continue;
    if(/^## /.test(line)) {
      section=/^## MovingDoors/.test(line)?'movingdoors':/Вне зон|С антиметками/.test(line)?'flagged':/сомнительно|неизвестно/.test(line)?'unknown':/^## Зона 3/.test(line)?'zone3':/^## Зона 2/.test(line)?'zone2':/^## Зона 1/.test(line)?'zone1':/после Apostolou/.test(line)?'after':/до Apostolou/.test(line)?'before':null;
      continue;
    }
    const id=listingIdFromLine(line);
    if(section&&isListingId(id)&&/^\s*- /.test(line))rows.push({id,section,line});
  }
  return rows;
}
export async function revision(archiveRoot,workFile) {
  const entries=(await fs.readdir(archiveRoot,{withFileTypes:true})).filter(e=>e.isDirectory()&&isListingId(e.name));
  const files=[workFile,...['apartments.json','complex_locations.json','catalogue/editorial-notes.json','catalogue/photo_inventory.json','interest-zones/zones.geojson'].map(x=>path.join(archiveRoot,x)),...entries.flatMap(e=>['metadata.json','images'].map(name=>path.join(archiveRoot,e.name,name)))];
  const stamps=await Promise.all(files.map(async file=>{try{const s=await fs.stat(file);return [file,s.mtimeMs,s.size];}catch(e){if(e.code==='ENOENT')return [file,null];throw e;}}));
  return JSON.stringify([availabilityWindow().today,stamps]);
}
function apostolouPavlouSide(coordinates,roadGeometry) {
  const latitude=coordinates?.latitude, longitude=coordinates?.longitude;
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return 'unknown';
  // Реальная геометрия B20, включая изгиб к гавани. На развилках усредняем
  // пересечения параллели с полосами дороги; за концами используем меридиан конца.
  const crossings=[];
  const points=roadGeometry.ways.flatMap(x=>x.coordinates);
  for (const way of roadGeometry.ways) {
    for (let i=1;i<way.coordinates.length;i++) {
      const [a,b]=[way.coordinates[i-1],way.coordinates[i]];
      if (a[0]===b[0] || latitude<Math.min(a[0],b[0]) || latitude>Math.max(a[0],b[0])) continue;
      crossings.push(a[1]+(b[1]-a[1])*(latitude-a[0])/(b[0]-a[0]));
    }
  }
  const nearest=points.reduce((a,b)=>Math.abs(a[0]-latitude)<Math.abs(b[0]-latitude)?a:b);
  const roadLongitude=crossings.length ? crossings.reduce((a,b)=>a+b,0)/crossings.length : nearest[1];
  return longitude <= roadLongitude ? 'before' : 'after';
}
function publicationKey(url) {
  try {
    const parsed=new URL(url);
    if(!['http:','https:'].includes(parsed.protocol))return null;
    return parsed.origin+parsed.pathname.replace(/\/+$/,'')+parsed.search;
  } catch {return null;}
}
function publicationsFor(unit,data) {
  const publications=unit.listings.map(l=>({id:l.id,display_id:l.display_id,url:l.url,source:l.source,price:l.price,currency:l.currency,seller:l.seller,record_url:l.record_url,
    advertised_status:data.get(l.id)?.source_is_closed?'inactive':null,available_from_text:l.availability?.available_from_text||''}));
  const seen=new Set(publications.map(p=>publicationKey(p.url)).filter(Boolean));
  for(const id of unit.all_listing_ids) {
    for(const p of data.get(id)?.external_publications||[]) {
      if(p.same_apartment_confirmed!==true&&p.association_certainty!=='confirmed_by_matching_photos')continue;
      const key=publicationKey(p.url);
      if(!key||seen.has(key))continue;
      seen.add(key);
      publications.push({display_id:p.source_reference||p.reference||p.id||'',url:p.url,source:p.source_name||p.source||new URL(p.url).hostname,
        price:p.price??null,currency:p.currency||'EUR',seller:p.seller||'',record_url:`/files/bazaraki-archive/${id}/record.md`,
        advertised_status:p.advertised_status||null,status_text:p.status_text||'',available_from_text:p.available_from_text||'',captured_at:p.captured_at||p.observed_at||p.reviewed_at||null});
    }
  }
  return publications;
}
export async function readCatalogue(archiveRoot,workFile) {
  const [text,registry,locations,editorial,inventory,entries]=await Promise.all([
    fs.readFile(workFile,'utf8'),optionalJSON(path.join(archiveRoot,'apartments.json'),{apartments:[]}),
    optionalJSON(path.join(archiveRoot,'complex_locations.json'),{}),optionalJSON(path.join(archiveRoot,'catalogue/editorial-notes.json'),{}),
    optionalJSON(path.join(archiveRoot,'catalogue/photo_inventory.json'),{excluded:[]}),fs.readdir(archiveRoot,{withFileTypes:true})
  ]);
  const data=new Map(await Promise.all(entries.filter(e=>e.isDirectory()&&isListingId(e.name)).map(async e=>[e.name,JSON.parse(await fs.readFile(path.join(archiveRoot,e.name,'metadata.json'),'utf8'))])));
  const byListing=new Map(registry.apartments.flatMap(a=>a.listing_ids.map(id=>[id,a]))),comments=commentsFromWorkingIndex(text);
  const whatsappContacts=knownWhatsAppContacts(registry.apartments,data);
  const groups=new Map(),warnings=[];
  const rows=workingRows(text),present=new Set(rows.map(r=>r.id));
  const interestZones=await optionalJSON(path.join(archiveRoot,'interest-zones/zones.geojson'),null);
  const roadGeometry=await optionalJSON(path.join(archiveRoot,'apostolou_pavlou_geometry.json'),{ways:[]});
  for(const [id,d] of data) {
    if(present.has(id)||d.screening?.level==='hard_filter')continue;
    const apartment=byListing.get(id);
    if(!apartment?.status&&d.screening?.level!=='inactive')continue;
    const coords=locations[d.complex]||d.verified_coordinates||d.coordinates;
    const flagged=(d.screening?.antitags||[]).some(t=>priceAntitag(t)||geographyAntitag(t));
    const reviewed=d.geolocation_review?.apostolou_pavlou?.side;
    const section=flagged?'flagged':['before','after'].includes(reviewed)?reviewed:
      d.geolocation_review?.coordinate_reliability==='listing_pin_unverified'?'unknown':
      roadGeometry.ways.length?apostolouPavlouSide(coords,roadGeometry):'unknown';
    rows.push({id,section:interestZones?catalogueSection(d,interestZones,locations).section:section});
  }
  for(const row of rows) {
    const d=data.get(row.id),apartment=byListing.get(row.id)||{id:row.id,listing_ids:[row.id]};
    if(!d){warnings.push(`Нет архивной карточки ${row.id}`);continue;}
    if(d.screening?.level==='hard_filter'||!movingDoorsEligible(d))continue;
    if(interestZones)row.section=catalogueSection(d,interestZones,locations).section;
    const moving=isMovingDoors(d),groupKey=(moving?'movingdoors:':'')+apartment.id;
    if(!groups.has(groupKey))groups.set(groupKey,{id:moving&&!isMovingDoors({id:apartment.id})?row.id:apartment.id,section:row.section,status:apartment.status||null,status_text:statusText(apartment),listings:[],all_listing_ids:apartment.listing_ids});
    const group=groups.get(groupKey);
    const files=await fs.readdir(path.join(archiveRoot,row.id,'images')).catch(e=>{if(e.code==='ENOENT')return [];throw e;});
    const images=files.filter(f=>/^\d+\.(?:webp|jpe?g|png)$/i.test(f)&&(!d.image_count||Number.parseInt(f)<=d.image_count)).sort((a,b)=>a.localeCompare(b,'en',{numeric:true}));
    const coords=d.geolocation_review?.coordinate_reliability==='rejected'?null:locations[d.complex]||d.verified_coordinates||d.coordinates||null;
    group.listings.push({id:row.id,original_ad_id:d.original_ad_id||null,display_id:d.source_reference||displayListingId(row.id),url:d.url,source:sourceLabel(d),price:d.price,currency:d.currency||'EUR',bedrooms:d.features?.Bedrooms||d.property?.bedrooms||null,
      certainty:d.geolocation_review?.certainty_level||null,complex:d.complex||null,title:d.complex||editorial.names?.[row.id]||d.geolocation_review?.final_location||d.title||row.id,
      location:d.geolocation_review?.final_location||d.complex||null,coordinates:coords,
      comments:mergeComments(d.screening?.user_comments||[],comments.get(row.id)||[]),antitags:d.screening?.antitags||[],
      features:d.features||{},description:d.description||'',summary:editorial.apartments?.[row.id]||'',seller:d.seller||'',availability:d.availability||null,pricing:d.pricing||null,
      notes:d.research_audit?.notes||[],criteria:d.criteria_evidence||{},photo_note:d.photographs_note||'',
      record_url:`/files/bazaraki-archive/${row.id}/record.md`,photos:images.map(f=>({key:`${row.id}/${f}`,listing_id:row.id,filename:f,url:`/files/bazaraki-archive/${row.id}/images/${encodeURIComponent(f)}`}))});
  }
  const units=[...groups.values()];
  for(const unit of units) {
    const apartment=byListing.get(unit.listings[0].id);
    unit.viewing_negotiation=apartment?.viewing_negotiation||null;
    unit.communication_review=apartment?.communication_review||null;
    unit.chat_links=chatLinks(apartment,unit.all_listing_ids.map(id=>data.get(id)).filter(Boolean),whatsappContacts);
    const moving=unit.section==='movingdoors';
    const live=unit.all_listing_ids.some(id=>{const d=data.get(id);return d&&isMovingDoors(d)===moving&&movingDoorsEligible(d)&&!['inactive','hard_filter'].includes(d.screening?.level);});
    unit.viewed=unit.status?.value==='viewed'||unit.status?.viewed===true||apartment?.viewing_review?.viewed===true;
    unit.active=!closedByUser(apartment)&&unit.status?.value!=='viewed'&&live;
    unit.source_inactive=!live&&!closedByUser(apartment)&&unit.status?.value!=='viewed';
    unit.filter_status=unit.source_inactive||unit.status?.value==='rented'?'unavailable':unit.status?.value||'none';
    if(unit.filter_status==='unavailable')unit.status_text=['Неактуально',unit.source_inactive?'Объявление снято или недоступно':unit.status?.summary||unit.status?.reason||'Квартира сдана'].filter(Boolean).join(': ');
    const score=l=>(!['inactive','hard_filter'].includes(data.get(l.id)?.screening?.level)?100:0)+(l.certainty==='user_confirmed'?20:l.certainty==='listing_confident'?5:0)+(l.complex?10:0)+(editorial.names?.[l.id]?7:0);
    const lead=[...unit.listings].sort((a,b)=>score(b)-score(a))[0];
    if(interestZones){const assignment=catalogueSection(data.get(lead.id),interestZones,locations);unit.section=assignment.section;unit.interest_location=assignment.location;}
    unit.primary_listing_id=lead.id;unit.title=lead.title;unit.complex=lead.complex;unit.coordinates=lead.coordinates;
    const complexName=unit.complex?.toLocaleUpperCase('en')||'';
    const complexLabel=Object.entries(editorial.complex_labels||{}).find(([name])=>{const base=name.toLocaleUpperCase('en');return complexName===base||complexName.startsWith(base+' ')&&/^(?:[IVXLCDM]+|\d+)$/.test(complexName.slice(base.length+1));})?.[1];
    if(complexLabel)unit.title+=` — ${complexLabel}`;
    unit.comments=mergeComments(unit.listings.flatMap(l=>l.comments),byListing.get(lead.id)?.user_comments||[]);
    unit.antitags=[...new Set(unit.listings.flatMap(l=>l.antitags))];
    unit.publications=publicationsFor(unit,data);
    const photos=unit.listings.flatMap(l=>l.photos),keys=new Set(photos.map(p=>p.key));
    const excluded=new Set((inventory.excluded||[]).filter(p=>keys.has(p.duplicate_of.replace('/images/','/'))).map(p=>p.photo.replace('/images/','/')));
    unit.photos=photos.filter(p=>!excluded.has(p.key));
    unit.complex_info=editorial.complexes?.[unit.complex]||null;
    const knownMap=(lead.source==='Bazaraki'?lead.id:null)||[...data].find(([,d])=>unit.complex&&d.complex===unit.complex)?.[0];
    if(knownMap){const filename=`catalogue/assets/map-${knownMap}.png`;try{await fs.access(path.join(archiveRoot,filename));unit.map_image=`/files/bazaraki-archive/${filename}`;}catch(e){if(e.code!=='ENOENT')throw e;}}
    unit.search_text=[unit.title,unit.id,unit.status_text,unit.viewing_negotiation?.seller,unit.viewing_negotiation?.user,unit.viewing_negotiation?.conclusion,...unit.comments,...unit.antitags,...unit.all_listing_ids,...unit.listings.flatMap(l=>[l.seller,l.location,l.source,l.description]),...unit.publications.flatMap(p=>[p.source,p.display_id,p.seller,p.status_text,p.available_from_text])].join(' ').toLocaleLowerCase('ru');
  }
  const movingDate=unit=>unit.listings.find(l=>l.id===unit.primary_listing_id)?.availability?.available_from_date||'9999-12-31';
  const movingUnits=units.filter(u=>u.section==='movingdoors').sort((a,b)=>movingDate(a).localeCompare(movingDate(b))||a.id.localeCompare(b.id));
  let movingIndex=0;
  for(let i=0;i<units.length;i++)if(units[i].section==='movingdoors')units[i]=movingUnits[movingIndex++];
  const communicationsReport=text.match(/\]\((bazaraki-archive\/communications\/whatsapp\/[\w-]+-review\.md)\)/)?.[1];
  return {units,movingdoors_window:availabilityWindow(),interest_zones:interestZones,statistics:exclusionStatistics(data,registry),warnings,working_file_url:'/files/bazaraki.md',communications_review_url:communicationsReport?`/files/${communicationsReport}`:null};
}
