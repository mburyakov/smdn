import {listingIdFromLine} from './listing_sources.mjs';
export function commentKey(value) {
  return String(value || '').replace(/^(?:\s*комментарий:\s*)+/i,'').trim().toLocaleLowerCase('ru').replace(/[.!?]+$/, '').replace(/\s+/g,' ');
}

export function mergeComments(existing, incoming) {
  const values=[...existing,...incoming];
  const result=[];
  for (const value of values) {
    const text=String(value || '').replace(/^(?:\s*комментарий:\s*)+/i,'').trim();
    const key=commentKey(text);
    if (!key || result.some(x=>commentKey(x)===key)) continue;
    // Older index rows split multiline reports into standalone paragraphs.
    // Keep the complete original report instead of displaying its fragments twice.
    if(values.some(original=>commentKey(original)!==key && String(original).split(/\r?\n\s*\r?\n/).length>1
      && String(original).split(/\r?\n\s*\r?\n/).some(paragraph=>commentKey(paragraph)===key)))continue;
    result.push(text);
  }
  return result;
}

export function inlineComments(comments) {
  return comments.map(text=>String(text).replace(/\s*\r?\n\s*/g,' ')).join(' | ');
}

export function commentsFromWorkingIndex(text) {
  const byId=new Map();
  let currentId=null;
  for (const line of text.split('\n')) {
    const id=listingIdFromLine(line);
    if (/^#/.test(line)) currentId=null;
    if (!id) {
      // Preserve standalone notes as well as inline notes.
      if(currentId && line.trim()) {
        const note=line.trim().replace(/^(?:[-*]\s+)?\*{0,2}Комментарий\*{0,2}:?\*{0,2}\s*/i,'').trim();
        if(note)byId.set(currentId,mergeComments(byId.get(currentId)||[],[note]));
      }
      continue;
    }
    currentId=id;
    const match=line.match(/(?:^|\s·\s)\*{0,2}комментарий\*{0,2}:\*{0,2}\s*(.*?)(?=\s·\s\[архив\]|$)/i);
    const afterArchive=line.match(/\[архив\]\([^)]*\)\s*(?:[·—-]\s*)?(.+?)\s*$/i)?.[1];
    const comments=[
      ...(match ? match[1].split(/\s+\|\s+/) : []),
      ...(afterArchive ? [afterArchive] : []),
    ].map(x=>x.trim()).filter(Boolean);
    if (!comments.length) continue;
    byId.set(id,mergeComments(byId.get(id)||[],comments));
  }
  return byId;
}
