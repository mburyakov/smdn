export const escapeHTML=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
function inline(text) {
 const tokens=[];const token=html=>`\u0000${tokens.push(html)-1}\u0000`;
 text=String(text).replace(/`([^`]+)`/g,(_,x)=>token(`<code>${escapeHTML(x)}</code>`));
 text=text.replace(/\[([^\]]+)\]\(([^\s)]+)\)/g,(_,label,url)=>{
  if(/^(?!https?:)[a-z][a-z0-9+.-]*:/i.test(url)||url.startsWith('//'))return label;
  return token(`<a href="${escapeHTML(url)}"${/^https?:/.test(url)?' target="_blank" rel="noreferrer"':''}>${escapeHTML(label)}</a>`);
 });
 return escapeHTML(text).replace(/\*\*([^*]+)\*\*/g,'<strong>$1</strong>').replace(/~~([^~]+)~~/g,'<s>$1</s>').replace(/\u0000(\d+)\u0000/g,(_,i)=>tokens[Number(i)]||'');
}
export function renderMarkdown(text) {
 let output='',list=false,fence=false;
 const close=()=>{if(list){output+='</ul>';list=false;}};
 for(const line of String(text).split('\n')) {
  if(/^```/.test(line)){close();output+=fence?'</code></pre>':'<pre><code>';fence=!fence;continue;}
  if(fence){output+=escapeHTML(line)+'\n';continue;}
  const heading=line.match(/^(#{1,6})\s+(.+)/);
  if(heading){close();output+=`<h${heading[1].length}>${inline(heading[2])}</h${heading[1].length}>`;continue;}
  const bullet=line.match(/^\s*[-*]\s+(.+)/);
  if(bullet){if(!list){output+='<ul>';list=true;}output+=`<li>${inline(bullet[1])}</li>`;continue;}
  close();if(line.trim())output+=`<p>${inline(line)}</p>`;
 }
 close();if(fence)output+='</code></pre>';return output;
}
