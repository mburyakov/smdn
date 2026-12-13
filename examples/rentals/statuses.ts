export const objectLabels: Record<string, string> = {
    none: 'Без решения',
    awaiting_reply: 'Ждём ответа',
    needs_reply: 'Нужно ответить',
    viewing_scheduled: 'Просмотр согласован',
    viewed: 'Просмотр состоялся',
    viewed_in_progress: 'Был просмотр, ещё в работе',
    manual_rejected: 'Неинтересно вручную',
    short_term: 'Краткосрочное',
    unavailable: 'Квартира недоступна'
};

export const objectColors: Record<string, string> = {
    none: '#64748b',
    awaiting_reply: '#ffe600',
    needs_reply: '#ff2020',
    viewing_scheduled: '#00df40',
    viewed: '#2444b8',
    viewed_in_progress: '#00a2ff',
    manual_rejected: '#000000',
    short_term: '#e600c8',
    unavailable: '#94a3b8'
};

/** Accept both saved codes and authored labels, including historical annotations. */
export function objectStatusColor(value: string): string | undefined {
    const text = value.trim().toLocaleLowerCase();
    const code = Object.keys(objectLabels).find(key => key === text || objectLabels[key]!.toLocaleLowerCase() === text);
    return code && code !== 'none' ? objectColors[code] : undefined;
}
