const panel=document.querySelector('#load-progress'),label=document.querySelector('#load-progress-label'),bar=document.querySelector('#load-progress-bar'),detail=document.querySelector('#load-progress-detail'),elapsed=document.querySelector('#load-progress-elapsed');
const labels={connect:'Подключаю хранилище…',listing:'Проверяю файлы…',download:'Скачиваю архив',unpack:'Распаковываю архив…',verify:'Проверяю архив',documents:'Читаю карточки и документы',index:'Связываю карточки…',render:'Показываю документ…'};
let started=0,timer,reveal,lastUpdate=0,lastPhase='';
const mb=bytes=>(bytes/1_000_000).toLocaleString('ru-RU',{minimumFractionDigits:1,maximumFractionDigits:1});
function clock(){elapsed.textContent=`Прошло ${Math.floor((performance.now()-started)/1000)} с`;}
export function startProgress(){
 if(timer)return;
 started=performance.now();lastPhase='';lastUpdate=0;label.textContent=labels.connect;detail.textContent='';panel.title=labels.connect;bar.removeAttribute('value');clock();
 document.querySelector('main').setAttribute('aria-busy','true');
 timer=setInterval(clock,500);reveal=setTimeout(()=>{panel.hidden=false;},150);
}
export function stopProgress(){
 clearInterval(timer);clearTimeout(reveal);timer=undefined;panel.hidden=true;
 document.querySelector('main').setAttribute('aria-busy','false');
}
export function updateProgress(state){
 if(!state){stopProgress();return;}
 startProgress();
 const now=performance.now();
 if(state.phase===lastPhase&&now-lastUpdate<100&&state.completed!==state.total)return;
 lastUpdate=now;lastPhase=state.phase;panel.dataset.phase=state.phase;
 const known=Number.isFinite(state.total)&&state.total>0,completed=state.completed??0;
 const percent=known?Math.min(100,Math.floor(completed/state.total*100)):undefined;
 label.textContent=labels[state.phase]||labels.connect;
 if(state.phase==='download')label.textContent+=known?`: ${mb(completed)} из ${mb(state.total)} МБ (${percent}%)`:`: ${mb(completed)} МБ`;
 else if(['verify','documents'].includes(state.phase)&&known)label.textContent+=`: ${completed} из ${state.total}`;
 if(known){bar.max=100;bar.value=percent;}else bar.removeAttribute('value');
 bar.setAttribute('aria-label',label.textContent);detail.textContent=state.detail||'';panel.title=[label.textContent,state.detail].filter(Boolean).join('\n');clock();
}
window.addEventListener('rentals-progress',event=>updateProgress(event.detail));
