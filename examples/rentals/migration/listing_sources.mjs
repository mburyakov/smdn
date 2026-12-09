// Stable archive IDs keep independent sources separate from Bazaraki adverts.
export function isListingId(value) {return /^(?:\d+|bazaraki-\d+-\d{8}|facebook-\d+|website-[a-z0-9]+(?:-[a-z0-9]+)+)$/.test(String(value));}
export function sourceLabel(metadata) {
  if(metadata.source_platform==='facebook' || String(metadata.id).startsWith('facebook-'))return 'Facebook';
  if(metadata.source_platform==='website' || String(metadata.id).startsWith('website-'))return metadata.source_name || 'Сайт агентства';
  return 'Bazaraki';
}
export function displayListingId(id) {return String(id).replace(/^bazaraki-(\d+)-(\d{4})(\d{2})(\d{2})$/, '$1 · версия $4.$3.$2').replace(/^facebook-/, 'Facebook ').replace(/^website-/, '');}
export function compareListingIds(a,b) {return String(a).localeCompare(String(b),'en',{numeric:true});}
export function listingIdFromLine(line) {
  const archived=line.match(/\[архив\]\(bazaraki-archive\/([^/]+)\/record\.md\)/i)?.[1];
  if(isListingId(archived))return archived;
  return line.match(/bazaraki\.com\/adv\/(\d+)_/)?.[1]
    || (line.match(/facebook\.com\/(?:marketplace\/item\/|groups\/\d+\/permalink\/)(\d+)/)?.[1] ? 'facebook-'+line.match(/facebook\.com\/(?:marketplace\/item\/|groups\/\d+\/permalink\/)(\d+)/)[1] : null);
}
