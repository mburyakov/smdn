import assert from 'node:assert/strict';
import test from 'node:test';
import {DriveAuth, DRIVE_SCOPE, type GoogleOAuth, type SessionStorage} from './drive-auth.js';
import {StorageError} from './storage.js';

function identity(session?: SessionStorage) {
    let config!: Parameters<GoogleOAuth['initTokenClient']>[0];
    let clock = 1_000;
    let initializations = 0;
    const prompts: string[] = [];
    const oauth: GoogleOAuth = {initTokenClient(value) {
        config = value; initializations++;
        return {requestAccessToken: options => { prompts.push(options.prompt); }};
    }};
    const auth = new DriveAuth('public-client-id', async () => oauth, () => clock, session);
    return {auth, prompts, get config() { return config; }, get initializations() { return initializations; },
        advance(ms: number) { clock += ms; },
        reload(clientId = 'public-client-id') { return new DriveAuth(clientId, async () => oauth, () => clock, session); }};
}

test('Google initialization is shared; in-memory tokens expire before Google expiry', async () => {
    const google = identity();
    await Promise.all([google.auth.initialize(), google.auth.initialize()]);
    assert.equal(google.initializations, 1);
    assert.equal(google.config.client_id, 'public-client-id');
    assert.equal(google.config.scope, DRIVE_SCOPE);
    const login = google.auth.signIn();
    assert.deepEqual(google.prompts, ['']);
    google.config.callback({access_token: 'test-token', scope: DRIVE_SCOPE + ' openid', expires_in: 60});
    assert.equal(await login, 'test-token');
    assert.equal(google.auth.accessToken(), 'test-token');
    assert.equal(identity().auth.connected, false);
    google.advance(30_000);
    assert.equal(google.auth.connected, false);
    assert.throws(() => google.auth.accessToken(), error => error instanceof StorageError && error.status === 401);
});

function browserSession() {
    const entries = new Map<string, string>();
    return {entries, getItem(key: string) { return entries.get(key) ?? null; },
        setItem(key: string, value: string) { entries.set(key, value); }, removeItem(key: string) { entries.delete(key); }};
}

test('a tab session restores its unexpired token without another OAuth request and isolates client IDs', async () => {
    const session = browserSession();
    const google = identity(session);
    await google.auth.initialize();
    const login = google.auth.signIn();
    google.config.callback({access_token: 'test-token', scope: DRIVE_SCOPE, expires_in: 60});
    await login;
    const restored = google.reload();
    assert.equal(restored.accessToken(), 'test-token');
    assert.equal(google.reload('another-client').connected, false);
    assert.deepEqual(google.prompts, ['']);
    google.advance(30_000);
    assert.equal(restored.connected, false);
    assert.equal(session.entries.size, 0);
    assert.equal(google.reload().connected, false);
});

test('expired or malformed stored tokens are discarded and disconnect removes the persisted session', async () => {
    const session = browserSession();
    const key = 'smdn-drive-token:public-client-id';
    for (const value of ['not-json', JSON.stringify({value: 'test-token', expiresAt: 0, scope: DRIVE_SCOPE}),
        JSON.stringify({value: 'test-token', expiresAt: 99_999, scope: DRIVE_SCOPE + '.file'})]) {
        session.setItem(key, value);
        assert.equal(identity(session).auth.connected, false);
        assert.equal(session.entries.size, 0);
    }
    const google = identity(session);
    await google.auth.initialize();
    const login = google.auth.signIn();
    google.config.callback({access_token: 'test-token', scope: DRIVE_SCOPE});
    await login;
    assert.ok(session.entries.size);
    google.auth.disconnect();
    assert.equal(session.entries.size, 0);
    assert.equal(google.reload().connected, false);
});

test('blocked browser storage leaves OAuth usable for the current page', async () => {
    const blocked = () => { throw new Error('Storage disabled'); };
    const google = identity({getItem: blocked, setItem: blocked, removeItem: blocked});
    await google.auth.initialize();
    const login = google.auth.signIn();
    google.config.callback({access_token: 'test-token', scope: DRIVE_SCOPE});
    await login;
    assert.equal(google.auth.accessToken(), 'test-token');
    google.auth.disconnect();
    assert.equal(google.auth.connected, false);
});

test('Google rejects partial consent and OAuth errors and permits retry after a cancelled popup', async () => {
    const google = identity();
    await google.auth.initialize();
    let login = google.auth.signIn();
    google.config.callback({access_token: 'test-token', scope: DRIVE_SCOPE + '.file'});
    await assert.rejects(login, /Не предоставлен доступ/);
    assert.equal(google.auth.connected, false);
    login = google.auth.signIn();
    google.config.callback({error: 'access_denied', error_description: 'Consent denied'});
    await assert.rejects(login, /Consent denied/);
    login = google.auth.signIn();
    await assert.rejects(google.auth.signIn(), /уже открыто/);
    google.config.error_callback({type: 'popup_closed'});
    await assert.rejects(login, /Вход отменён/);
    login = google.auth.signIn();
    google.config.callback({access_token: 'test-token', scope: DRIVE_SCOPE});
    await login;
    google.auth.disconnect();
    assert.equal(google.auth.connected, false);
    assert.throws(() => google.auth.accessToken(), /истекла/);
});

test('initialization and popup failures can be retried without leaving pending login promises', async () => {
    const google = identity();
    let loads = 0;
    const auth = new DriveAuth('public-client-id', async () => {
        if (++loads === 1) throw new Error('SDK unavailable');
        return {initTokenClient: () => ({requestAccessToken: () => { throw new Error('Popup unavailable'); }})};
    });
    await assert.rejects(auth.signIn(), /ещё загружается/);
    await assert.rejects(auth.initialize(), /SDK unavailable/);
    await auth.initialize();
    await assert.rejects(auth.signIn(), /Popup unavailable/);
    await assert.rejects(auth.signIn(), /Popup unavailable/);
    await assert.rejects(new DriveAuth('').initialize(), /GOOGLE_CLIENT_ID/);
    await google.auth.initialize();
    const login = google.auth.signIn();
    google.config.error_callback({type: 'popup_failed_to_open'});
    await assert.rejects(login, /всплывающие окна/);
});
