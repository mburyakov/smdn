/** Read-only browser action. Serialize this function into browser_evaluate; no imports in the page. */
export function captureWhatsApp(options = {}) {
    if (location.hostname !== 'web.whatsapp.com') throw new Error('Open WhatsApp Web first');
    const capturedAt = new Date().toISOString();
    const scrollState = element => element ? {
        top: element.scrollTop, height: element.scrollHeight, viewport: element.clientHeight,
        atBottom: element.scrollTop + element.clientHeight >= element.scrollHeight - 8
    } : null;
    if (options.mode === 'list') {
        const side = document.querySelector('#pane-side');
        if (!side) throw new Error('WhatsApp chat list is not ready');
        const search = document.querySelector('#side input')?.value || '';
        const nodes = [...side.querySelectorAll('[data-testid^="list-item-"], [role="listitem"], [role="row"]')];
        const rows = nodes.filter(node => !nodes.some(other => other !== node && other.contains(node)))
            .map(node => ({
                title: node.querySelector('span[title]')?.getAttribute('title') || '',
                preview: node.innerText,
                unread: [...node.querySelectorAll('[aria-label]')].map(e => e.getAttribute('aria-label'))
                    .filter(label => /unread|непрочитан/i.test(label || ''))
            })).filter(row => row.title);
        return {capturedAt, mode: 'list', search, scroll: scrollState(side), rows, coverage: 'rendered rows only'};
    }
    const main = document.querySelector('#main'), header = main?.querySelector('header');
    if (!header || !options.expectedTitle) throw new Error('An open chat and expectedTitle are required');
    const title = header.querySelector('span[title]')?.getAttribute('title') || header.innerText.split('\n')[0]?.trim();
    if (title !== options.expectedTitle) throw new Error('Chat identity mismatch: ' + title);
    const known = new Set(options.knownIds || []);
    const textWithEmoji = element => {
        if (!element) return '';
        const clone = element.cloneNode(true);
        for (const img of clone.querySelectorAll('img')) img.replaceWith(document.createTextNode(img.alt || ''));
        for (const br of clone.querySelectorAll('br')) br.replaceWith(document.createTextNode('\n'));
        return clone.textContent || '';
    };
    const messages = [...main.querySelectorAll('[data-testid^="conv-msg-"]')]
        .filter(e => e.dataset.id && e.querySelector('[data-virtualized]')?.dataset.virtualized !== 'true')
        .map(e => {
            const meta = [...e.querySelectorAll('[data-pre-plain-text]')].find(x => x.dataset.prePlainText?.startsWith('['));
            const texts = meta ? [...meta.querySelectorAll('[data-testid="selectable-text"]')]
                .filter(x => !x.parentElement.closest('[data-testid="selectable-text"]')) : [];
            const labels = [...e.querySelectorAll('[aria-label]')].map(x => x.getAttribute('aria-label')?.trim()).filter(Boolean);
            const status = labels.some(x => /^Read$/i.test(x)) ? 'read'
                : labels.some(x => /^Delivered$/i.test(x)) ? 'delivered'
                : labels.some(x => /^Sent$/i.test(x)) ? 'sent' : undefined;
            const quoted = e.querySelector('[data-testid*="quoted"], [data-testid*="reply-context"]');
            const media = [...e.querySelectorAll('img, video, audio')]
                .filter(x => !x.classList.contains('emoji') && !x.dataset.plainText)
                .map(x => ({kind: x.tagName.toLowerCase(), url: x.currentSrc || x.src, alt: x.alt || ''}));
            return {
                id: e.dataset.id, known: known.has(e.dataset.id), meta: meta?.dataset.prePlainText,
                self: !!e.querySelector('[aria-label="You:"], [data-testid="tail-out"]'),
                text: texts.map(textWithEmoji).join('\n'),
                ...(!meta ? {event: e.innerText} : {}), ...(status ? {status} : {}),
                ...(quoted ? {quoted: textWithEmoji(quoted)} : {}),
                links: [...e.querySelectorAll('a[href]')].map(a => ({url: a.href, text: textWithEmoji(a)})),
                media, labels
            };
        });
    const scroll = scrollState(main.querySelector('[data-testid="conversation-panel-messages"]'));
    return {
        capturedAt, mode: 'chat', title, scroll,
        overlapIds: messages.filter(m => m.known).map(m => m.id),
        unknownIds: messages.filter(m => !m.known).map(m => m.id), messages,
        coverage: 'rendered messages only; not a full history audit'
    };
}
