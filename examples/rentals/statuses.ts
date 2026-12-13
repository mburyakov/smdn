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
    awaiting_reply: '#2563eb',
    needs_reply: '#d97706',
    viewing_scheduled: '#9333ea',
    viewed: '#168366',
    viewed_in_progress: '#0891b2',
    manual_rejected: '#78716c',
    short_term: '#db2777',
    unavailable: '#475569'
};

/** Accept both saved codes and authored labels, including historical annotations. */
export function objectStatusColor(value: string): string | undefined {
    const text = value.trim().toLocaleLowerCase();
    const code = Object.keys(objectLabels).find(key => key === text || objectLabels[key]!.toLocaleLowerCase() === text);
    return code && code !== 'none' ? objectColors[code] : undefined;
}
