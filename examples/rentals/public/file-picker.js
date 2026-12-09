/** Editable file selector: filtering never navigates until a choice is confirmed. */
export function filePicker(input, toggle, list, choose) {
 let files=[],current='',matches=[],active=-1;
 const close=()=>{
  list.hidden=true;input.setAttribute('aria-expanded','false');toggle.setAttribute('aria-expanded','false');
  input.removeAttribute('aria-activedescendant');
 };
 function highlight(index){
  active=index;
  for(const [i,option]of [...list.querySelectorAll('[role="option"]')].entries())option.setAttribute('aria-selected',String(i===active));
  const option=list.querySelectorAll('[role="option"]')[active];
  if(option){input.setAttribute('aria-activedescendant',option.id);option.scrollIntoView({block:'nearest'});}
  else input.removeAttribute('aria-activedescendant');
 }
 function show(query=''){
  matches=files.filter(path=>path.toLocaleLowerCase('ru').includes(query.trim().toLocaleLowerCase('ru')));
  list.replaceChildren();
  for(const [i,path]of matches.entries()){
   const option=document.createElement('div');option.id=`file-option-${i}`;option.role='option';option.textContent=path;
   option.addEventListener('pointerdown',event=>event.preventDefault());
   option.addEventListener('click',()=>commit(path));list.append(option);
  }
  if(!matches.length){const empty=document.createElement('p');empty.className='file-picker-empty';empty.textContent='Файлы не найдены';list.append(empty);}
  list.hidden=false;input.setAttribute('aria-expanded','true');toggle.setAttribute('aria-expanded','true');
  highlight(Math.max(0,matches.indexOf(query?input.value:current)));
 }
 function commit(path){
  if(path&&choose(path)!==false)current=path;
  input.value=current;close();
 }
 input.addEventListener('focus',()=>show());
 input.addEventListener('input',()=>show(input.value));
 input.addEventListener('keydown',event=>{
  if(event.isComposing)return;
  if(event.key==='ArrowDown'||event.key==='ArrowUp'){
   event.preventDefault();
   if(list.hidden){show(input.value===current?'':input.value);return;}
   if(matches.length)highlight((active+(event.key==='ArrowDown'?1:-1)+matches.length)%matches.length);
  }else if(event.key==='Enter'){
   event.preventDefault();if(!list.hidden)commit(matches[active]);
  }else if(event.key==='Escape'){
   event.preventDefault();input.value=current;close();
  }else if(event.key==='Tab'){input.value=current;close();}
 });
 input.addEventListener('blur',()=>{input.value=current;close();});
 toggle.addEventListener('pointerdown',event=>event.preventDefault());
 toggle.addEventListener('click',()=>{if(!list.hidden){close();return;}input.focus();input.select();show();});
 return {update(paths,file){
  const changed=current!==file;files=paths;current=file;
  input.disabled=false;toggle.disabled=false;
  if(changed||document.activeElement!==input){input.value=file;close();}
  else if(!list.hidden)show(input.value===current?'':input.value);
 }};
}
