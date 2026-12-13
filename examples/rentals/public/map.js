import L from 'leaflet';
import {readWorkspaceFile,hydrate} from '../browser.ts';
import {escapeHTML as e} from './markdown.js';
import {priceText,mapPreview} from './presentation.js';
import {markerStyle, featureStyle, mapColor} from '../map-style.ts';
import {selectMapZones} from '../map-zones.ts';

let map,markers,boundaries,selectedMarker,selectedUnitId,previewMarker,lastContext,generation=0;
export function mapView(){if(map){const center=map.getCenter();return {latitude:center.lat,longitude:center.lng,zoom:map.getZoom()};}}
export function stopMap(){map?.stop();}
export function clearMapSelection(){previewMarker?.closeTooltip();selectedMarker?.getElement?.()?.classList.remove('is-selected');selectedMarker=undefined;selectedUnitId=undefined;}
const undecided=unit=>unit.format==='markdown'&&(!unit.status||unit.status.value==='none');
function bindPreview(marker,units,select){
    let closeTimer,content;
    const cancelClose=()=>clearTimeout(closeTimer);
    const closeSoon=()=>{cancelClose();closeTimer=setTimeout(()=>marker.closeTooltip(),200);};
    marker.bindTooltip(()=>{
        // Leaflet requests content again while an interactive tooltip is open.
        // Keep its hydrated photos and controls, creating the preview only on demand.
        if(content)return content;
        content=document.createElement('div');
        content.className='map-preview-list';
        content.innerHTML=(units.length>1?`<p class="map-preview-group">Квартир в этой точке: ${units.length}</p>`:'')+units.map(mapPreview).join('');
        content.addEventListener('click',event=>{
            const button=event.target.closest('[data-map-open]');
            if(button){event.stopPropagation();select(units.find(unit=>unit.id===button.dataset.mapOpen));}
            if(event.target.closest('[data-gallery]'))marker.closeTooltip();
        });
        return content;
    },{className:'rental-map-preview',interactive:true,opacity:1,direction:'auto',offset:[14,0]});
    // Let the pointer cross the small gap from the marker to the preview.
    marker.off('mouseout',marker.closeTooltip,marker);
    marker.on('mouseout',closeSoon).on('mouseover',cancelClose).on('remove',cancelClose);
    marker.on('tooltipopen',event=>{
        cancelClose();
        if(previewMarker!==marker)previewMarker?.closeTooltip();
        previewMarker=marker;
        const element=event.tooltip.getElement(),point=map.latLngToContainerPoint(marker.getLatLng()),height=element.offsetHeight,limit=map.getSize().y;
        event.tooltip.options.offset=L.point(14,Math.max(12+height/2-point.y,Math.min(0,limit-12-height/2-point.y)));
        event.tooltip.update();
        element.setAttribute('role','dialog');element.setAttribute('aria-label','Краткая карточка квартиры');
        element.onmouseover=cancelClose;
        element.onmouseout=event=>{if(!element.contains(event.relatedTarget))closeSoon();};
        element.onfocusin=cancelClose;element.onfocusout=closeSoon;
        L.DomEvent.disableClickPropagation(element);L.DomEvent.disableScrollPropagation(element);
        hydrate(element);
    }).on('tooltipclose',()=>{cancelClose();if(previewMarker===marker)previewMarker=undefined;});
    marker.on('add',()=>{
        const element=marker.getElement();
        // The native title would cover the preview with a second browser tooltip.
        element.removeAttribute('title');
        element.setAttribute('aria-label',`${units[0].title} · ${priceText(units[0])}${units.length>1?' · Квартир в этой точке: '+units.length:''}`);
        L.DomEvent.off(element,'blur',marker.closeTooltip,marker);
        element.addEventListener('blur',closeSoon);
    });
}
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
export async function showMap(data,onSelect,viewState) {
    const context=JSON.stringify([data.context,data.mapZones]),current=++generation,fit=!map||lastContext!==context;
    let restoreSelection;
    if(!map) {
        map=L.map('zones-map');map.fitWorld();
        map.createPane('rental-points').style.zIndex='450';
        L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png',{maxZoom:19,attribution:'© OpenStreetMap contributors'}).addTo(map);
        markers=L.layerGroup().addTo(map);
        map.on('zoomend moveend resize',()=>requestAnimationFrame(layoutPrices));
        map.on('moveend zoomend',()=>window.dispatchEvent(new Event('rentals-map-view')));
        new ResizeObserver(()=>{if(map.getContainer().offsetWidth&&map.getContainer().offsetHeight)map.invalidateSize({pan:false});}).observe(document.querySelector('#zones-map'));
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
        const marker=unit.format==='markdown'?L.marker([point.latitude,point.longitude],{pane:'rental-points',title:`${unit.title} · ${prices} · ${unit.status_text||'Без решения'}`,icon:L.divIcon({className:'source-marker'+(empty?' is-undecided':''),iconSize:[32,32],iconAnchor:[16,16],html:`<svg width="32" height="32" viewBox="0 0 32 32" aria-label="${e(unit.source_label)}"><circle cx="16" cy="16" r="13" fill="${empty?'white':e(unit.map_color)}" stroke="${empty?e(unit.map_color):'white'}" stroke-width="2" ${uncertainty?'stroke-dasharray="3 2"':''}/><text x="16" y="20" text-anchor="middle" fill="${empty?e(unit.map_color):'white'}" font-size="11" font-weight="bold">${e(source)}</text>${uncertainty?`<text x="27" y="10" text-anchor="middle" fill="black" stroke="white" paint-order="stroke" stroke-width="2" font-size="12">${uncertainty}</text>`:''}</svg>${prices?`<span class="map-price">${e(prices)}</span>`:''}`})}):L.circleMarker([point.latitude,point.longitude],{pane:'rental-points',radius:units.length>1?9:6,fillOpacity:.8,...markerStyle(unit)});
        const select=chosen=>{
            marker.closeTooltip();
            selectedMarker?.getElement?.()?.classList.remove('is-selected');
            selectedMarker=marker;selectedUnitId=chosen.id;
            marker.getElement?.()?.classList.add('is-selected');
            onSelect?.([chosen,...units.filter(unit=>unit!==chosen)]);
        };
        if(unit.format==='markdown')bindPreview(marker,units,select);
        else marker.bindTooltip(e(`${unit.source_label||''} · ${unit.status_text||'Без решения'} · ${unit.map_note||''}${units.length>1?' · Квартир: '+units.length:''}`));
        if(unit.format!=='markdown'&&prices)marker.bindTooltip(e(prices),{permanent:true,direction:'right',offset:[12,0],className:'map-price'});
        marker.on('click',()=>select(units[0])).addTo(markers);
        const restored=units.find(unit=>unit.id===(viewState?.card||data.selectedUnitId)||unit.all_listing_ids.includes(viewState?.card||data.selectedUnitId));
        if(restored)restoreSelection=()=>select(restored);
        if(units.some(unit=>unit.id===selectedUnitId)){selectedMarker=marker;marker.getElement?.()?.classList.add('is-selected');}
    }
    document.querySelector('#zones-status').textContent=`На карте: ${groups.length} из ${data.units.length}. Без геометки: ${data.units.length-withPoint.length}. Скрыто по данным: ${withPoint.length-groups.length}.`;
    try {
        const files=new Map();
        if(data.mapZones===undefined)files.set('zones.geojson',undefined);
        else for(const ref of data.mapZones){if(!files.has(ref.file))files.set(ref.file,[]);files.get(ref.file).push(ref.id);}
        const overlays=await Promise.all([...files].map(async([file,ids])=>{
            const resource=await readWorkspaceFile(file);
            return selectMapZones(JSON.parse(await resource.blob.text()),ids);
        }));
        if(current!==generation)return;
        boundaries=L.layerGroup().addTo(map);
        for(const zones of overlays){
        const area=L.geoJSON(zones,{style:feature=>featureStyle(feature.properties),onEachFeature:(feature,layer)=>{const properties=feature.properties||{};layer.bindPopup(e(properties.name||''));legendItem(zoneLegend,properties.name,properties.stroke);}}).addTo(boundaries);
        for(const boundary of zones.uncertain_boundaries||[])L.polyline(boundary.coordinates,featureStyle(boundary)).bindPopup(e(boundary.name)).addTo(boundaries);
        if(area.getBounds().isValid())bounds.extend(area.getBounds());
        }
    }catch(error){if(current!==generation)return;document.querySelector('#zones-status').textContent+=` Границы зон недоступны: ${error.message}`;}
    if(current!==generation)return;
    const legendGroup=(label,items,className)=>items.size?`<div class="legend-group ${className}" role="group" aria-label="${e(label)}"><strong>${e(label)}:</strong>${[...items.values()].join('')}</div>`:'';
    document.querySelector('#map-legend').innerHTML=legendGroup('Статус квартиры',statuses,'legend-statuses')+legendGroup('Границы зон',zoneLegend,'legend-boundaries')+(groups.some(u=>u.format==='markdown')?'<div>? — метка требует проверки; × — фиктивная позиция. Буквы — источник.</div>':'');
    map.stop();map.invalidateSize({pan:false});
    if(viewState)map.setView([viewState.latitude,viewState.longitude],viewState.zoom,{animate:false});
    else if(fit&&bounds.isValid())map.fitBounds(bounds,{padding:[35,35],animate:false});
    lastContext=context;
    restoreSelection?.();
    if(!groups.length)document.querySelector('#zones-status').textContent='В этом документе нет квартир с геометками. Выберите подборку в списке файлов.';
    requestAnimationFrame(()=>{map.invalidateSize({pan:false});layoutPrices();});
}
