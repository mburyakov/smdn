import {assertValid, plainText} from 'smdn/ann';
import {parseAnnotations} from 'smdn/adapters/markdown-it';
import {resolvePath} from '../cards/paths.js';
import type {Criteria} from './model.js';

export function readCriteria(source: string): Criteria {
    const annotations = assertValid(parseAnnotations(source)).annotations;
    const first = (name: string) => annotations.find(a => a.name === name);
    return {
        maximumPrice: first('maximum-price') ? plainText(first('maximum-price')!) : undefined,
        excludeFloor: annotations.filter(a => a.name === 'exclude-floor').map(plainText),
        areaPattern: first('area-pattern') ? plainText(first('area-pattern')!) : undefined,
        timeZone: first('time-zone') ? plainText(first('time-zone')!) : 'UTC'
    };
}

export function readQuery(source: string, file: string) {
    const annotations = assertValid(parseAnnotations(source.split(/^## Results\s*$/m)[0]!)).annotations;
    const first = (name: string) => annotations.find(a => a.name === 'query-' + name);
    const text = (name: string) => first(name) ? plainText(first(name)!) : '';
    const yes = (name: string) => ['true', 'да'].includes(text(name).toLowerCase());
    const sourceLink = first('source');
    const workValue = text('work').toLowerCase();
    const work = ({ever: 'ever', 'были в работе': 'ever', never: 'never', 'не были в работе': 'never', current: 'current', 'сейчас в работе': 'current'} as Record<string, string>)[workValue] ?? '';
    if (workValue && !work) throw new Error('Неизвестный query-work: ' + text('work'));
    const expansionCandidates = annotations.filter(a => a.name === 'query-zone-expansion-candidate').map(a => {
        const target = a.url ? resolvePath(file, decodeURIComponent(a.url)) : '';
        if (!/^listings\/[^/]+\/index\.md$/.test(target)) throw new Error('query-zone-expansion-candidate должен вести на карточку публикации');
        return target;
    });
    return {
        enabled: annotations.some(a => a.name.startsWith('query-')),
        active: yes('active'),
        rejected: yes('automatic-rejected'),
        bedrooms: text('bedrooms'),
        excludeBedrooms: annotations.filter(a => a.name === 'query-exclude-bedrooms').map(plainText),
        source: sourceLink?.url ? resolvePath(file, decodeURIComponent(sourceLink.url)) : '',
        zone: text('zone'),
        includeUncertainZone: yes('zone-include-uncertain'),
        excludeFloors: annotations.filter(a => a.name === 'query-exclude-floor').map(plainText),
        status: text('status'),
        viewed: yes('viewed'),
        viewings: yes('viewings'),
        allViewings: ['all', 'все просмотры'].includes(text('viewings').toLowerCase()),
        work,
        unknown: yes('unknown-location'),
        criteria: yes('criteria'),
        region: yes('region'),
        regionZones: text('region-zones').split(/[\s,]+/).filter(Boolean),
        expansionCandidates,
        sort: text('sort'),
        months: text('available-within-months') ? Number(text('available-within-months')) : undefined
    };
}
