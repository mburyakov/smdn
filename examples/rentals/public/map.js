import L from 'leaflet';
import {readWorkspaceFile, hydrate} from '../browser.ts';
import {escapeHTML as e} from './markdown.js';
import {mapPreview,priceText} from './presentation.js';
import {markerStyle, featureStyle, mapColor} from '../map-style.ts';

let map,markers,boundaries,openGallery;
const undecided=unit=>unit.format==='markdown'&&(!unit.status||unit.status.value==='none');
function layoutPrices(){
    const occupied=[];
    for(const marker of markers.getLayers()){
        const label=marker.getElement?.()?.querySelector('.map-price');
        if(!label)continue;
        const box=label.getBoundingClientRect();
        const overlaps=occupied.some(other=>box.left<other.right+4&&box.right+4>other.left&&box.top<other.bottom+4&&box.bottom+4>other.top);
        label.classList.toggle('is-colliding',overlaps);
        if(!overlaps)occupied.push(box);
    }
}
export async function showMap(data,onGallery) {
    openGallery=onGallery;
    const dialog=document.querySelector('#zones-dialog');
    if(!dialog.open)dialog.showModal();
    if(!map) {
        map=L.map('zones-map');map.fitWorld();
        map.createPane('rental-points').style.zIndex='450';
        L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png',{maxZoom:19,attribution:'© OpenStreetMap contributors'}).addTo(map);
        markers=L.layerGroup().addTo(map);
        map.on('zoomend moveend resize',()=>requestAnimationFrame(layoutPrices));
        map.on('popupopen',event=>{
            const element=event.popup.getElement();
            if(!element)return;
            hydrate(element,true);
            for(const link of element.querySelectorAll('.map-preview-link'))link.addEventListener('click',event=>{
                if(!event.ctrlKey&&!event.metaKey&&!event.shiftKey&&!event.altKey)dialog.close();
            });
            // Leaflet stops popup clicks before they reach the page gallery handler.
            for(const button of element.querySelectorAll('[data-gallery]'))button.onclick=event=>{
                event.stopPropagation();
                openGallery?.(button.dataset.gallery,Number(button.dataset.index));
            };
        });
        document.querySelector('#close-zones').onclick=()=>dialog.close();
    }
    markers.clearLayers();
    if(boundaries){map.removeLayer(boundaries);boundaries=null;}
    const position=unit=>unit.map_coordinates||unit.coordinates;
    const withPoint=data.units.filter(unit=>position(unit)),groups=withPoint.filter(unit=>unit.map_visible!==false);
    const bounds=L.latLngBounds([]),statuses=new Map(),zoneLegend=new Map();
    const legendItem=(items,label,color,empty=false)=>{if(label&&mapColor(color))items.set(label+'\0'+color,`<span${empty?' class="is-undecided"':''}><i style="--legend-color:${e(color)}"></i>${e(label)}</span>`);};
    for(const unit of groups){const point=position(unit);bounds.extend([point.latitude,point.longitude]);legendItem(statuses,unit.map_label,unit.map_color,undecided(unit));}
    const points=new Map();
    for(const unit of groups){const point=position(unit),key=[point.latitude,point.longitude].map(n=>Number(n).toFixed(6)).join(',');if(!points.has(key))points.set(key,[]);points.get(key).push(unit);}
    for(const units of points.values()) {
        const unit=units[0],point=position(unit),empty=undecided(unit);
        const prices=priceText({listings:units.flatMap(unit=>unit.listings)});
        const source=(unit.source_label||'').match(/[A-ZА-Я]/g)?.slice(0,2).join('')||(unit.source_label||'?').slice(0,1);
        const uncertainty=unit.location_certainty==='fake'?'×':unit.location_certainty&&(unit.location_certainty!=='confirmed'||['area','street'].includes(unit.location_precision))?'?':'';
        const marker=unit.format==='markdown'?L.marker([point.latitude,point.longitude],{pane:'rental-points',title:`${unit.title} · ${prices}`,icon:L.divIcon({className:'source-marker'+(empty?' is-undecided':''),iconSize:[32,32],iconAnchor:[16,16],html:`<svg width="32" height="32" viewBox="0 0 32 32" aria-label="${e(unit.source_label)}"><circle cx="16" cy="16" r="13" fill="${empty?'white':e(unit.map_color)}" stroke="${empty?e(unit.map_color):'white'}" stroke-width="2" ${uncertainty?'stroke-dasharray="3 2"':''}/><text x="16" y="20" text-anchor="middle" fill="${empty?e(unit.map_color):'white'}" font-size="11" font-weight="bold">${e(source)}</text>${uncertainty?`<text x="27" y="10" text-anchor="middle" fill="black" stroke="white" paint-order="stroke" stroke-width="2" font-size="12">${uncertainty}</text>`:''}</svg>${prices?`<span class="map-price">${e(prices)}</span>`:''}`})}):L.circleMarker([point.latitude,point.longitude],{pane:'rental-points',radius:units.length>1?9:6,fillOpacity:.8,...markerStyle(unit)});
        marker.bindTooltip(e(`${unit.source_label||''} · ${unit.status_text||'Без решения'} · ${unit.map_note||''}${units.length>1?' · Квартир: '+units.length:''}`));
        if(unit.format!=='markdown'&&prices)marker.bindTooltip(e(prices),{permanent:true,direction:'right',offset:[12,0],className:'map-price'});
        marker.bindPopup(`<div class="map-preview-list">${units.length>1?`<p>Квартир в этой точке: ${units.length}</p>`:''}${units.map(mapPreview).join('')}</div>`,{maxWidth:290}).addTo(markers);
    }
    document.querySelector('#zones-status').textContent=`На карте: ${groups.length} из ${data.units.length}. Без геометки: ${data.units.length-withPoint.length}. Скрыто по данным: ${withPoint.length-groups.length}.`;
    try {
        const resource=await readWorkspaceFile('zones.geojson');
        const zones=JSON.parse(await resource.blob.text());
        boundaries=L.layerGroup().addTo(map);
        const area=L.geoJSON(zones,{style:feature=>featureStyle(feature.properties),onEachFeature:(feature,layer)=>{const properties=feature.properties||{};layer.bindPopup(e(properties.name||''));legendItem(zoneLegend,properties.name,properties.stroke);}}).addTo(boundaries);
        for(const boundary of zones.uncertain_boundaries||[])L.polyline(boundary.coordinates,featureStyle(boundary)).bindPopup(e(boundary.name)).addTo(boundaries);
        if(area.getBounds().isValid())bounds.extend(area.getBounds());
    }catch(error){document.querySelector('#zones-status').textContent+=` Границы зон недоступны: ${error.message}`;}
    const legendGroup=(label,items,className)=>items.size?`<div class="legend-group ${className}" role="group" aria-label="${e(label)}"><strong>${e(label)}:</strong>${[...items.values()].join('')}</div>`:'';
    document.querySelector('#map-legend').innerHTML=legendGroup('Статус квартиры',statuses,'legend-statuses')+legendGroup('Границы зон',zoneLegend,'legend-boundaries')+(groups.some(u=>u.format==='markdown')?'<div>? — метка требует проверки; × — фиктивная позиция. Буквы — источник.</div>':'');
    if(bounds.isValid())map.fitBounds(bounds,{padding:[20,20]});
    requestAnimationFrame(()=>{map.invalidateSize();layoutPrices();});
}
