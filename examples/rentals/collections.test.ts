import assert from 'node:assert/strict';
import test from 'node:test';
import {mkdtemp, mkdir, readFile, writeFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {buildCollections} from './collections.js';
import {parseDocument} from './documents.js';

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
