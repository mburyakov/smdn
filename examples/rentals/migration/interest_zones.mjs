import {priceAntitag} from './apartment_model.mjs';
import {isMovingDoors} from './movingdoors.mjs';
export const ZONE_LABELS={zone1:'Зона 1 · Vrexi — Apostolou Pavlou',zone2:'Зона 2 · Като-Пафос — Неаполис',zone3:'Зона 3 · Universal',unknown:'Местоположение сомнительно',flagged:'Вне зон / цена'};
const point=c=>Number.isFinite(c?.latitude)&&Number.isFinite(c?.longitude)?[c.longitude,c.latitude]:null;
export function pointInPolygon(p,ring){let inside=false;for(let i=0,j=ring.length-1;i<ring.length;j=i++){const a=ring[i],b=ring[j];if((a[1]>p[1])!==(b[1]>p[1])&&p[0]<(b[0]-a[0])*(p[1]-a[1])/(b[1]-a[1])+a[0])inside=!inside;}return inside;}
function segmentDistance(p,a,b){const sx=111320*Math.cos(p[1]*Math.PI/180),sy=111320,x=(a[0]-p[0])*sx,y=(a[1]-p[1])*sy,dx=(b[0]-a[0])*sx,dy=(b[1]-a[1])*sy,t=Math.max(0,Math.min(1,-(x*dx+y*dy)/(dx*dx+dy*dy||1)));return Math.hypot(x+t*dx,y+t*dy);}
export function boundaryDistance(p,line){let d=Infinity;for(let i=1;i<line.length;i++)d=Math.min(d,segmentDistance(p,line[i-1],line[i]));return d;}
export function classifyLocation(d,zones,locations={}){
 const zoneIds=zones.features.map(f=>f.properties.id);
 const confirmedZone=d.geolocation_review?.user_confirmed_zone;
 if(zoneIds.includes(confirmedZone?.section))return {section:confirmedZone.section,possible_zones:[confirmedZone.section],reason:confirmedZone.reason||'Зона указана пользователем; точный дом этим не подтверждён.'};
 const g=d.geolocation_review||{},reliability=g.coordinate_reliability||'',complex=locations[d.complex];
 const coords=complex||d.verified_coordinates||(!/^rejected/.test(reliability)?d.coordinates:null),p=point(coords);
 const trusted=!!(complex||d.verified_coordinates&&!/street|area_reference/.test(d.verified_coordinates.precision||'')&&reliability!=='owner_confirmed_street_only'||d.complex&&g.certainty_level==='listing_confident'&&reliability!=='listing_pin_unverified'||['user_confirmed','visually_confirmed','listing_confident'].includes(g.certainty_level)&&!['listing_pin_unverified','owner_confirmed_street_only'].includes(reliability)&&!/^rejected/.test(reliability));
 const label=d.location_label||'';
 const far=/Chlorak|Хлорак|Polis|Pegeia|Peyia|Timi\b|Anavargos|Geroskipou|Konia|Tremithousa|Tala\b|Kissonerga|Kouklia|Aphrodite Hills|Kathikas|Akourdalia|Emba\b|Empa\b|Полис|Пейя|Тими|Анаваргос|Героскипу|Кония|Тала|Киссонерга|Куклия/i.test(label);
 const pending=d.interest_zone_review?.pending_location_confirmation||(d.screening?.antitags||[]).some(t=>/до подтверждения не исключать/i.test(t));
 const area=g.area_assessment;
 // Area judgements made against an older boundary cannot exclude newly added areas.
 const currentAssessment=!zones.version||zones.version===1||area?.zones_version===zones.version
  || area?.section!=='outside'&&zones.expanded_from_version===(area?.zones_version??1);
 if(!trusted&&!pending&&currentAssessment&&area?.confirmed===true&&zoneIds.includes(area.section)&&area.extent&&area.source&&area.reason)return {section:area.section,possible_zones:[area.section],reason:area.reason};
 if(!trusted&&!pending&&currentAssessment&&area?.section==='outside')return {section:'outside',possible_zones:[],reason:area.reason};
 const candidates=zones.features.map(f=>{const ring=f.geometry.coordinates[0];return {id:f.properties.id,inside:p&&pointInPolygon(p,ring),distance:p?boundaryDistance(p,ring):Infinity};});
 const possible=candidates.filter(c=>c.inside||c.distance<=(trusted?(zones.boundary_margin_m||35):500)).map(c=>c.id);
 if(!trusted)for(const pin of g.conflicting_listing_pins||[]){const candidate=point(pin);if(candidate)for(const f of zones.features)if(pointInPolygon(candidate,f.geometry.coordinates[0])||boundaryDistance(candidate,f.geometry.coordinates[0])<500)if(!possible.includes(f.properties.id))possible.push(f.properties.id);}
 const uncertainCliff=p&&(zones.uncertain_boundaries||[]).some(b=>boundaryDistance(p,b.coordinates.map(([lat,lon])=>[lon,lat]))<b.margin_m);
 if(far&&!trusted&&!pending&&!possible.length)return {section:'outside',possible_zones:[],reason:'Район '+label+' заведомо вне зон интереса; точность дома не меняет этот вывод.'};
 const hit=candidates.find(c=>c.inside);
 const sideReview=g.boundary_side_review,reviewPoint=point(sideReview?.coordinates);
 const reviewedSide=trusted&&hit&&sideReview?.confirmed===true&&sideReview.section===hit.id&&sideReview.boundary&&sideReview.reason&&sideReview.source&&reviewPoint&&segmentDistance(p,reviewPoint,reviewPoint)<5;
 if(reviewedSide&&!uncertainCliff)return {section:hit.id,possible_zones:[hit.id],reason:sideReview.reason,coordinates:coords};
 if(trusted&&hit&&hit.distance>(zones.boundary_margin_m||35)&&!uncertainCliff)return {section:hit.id,possible_zones:[hit.id],reason:'Установленная локация находится внутри зоны.',coordinates:coords};
 if(possible.length||uncertainCliff||pending)return {section:'unknown',possible_zones:possible.length?possible:zoneIds,reason:trusted?'Дом возле границы зоны или предварительного участка уступа.':'Есть вероятность попадания в зону, но адрес или принадлежность не подтверждены.',coordinates:coords};
 if(!p)return {section:'unknown',possible_zones:zoneIds,reason:'Достоверная точка отсутствует; имеющиеся сведения не исключают зоны интереса.'};
 return {section:'outside',possible_zones:[],reason:trusted?'Установленная локация вне зон интереса.':'Метка и известный район вне зон интереса даже с учётом погрешности 500 м.',coordinates:coords};
}
export function catalogueSection(d,zones,locations={}){const location=classifyLocation(d,zones,locations);return {location,section:isMovingDoors(d)?'movingdoors':location.section==='outside'||(d.screening?.antitags||[]).some(priceAntitag)?'flagged':location.section};}
