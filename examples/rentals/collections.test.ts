import assert from 'node:assert/strict';
import test from 'node:test';
import {mkdtemp, mkdir, readFile, writeFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {buildCollections} from './collections.js';
import {parseDocument} from './documents.js';

test('bedroom exclusions honor accepted studio layouts, retain unknowns and conflicts, and apply to expansion candidates', async () => {
 const root = await mkdtemp(join(tmpdir(), 'rental-studio-selection-'));
 try {
  await mkdir(join(root, 'collections'), {recursive: true});
  await mkdir(join(root, 'sources', 'agent'), {recursive: true});
  await writeFile(join(root, 'sources/agent/index.md'), '# Agent\n');
  const rows = [
   ['studio', '0', '', '', 'active'],
   ['accepted-studio', '1', '0', '', 'active'],
   ['one', '1', '', '', 'active'],
   ['unknown', '', '', '', 'active'],
   ['conflict', '0', '', '', 'active'],
   ['conflict-one', '1', '', 'conflict', 'active'],
   ['mixed', '0', '', '', 'active'],
   ['mixed-unknown', '', '', 'mixed', 'active'],
   ['live-one', '1', '', '', 'active'],
   ['closed-studio', '0', '', 'live-one', 'closed']
  ];
  for (const [id, bedrooms, accepted, duplicate, status] of rows) {
   await mkdir(join(root, 'listings', id!), {recursive: true});
   await writeFile(join(root, `listings/${id}/index.md`), `# ${id}\n\n[${status}](smdn: "status") [Agent](../../sources/agent/index.md "smdn:source") ${accepted ? `[${accepted}](smdn: "object-bedrooms")` : ''} ${duplicate ? `[Main](../${duplicate}/index.md "smdn:duplicate")` : ''}\n\n### [Source](https://example.test/${id} "smdn:url")\n\n[EUR 1650 per month](smdn: "price") ${bedrooms ? `[${bedrooms}](smdn: "bedrooms")` : ''}\n\n### Comments\n`);
  }
  const candidate = '[Studio](../listings/accepted-studio/index.md "smdn:query-zone-expansion-candidate")';
  for (const [name, filter] of [['main', '[0](smdn: "query-exclude-bedrooms")'], ['all', '[price](smdn: "query-sort")']]) {
   await writeFile(join(root, `collections/${name}.md`), `# ${name}\n\n${candidate}\n\n${filter}\n\n## Results\n\n[smdn-collections]: smdn:generated\n`);
  }
  await buildCollections(root);
  const ids = async (name: string) => new Set(parseDocument(await readFile(join(root, `collections/${name}.md`), 'utf8'), `collections/${name}.md`).cards.filter(c => c.use).map(c => c.targetIdentity));
  assert.deepEqual(await ids('main'), new Set(['one', 'unknown', 'conflict', 'mixed', 'live-one']));
  assert.deepEqual(await ids('all'), new Set(['studio', 'accepted-studio', 'one', 'unknown', 'conflict', 'mixed', 'live-one']));
  assert.equal((await buildCollections(root)).written.length, 0);
 } finally {await rm(root, {recursive: true, force: true});}
});

test('work selections distinguish research from personal work and retain closed and rejected history across duplicates', async () => {
 const root = await mkdtemp(join(tmpdir(), 'rental-work-selections-'));
 try {
  await mkdir(join(root, 'collections'), {recursive: true});
  await mkdir(join(root, 'sources', 'agent'), {recursive: true});
  await writeFile(join(root, 'sources/agent/index.md'), '# Agent\n');
  const records = [
   ['fresh', '', 'Проверены фото; точный дом не установлен.', 'active'],
   ['placeholder', '', '> ## Комментарии пользователя\n> - комментарий:\n> - URL: https://example.test/placeholder\n> - Статус архива: сохранён.', 'active'],
   ['price-research', '', '> ## Анализ и переписка · 31.10.2026\n> Антиметка цены приведена к €3000.', 'active'],
   ['comment', '', '[Хочу уточнить условия](smdn: "user-comment").', 'active'],
   ['historical-comment', '', '> ## Комментарии пользователя\n> - Нравится вид из окна.', 'active'],
   ['inline-comment', '', '11.12.2026 — пользователь уточнил: квартира 301, просмотра не было.', 'active'],
   ['reply', '[awaiting_reply](smdn: "object-status")', '', 'active'],
   ['closed', '', '[Сообщения агента](smdn: "correspondence")', 'closed'],
   ['unknown', '', '### Переписка\n\nЖдём ответа агента.', 'unknown'],
   ['viewed', '[viewed](smdn: "object-status")', '', 'active'],
   ['continued', '[Был просмотр, ещё в работе](smdn: "object-status")', '', 'active'],
   ['viewed-reply', '[needs_reply](smdn: "object-status") [да](smdn: "object-viewed")', '', 'active'],
   ['rejected', '[manual_rejected](smdn: "object-status") [да](smdn: "object-viewed")', '', 'active'],
   ['seasonal', '[short_term](smdn: "object-status")', '', 'active'],
   ['primary', '', '', 'closed'],
   ['duplicate', '[Primary](../primary/index.md "smdn:duplicate")', '### Переписка\n\nАгент ответил.', 'active'],
   ['upcoming', '[viewing_scheduled](smdn: "object-status") [2026-12-14T10:00:00+02:00](smdn: "object-viewing-at")', '', 'active'],
   ['past', '[viewing_scheduled](smdn: "object-status") [2026-12-12T10:00:00+02:00](smdn: "object-viewing-at")', '', 'active']
  ];
  for (const [id, summary, comments, status] of records) {
   await mkdir(join(root, 'listings', id!), {recursive: true});
   await writeFile(join(root, `listings/${id}/index.md`), `# ${id}\n\n[${status}](smdn: "status") [Agent](../../sources/agent/index.md "smdn:source") ${summary}\n\n### [Source](https://example.test/${id} "smdn:url")\n\n[EUR 1800 per month](smdn: "price")\n\n### Comments\n\n${comments}\n`);
  }
  for (const work of ['ever', 'never', 'current']) await writeFile(join(root, `collections/${work}.md`), `# ${work}\n\n[${work}](smdn: "query-work")\n\n## Results\n\n[smdn-collections]: smdn:generated\n`);
  await writeFile(join(root, 'collections/viewings.md'), '# Просмотры\n\n[all](smdn: "query-viewings")\n\n## Results\n\n[smdn-collections]: smdn:generated\n');
  const now = new Date('2026-12-13T10:00:00Z');
  await buildCollections(root, {now});
  const selected = async (name: string) => new Set(parseDocument(await readFile(join(root, `collections/${name}.md`), 'utf8'), `collections/${name}.md`).cards.map(c => c.targetIdentity));
  assert.deepEqual(await selected('never'), new Set(['fresh', 'placeholder', 'price-research']));
  assert.deepEqual(await selected('current'), new Set(['comment', 'historical-comment', 'inline-comment', 'reply', 'continued', 'primary', 'upcoming', 'past']));
  assert.deepEqual(await selected('ever'), new Set(['comment', 'historical-comment', 'inline-comment', 'reply', 'closed', 'unknown', 'viewed', 'continued', 'viewed-reply', 'rejected', 'seasonal', 'primary', 'upcoming', 'past']));
  const viewings = await readFile(join(root, 'collections/viewings.md'), 'utf8');
  assert.match(viewings, /### Предстоящие просмотры\n\n- \[upcoming\]/);
  assert.match(viewings, /### Результат просмотра требует уточнения\n\n- \[past\]/);
  assert.deepEqual(await selected('viewings'), new Set(['viewed', 'continued', 'viewed-reply', 'rejected', 'upcoming', 'past']));
  const repeated = await buildCollections(root, {now});
  assert.equal(repeated.written.length, 0);
  const commentFile = join(root, 'listings/comment/index.md');
  const original = await readFile(commentFile, 'utf8');
  await writeFile(commentFile, original.replace('[active]', '[closed]'));
  await buildCollections(root, {now});
  assert.equal((await selected('current')).has('comment'), false);
  assert.equal((await selected('ever')).has('comment'), true);
  assert.equal((await selected('never')).has('comment'), false);
 } finally {await rm(root, {recursive: true, force: true});}
});

test('a date-only viewing stays upcoming throughout its workspace calendar day while exact times retain their cutoff', async () => {
 const root = await mkdtemp(join(tmpdir(), 'rental-viewing-calendar-'));
 try {
  await mkdir(join(root, 'collections'), {recursive: true});
  await mkdir(join(root, 'sources', 'agent'), {recursive: true});
  await writeFile(join(root, 'sources/agent/index.md'), '# Agent\n');
  await writeFile(join(root, 'rules.md'), '[Asia/Nicosia](smdn: "time-zone")\n');
  for (const [id, at] of [['day', '2026-12-19'], ['exact', '2026-12-19T12:00:00+02:00']]) {
   await mkdir(join(root, `listings/${id}`), {recursive: true});
   await writeFile(join(root, `listings/${id}/index.md`), `# ${id}\n\n[Agent](../../sources/agent/index.md "smdn:source") [viewing_scheduled](smdn: "object-status") [${at}](smdn: "object-viewing-at")\n\n### [Source](https://example.test/${id} "smdn:url")\n\n### Comments\n`);
  }
  await writeFile(join(root, 'collections/viewings.md'), '# Просмотры\n\n[all](smdn: "query-viewings")\n\n## Results\n\n[smdn-collections]: smdn:generated\n');
  for (const [now, expected] of [
   ['2026-12-18T22:30:00Z', ['day', 'exact']],
   ['2026-12-19T08:00:00Z', ['day', 'exact']],
   ['2026-12-19T10:01:00Z', ['day']],
   ['2026-12-19T22:01:00Z', []]
  ] as const) {
   await buildCollections(root, {now: new Date(now)});
   const output = await readFile(join(root, 'collections/viewings.md'), 'utf8');
   const upcoming = output.split('### Предстоящие просмотры')[1]!.split('### Результат просмотра')[0]!;
   assert.deepEqual([...upcoming.matchAll(/listings\/([^/]+)\/index\.md/g)].map(m => m[1]), [...expected], now);
   assert.equal(parseDocument(output, 'collections/viewings.md').cards.length, 2);
  }
 } finally {await rm(root, {recursive: true, force: true});}
});

test('a floor exclusion covers closed offers, keeps unknown and conflicting floors and honors an accepted floor', async () => {
 const root = await mkdtemp(join(tmpdir(), 'rental-floor-selection-'));
 try {
  await mkdir(join(root, 'collections'), {recursive: true});
  await mkdir(join(root, 'sources', 'agent'), {recursive: true});
  await writeFile(join(root, 'sources/agent/index.md'), '# Agent\n');
  const rows = [
   ['upper', '1st', '', ''], ['ground', 'Ground floor', '', ''], ['zero', '0', '', ''], ['unknown', '', '', ''],
   ['conflict', 'Ground floor', '', ''], ['conflict-upper', '1st', 'conflict', ''],
   ['accepted', '', '', '[Ground floor](smdn: "floor")'], ['accepted-upper', '1st', 'accepted', ''],
   ['closed-ground', 'Ground floor', '', ''], ['closed-upper', '1st', '', ''], ['closed-unknown', '', '', ''],
   ['closed-conflict', 'Ground floor', '', ''], ['closed-conflict-upper', '1st', 'closed-conflict', ''],
   ['live-upper', '1st', '', ''], ['closed-old-ground', 'Ground floor', 'live-upper', '']
  ];
  for (const [id, floor, duplicate, accepted] of rows) {
   await mkdir(join(root, 'listings', id!), {recursive: true});
   await writeFile(join(root, `listings/${id}/index.md`), `# ${id}\n\n[${id!.startsWith('closed-') ? 'closed' : 'active'}](smdn: "status") [Agent](../../sources/agent/index.md "smdn:source") ${duplicate ? `[Primary](../${duplicate}/index.md "smdn:duplicate")` : ''}\n\n### [Source](https://example.test/${id} "smdn:url")\n\n[EUR 2500 per month](smdn: "price") ${floor ? `[${floor}](smdn: "floor")` : ''}\n\n### Comments\n\n${accepted}\n`);
  }
  const file = 'collections/upper.md';
  await writeFile(join(root, file), '# Upper floors\n\n[Ground floor](smdn: "query-exclude-floor")\n\n## Results\n\n[smdn-collections]: smdn:generated\n');
  await buildCollections(root);
  const ids = parseDocument(await readFile(join(root, file), 'utf8'), file).cards.map(c => c.targetIdentity);
  assert.deepEqual(new Set(ids), new Set(['upper', 'unknown', 'conflict', 'closed-upper', 'closed-unknown', 'closed-conflict', 'live-upper']));
 } finally {await rm(root, {recursive: true, force: true});}
});

test('a zone can include uncertain candidates without treating them as confirmed', async () => {
 const root = await mkdtemp(join(tmpdir(), 'rental-zone-candidates-'));
 try {
  await mkdir(join(root, 'collections'), {recursive: true});
  await mkdir(join(root, 'sources', 'agent'), {recursive: true});
  await writeFile(join(root, 'sources/agent/index.md'), '# Agent\n');
  await writeFile(join(root, 'zones.geojson'), JSON.stringify({type: 'FeatureCollection', features: [{type: 'Feature', properties: {id: 'coast', name: 'Coast'}, geometry: {type: 'Polygon', coordinates: [[[0,0],[1,0],[1,1],[0,1],[0,0]]]}}]}));
  for (const [id, lon, certainty] of [['confirmed', 0.5, 'confirmed'], ['candidate', 0.5, 'unverified'], ['outside', 3, 'confirmed']] as const) {
   await mkdir(join(root, 'listings', id), {recursive: true});
   await writeFile(join(root, `listings/${id}/index.md`), `# ${id}\n\n[active](smdn: "status") [${certainty}](smdn: "location-status") [Agent](../../sources/agent/index.md "smdn:source")\n\n### [Source](https://example.test/${id} "smdn:url")\n\n[Point](geo:0.5,${lon} "smdn:location")\n\n### Comments\n`);
  }
  const file = 'collections/coast.md';
  const definition = '# Coast\n\n[coast](smdn: "query-zone")\n\n## Results\n\n[smdn-collections]: smdn:generated\n';
  await writeFile(join(root, file), definition);
  await buildCollections(root);
  assert.deepEqual(parseDocument(await readFile(join(root, file), 'utf8'), file).cards.map(c => c.targetIdentity), ['confirmed']);
  await writeFile(join(root, file), definition.replace('## Results', '[да](smdn: "query-zone-include-uncertain")\n\n## Results'));
  await buildCollections(root);
  const text = await readFile(join(root, file), 'utf8');
  assert.deepEqual(parseDocument(text, file).cards.map(c => c.targetIdentity), ['confirmed', 'candidate']);
  assert.match(text, /### Местоположение требует проверки\n\n- \[candidate\]/);
  const repeated = await buildCollections(root);
  assert.equal(repeated.written.length, 0);
 } finally {await rm(root, {recursive: true, force: true});}
});

test('a zone retains its worked apartments after location correction, including a previous duplicate', async () => {
 const root = await mkdtemp(join(tmpdir(), 'rental-zone-work-retention-'));
 try {
  await mkdir(join(root, 'collections'), {recursive: true});
  await mkdir(join(root, 'sources/agent'), {recursive: true});
  await writeFile(join(root, 'sources/agent/index.md'), '# Agent\n');
  await writeFile(join(root, 'zones.geojson'), JSON.stringify({type: 'FeatureCollection', features: [{type: 'Feature', properties: {id: 'coast', name: 'Coast'}, geometry: {type: 'Polygon', coordinates: [[[0,0],[1,0],[1,1],[0,1],[0,0]]]}}]}));
  const record = (id: string, {summary = '', comments = '', floor = '1st', status = 'active', lon = 0.5} = {}) => `# ${id}\n\n[${status}](smdn: "status") [unverified](smdn: "location-status") [Agent](../../sources/agent/index.md "smdn:source") ${summary}\n\n### [Source](https://example.test/${id} "smdn:url")\n\n[EUR 1800 per month](smdn: "price") [${floor}](smdn: "floor") [Point](geo:0.5,${lon} "smdn:location")\n\n### Comments\n\n${comments}\n`;
  const records = {
   contact: record('contact', {summary: '[needs_reply](smdn: "object-status") — перезвонить утром.'}),
   comment: record('comment', {comments: '[Хочу посмотреть](smdn: "user-comment").'}),
   alias: record('alias', {comments: '[Диалог](smdn: "correspondence").'}),
   research: record('research', {comments: 'Проверены фотографии, фасад пока не найден.'}),
   ground: record('ground', {comments: '[Хочу посмотреть](smdn: "user-comment").'}),
   closed: record('closed', {comments: '[Хочу посмотреть](smdn: "user-comment").'}),
   elsewhere: record('elsewhere', {lon: 4, comments: '[Хочу посмотреть](smdn: "user-comment").'})
  };
  for (const [id, source] of Object.entries(records)) {
   await mkdir(join(root, 'listings', id), {recursive: true});
   await writeFile(join(root, `listings/${id}/index.md`), source);
  }
  const file = 'collections/coast.md';
  const definition = '# Coast\n\n[coast](smdn: "query-zone") [да](smdn: "query-zone-include-uncertain") [да](smdn: "query-active") [Ground floor](smdn: "query-exclude-floor")\n\n## Results\n\n[smdn-collections]: smdn:generated\n';
  const selected = async (path = file) => parseDocument(await readFile(join(root, path), 'utf8'), path).cards.map(c => c.targetIdentity);
  await writeFile(join(root, file), definition);
  await buildCollections(root);
  assert.deepEqual(new Set(await selected()), new Set(['contact', 'comment', 'alias', 'research', 'ground', 'closed']));
  await writeFile(join(root, 'collections/other.md'), definition);
  await writeFile(join(root, 'collections/strict.md'), '# Strict\n\n[coast](smdn: "query-zone")\n\n## Results\n\n- [contact](../listings/contact/index.md "smdn:use")\n\n[smdn-collections]: smdn:generated\n');
  const accepted = '[Accepted point](geo:0.5,3 "smdn:object-location") [дом](smdn: "object-location-precision")';
  for (const [id, original] of Object.entries(records)) {
   if (id === 'alias' || id === 'elsewhere') continue;
   const corrected = original.replace('[active]', id === 'closed' ? '[closed]' : '[active]').replace('[1st]', id === 'ground' ? '[Ground floor]' : '[1st]').replace('[unverified]', accepted + ' [unverified]');
   await writeFile(join(root, `listings/${id}/index.md`), corrected);
  }
  await mkdir(join(root, 'listings/new-primary'), {recursive: true});
  await writeFile(join(root, 'listings/new-primary/index.md'), record('new-primary', {summary: accepted, lon: 3}));
  await writeFile(join(root, 'listings/alias/index.md'), records.alias.replace('[active]', '[active] [Main](../new-primary/index.md "smdn:duplicate")'));
  await buildCollections(root);
  assert.deepEqual(new Set(await selected()), new Set(['contact', 'comment', 'new-primary']));
  assert.deepEqual(await selected('collections/strict.md'), ['contact']);
  assert.deepEqual(await selected('collections/other.md'), []);
  const text = await readFile(join(root, file), 'utf8');
  const [geographic, kept] = text.split('### В работе после уточнения локации');
  assert(kept?.includes('../listings/new-primary/index.md'));
  assert(!geographic?.includes('smdn:use'));
  assert.match(await readFile(join(root, 'listings/contact/index.md'), 'utf8'), /geo:0\.5,3/);
  const repeated = await buildCollections(root);
  assert.equal(repeated.written.length, 0);
 } finally {await rm(root, {recursive: true, force: true});}
});

test('explicit research candidates extend a geographic selection across duplicate IDs without changing other filters', async () => {
 const root = await mkdtemp(join(tmpdir(), 'rental-zone-expansion-'));
 try {
  await mkdir(join(root, 'collections'), {recursive: true});
  await mkdir(join(root, 'sources/agent'), {recursive: true});
  await writeFile(join(root, 'sources/agent/index.md'), '# Agent\n');
  await writeFile(join(root, 'rules.md'), '[EUR 2000 per month](smdn: "maximum-price")');
  const zones = JSON.stringify({type: 'FeatureCollection', features: [{type: 'Feature', properties: {id: 'coast'}, geometry: {type: 'Polygon', coordinates: [[[0,0],[1,0],[1,1],[0,1],[0,0]]]}}]});
  await writeFile(join(root, 'zones.geojson'), zones);
  const record = (id: string, summary = '', floor = '1st', price = '1800', status = 'active') => `# ${id}\n\n[${status}](smdn: "status") [confirmed](smdn: "location-status") [Agent](../../sources/agent/index.md "smdn:source") ${summary}\n\n### [Source](https://example.test/${id} "smdn:url")\n\n[EUR ${price} per month](smdn: "price") [${floor}](smdn: "floor") [Point](geo:0.5,3 "smdn:location")\n\n### Comments\n\nИсследование без переписки или личного решения.\n`;
  const records = {
   requested: record('requested'),
   alias: record('alias', '[Main](../requested/index.md "smdn:duplicate")'),
   research: record('research'),
   ground: record('ground', '', 'Ground floor'),
   expensive: record('expensive', '', '1st', '2500'),
   closed: record('closed', '', '1st', '1800', 'closed')
  };
  for (const [id, source] of Object.entries(records)) {
   await mkdir(join(root, 'listings', id), {recursive: true});
   await writeFile(join(root, `listings/${id}/index.md`), source);
  }
  const definition = '# Coast\n\n[coast](smdn: "query-zone") [да](smdn: "query-active") [да](smdn: "query-criteria") [Ground floor](smdn: "query-exclude-floor")\n\n';
  const candidates = ['alias', 'ground', 'expensive', 'closed'].map(id => `[${id}](../listings/${id}/index.md "smdn:query-zone-expansion-candidate")`).join(', ');
  const marker = '\n\n## Results\n\n[smdn-collections]: smdn:generated\n';
  await writeFile(join(root, 'collections/coast.md'), definition + candidates + marker);
  await writeFile(join(root, 'collections/other.md'), definition + marker);
  await buildCollections(root);
  const result = await readFile(join(root, 'collections/coast.md'), 'utf8');
  assert.deepEqual(parseDocument(result, 'collections/coast.md').cards.map(c => c.targetIdentity), ['requested']);
  assert.match(result, /### Кандидаты на расширение зоны\n\n- \[requested\]/);
  assert.deepEqual(parseDocument(await readFile(join(root, 'collections/other.md'), 'utf8'), 'collections/other.md').cards, []);
  assert.equal(await readFile(join(root, 'zones.geojson'), 'utf8'), zones);
  const repeated = await buildCollections(root);
  assert.equal(repeated.written.length, 0);
 } finally {await rm(root, {recursive: true, force: true});}
});

test('maintenance builds persistent selections, preserves original notes and changes membership only when run',async()=>{
 const root=await mkdtemp(join(tmpdir(),'rental-collections-'));
 try{
  await mkdir(join(root,'listings'));
  await writeFile(join(root,'collections.json'),JSON.stringify({title:'Учебный каталог',timeZone:'UTC'}));
  const a='- [1](smdn: "id") [zone1](smdn: "section") [1400](smdn: "price") [2](smdn: "bedrooms")';
  const b='- [2](smdn: "id") [zone1](smdn: "section") [1100](smdn: "price") [2](smdn: "bedrooms") [Другой источник](smdn-ref:3 "duplicate")';
  await writeFile(join(root,'listings/1.md'),a);
  await writeFile(join(root,'listings/2.md'),b);
  await writeFile(join(root,'listings/3.md'),'- [3](smdn: "id") [zone1](smdn: "section")');
  const notes='# Критерии\n\nДословная заметка.\n';await writeFile(join(root,'index.md'),notes);
  const now=new Date('2026-12-06T12:00:00Z');
  const report=await buildCollections(root,{initialize:true,now});
  assert.equal(report.apartments,2);
  assert.equal(await readFile(join(root,'notes.md'),'utf8'),notes);
  const path='collections/custom.md';
  await buildCollections(root,{output:path,section:'zone1',status:'active',sort:'price',now});
  const original=await readFile(join(root,path),'utf8');
  assert.deepEqual(parseDocument(original,path).cards.map(card=>card.targetIdentity),['2','1']);
  await writeFile(join(root,'listings/2.md'),b+' [not_interested](smdn: "status") [Шум](smdn: "status-reason")');
  assert.equal(await readFile(join(root,path),'utf8'),original);
  await buildCollections(root,{output:path,section:'zone1',status:'active',sort:'price',now});
  assert.deepEqual(parseDocument(await readFile(join(root,path),'utf8'),path).cards.map(card=>card.targetIdentity),['1']);
  await buildCollections(root,{now});
  assert.match(await readFile(join(root,'collections/statistics.md'),'utf8'),/Шум: \*\*1\*\*/);
  assert.equal(await readFile(join(root,'notes.md'),'utf8'),notes);
  await writeFile(join(root,'listings/4.md'),'- [4](smdn: "id") [zone3](smdn: "section")');
  await buildCollections(root,{now});
  assert.deepEqual(parseDocument(await readFile(join(root,'collections/zone3.md'),'utf8'),'collections/zone3.md').cards.map(card=>card.targetIdentity),['4']);
  assert.match(await readFile(join(root,'index.md'),'utf8'),/collections\/zone3\.md/);
  const repeated=await buildCollections(root,{now});
  assert.equal(repeated.written.length,0);
  await writeFile(join(root,'mine.md'),'# Авторский файл');
  await assert.rejects(buildCollections(root,{output:'mine.md'}),/авторский/);
 }finally{await rm(root,{recursive:true,force:true});}
});

test('a map selection excludes price rejects, over-budget offers and ground floor, retains other live offers and groups duplicates',async()=>{
 const root=await mkdtemp(join(tmpdir(),'rental-map-'));
 try{
  await mkdir(join(root,'listings'));
  await writeFile(join(root,'collections.json'),JSON.stringify({mapCollection:{file:'collections/paphos-map.md',title:'Пафос',areaPattern:'paphos',floorPattern:'^(ground floor|0)$',excludedReasons:['ground_floor','price'],maximumPrice:2000,priceCurrency:'EUR'}}));
  const records:Record<string,string>={
   '1':'[Paphos — Tala](smdn: "address") [not_interested](smdn: "status") [geography](smdn: "exclusion")',
   '2':'[Paphos](smdn: "address") [Ground floor](smdn: "floor")',
   '3':'[Paphos](smdn: "address") [rented](smdn: "status")',
   '4':'[Paphos](smdn: "address") [true](smdn: "source-closed")',
   '5':'[Limassol](smdn: "address")',
   '6':'[Paphos](smdn: "address") [viewed](smdn: "status") [5000](smdn: "price") [price](smdn: "exclusion")',
   '7':'[Paphos](smdn: "address") [Другой источник](smdn-ref:8 "duplicate") [true](smdn: "source-closed")',
   '8':'[Paphos](smdn: "address")',
   '9':'[Paphos](smdn: "address") [0](smdn: "floor")',
   '10':'[Paphos](smdn: "address") [ground_floor](smdn: "exclusion")',
   '11':'[Paphos](smdn: "address") [2001](smdn: "price") [EUR](smdn: "currency")',
   '12':'[Paphos](smdn: "address") [2000](smdn: "price") [EUR](smdn: "currency")',
   '13':'[Paphos](smdn: "address") [5000](smdn: "price") [JPY](smdn: "currency")',
   '14':'[Paphos](smdn: "address") [2200](smdn: "price") [EUR](smdn: "currency") [Другой источник](smdn-ref:15 "duplicate")',
   '15':'[Paphos](smdn: "address") [1900](smdn: "price") [EUR](smdn: "currency")',
   '16':'[Paphos](smdn: "address") [2200](smdn: "price") [EUR](smdn: "currency") [Другой источник](smdn-ref:17 "duplicate")',
   '17':'[Paphos](smdn: "address") [1900](smdn: "price") [EUR](smdn: "currency") [true](smdn: "source-closed")',
  };
  for(const[id,props]of Object.entries(records))await writeFile(join(root,`listings/${id}.md`),`- [${id}](smdn: "id") ${props}\n`);
  await buildCollections(root,{now:new Date('2026-12-08T12:00:00Z')});
  const path='collections/paphos-map.md',text=await readFile(join(root,path),'utf8');
  assert.deepEqual(new Set(parseDocument(text,path).cards.map(c=>c.targetIdentity)),new Set(['1','7','12','13','14']));
  assert.match(await readFile(join(root,'index.md'),'utf8'),/collections\/paphos-map\.md/);
 }finally{await rm(root,{recursive:true,force:true});}
});

test('maintenance settings support another country, named sections, currency and availability rules without code changes',async()=>{
 const root=await mkdtemp(join(tmpdir(),'rental-japan-'));
 try{
  await mkdir(join(root,'listings'));
  await writeFile(join(root,'collections.json'),JSON.stringify({title:'東京の賃貸',timeZone:'Asia/Tokyo',sections:[{id:'sumida',title:'墨田区',availableWithinMonths:1,sort:'date'}],mapCollection:{file:'collections/tokyo.md',title:'東京',areaPattern:'東京',floorPattern:'^1F$'}}));
  await writeFile(join(root,'listings/1.md'),'- [1](smdn: "id") [sumida](smdn: "section") [東京](smdn: "address") [JPY](smdn: "currency") [150000](smdn: "price") [2027-01-15](smdn: "available-from")');
  await writeFile(join(root,'listings/2.md'),'- [2](smdn: "id") [sumida](smdn: "section") [東京](smdn: "address") [1F](smdn: "floor") [2027-03-01](smdn: "available-from")');
  await buildCollections(root,{now:new Date('2026-12-31T23:30:00Z')});
  assert.match(await readFile(join(root,'index.md'),'utf8'),/^# 東京の賃貸/);
  const section=await readFile(join(root,'collections/sumida.md'),'utf8');
  assert.deepEqual(parseDocument(section,'collections/sumida.md').cards.map(c=>c.targetIdentity),['1']);
  assert.match(section,/2027-02-01/);assert.match(section,/JPY|¥|￥/);assert.doesNotMatch(section,/€/);
  const path='collections/tokyo.md';assert.deepEqual(parseDocument(await readFile(join(root,path),'utf8'),path).cards.map(c=>c.targetIdentity),['1']);
 }finally{await rm(root,{recursive:true,force:true});}
});

test('a region selection keeps its geographic fallback within the configured city zones', async () => {
 const root = await mkdtemp(join(tmpdir(), 'rental-city-zones-'));
 try {
  await mkdir(join(root, 'collections'), {recursive: true});
  await mkdir(join(root, 'sources', 'agent'), {recursive: true});
  await writeFile(join(root, 'sources/agent/index.md'), '# Agent\n');
  await writeFile(join(root, 'rules.md'), '[paphos](smdn: "area-pattern")\n');
  const zone = (id: string, x: number) => ({type: 'Feature', properties: {id, name: id}, geometry: {type: 'Polygon', coordinates: [[[x, 0], [x + 1, 0], [x + 1, 1], [x, 1], [x, 0]]]}});
  await writeFile(join(root, 'zones.geojson'), JSON.stringify({type: 'FeatureCollection', features: [zone('paphos', 0), zone('limassol', 2)]}));
  for (const [id, address, lon] of [['known', 'Paphos', 4], ['local', 'Street only', 0.5], ['other-city', 'Limassol', 2.5]] as const) {
   await mkdir(join(root, 'listings', id), {recursive: true});
   await writeFile(join(root, `listings/${id}/index.md`), `# ${id}\n\n[active](smdn: "status") [Agent](../../sources/agent/index.md "smdn:source")\n\n### [Source](https://example.test/${id} "smdn:url")\n\n[${address}](smdn: "address") [geo:0.5,${lon}](geo:0.5,${lon} "smdn:location")\n\n### Comments\n`);
  }
  const file = 'collections/city.md';
  const definition = '# City\n\n[да](smdn: "query-region") [paphos, district-two](smdn: "query-region-zones")\n\n## Results\n\n[smdn-collections]: smdn:generated\n';
  await writeFile(join(root, file), definition);
  await buildCollections(root);
  const ids = () => readFile(join(root, file), 'utf8').then(text => parseDocument(text, file).cards.map(c => c.targetIdentity));
  assert.deepEqual(new Set(await ids()), new Set(['known', 'local']));
  await writeFile(join(root, file), definition.replace('[paphos, district-two](smdn: "query-region-zones")', ''));
  await buildCollections(root);
  assert.deepEqual(new Set(await ids()), new Set(['known', 'local', 'other-city']));
 } finally {await rm(root, {recursive: true, force: true});}
});
