import {StorageError} from './storage.js';

export const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive';
interface TokenResponse {access_token?: string; expires_in?: number; scope?: string; error?: string; error_description?: string}
interface TokenClient {requestAccessToken(options: {prompt: string}): void}
export type SessionStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
function browserSession(): SessionStorage | undefined {
    try { return typeof window === 'undefined' ? undefined : window.sessionStorage; }
    catch { return undefined; }
}
export interface GoogleOAuth {
    initTokenClient(config: {
        client_id: string; scope: string;
        callback(response: TokenResponse): void;
        error_callback(error: {type: string}): void;
    }): TokenClient;
}

let script: Promise<GoogleOAuth> | undefined;
function loadGoogle(): Promise<GoogleOAuth> {
    const oauth = () => (window as unknown as {google?: {accounts?: {oauth2?: GoogleOAuth}}}).google?.accounts?.oauth2;
    if (oauth()) return Promise.resolve(oauth()!);
    if (script) return script;
    script = new Promise((resolve, reject) => {
        const element = document.createElement('script');
        element.src = 'https://accounts.google.com/gsi/client';
        element.async = true;
        element.onload = () => oauth() ? resolve(oauth()!) : reject(new Error('Не удалось загрузить вход Google'));
        element.onerror = () => reject(new Error('Не удалось загрузить вход Google'));
        document.head.append(element);
    });
    void script.catch(() => { script = undefined; });
    return script;
}

/** A short-lived token survives reloads in this tab, never beyond its expiry. */
export class DriveAuth {
    private client?: TokenClient;
    private initialization?: Promise<void>;
    private token?: {value: string; expiresAt: number};
    private pending?: {resolve(value: string): void; reject(error: Error): void};

    private sessionKey: string;

    constructor(private clientId: string, private load = loadGoogle, private now = Date.now, private session = browserSession()) {
        this.sessionKey = 'smdn-drive-token:' + clientId;
        try {
            const saved = JSON.parse(this.session?.getItem(this.sessionKey) ?? 'null');
            if (saved?.scope === DRIVE_SCOPE && typeof saved.value === 'string' && saved.value
                && typeof saved.expiresAt === 'number' && Number.isFinite(saved.expiresAt) && saved.expiresAt > this.now()) {
                this.token = {value: saved.value, expiresAt: saved.expiresAt};
            } else this.session?.removeItem(this.sessionKey);
        } catch { this.disconnect(); }
    }

    async initialize() {
        if (!this.clientId) throw new Error('Не задан GOOGLE_CLIENT_ID');
        if (this.client) return;
        if (this.initialization) return this.initialization;
        const initialize = async () => {
            const oauth = await this.load();
            this.client = oauth.initTokenClient({
                client_id: this.clientId, scope: DRIVE_SCOPE,
                callback: response => {
                    const pending = this.pending;
                    this.pending = undefined;
                    if (!pending) return;
                    if (response.error || !response.access_token) {
                        pending.reject(new Error(response.error_description ?? response.error ?? 'Google не вернул токен'));
                        return;
                    }
                    if (!response.scope?.split(' ').includes(DRIVE_SCOPE)) {
                        pending.reject(new Error('Не предоставлен доступ к файлам Google Drive'));
                        return;
                    }
                    this.token = {value: response.access_token, expiresAt: this.now() + Math.max(0, (response.expires_in ?? 3600) - 30) * 1000};
                    try { this.session?.setItem(this.sessionKey, JSON.stringify({...this.token, scope: DRIVE_SCOPE})); } catch {}
                    pending.resolve(response.access_token);
                },
                error_callback: error => {
                    const pending = this.pending;
                    this.pending = undefined;
                    pending?.reject(new Error(error.type === 'popup_closed' ? 'Вход отменён' : 'Не удалось открыть окно Google. Разрешите всплывающие окна.'));
                },
            });
        };
        this.initialization = initialize();
        try { await this.initialization; }
        finally { this.initialization = undefined; }
    }

    signIn(): Promise<string> {
        if (!this.client) return Promise.reject(new Error('Вход Google ещё загружается'));
        if (this.pending) return Promise.reject(new Error('Окно входа уже открыто'));
        return new Promise((resolve, reject) => {
            this.pending = {resolve, reject};
            try { this.client!.requestAccessToken({prompt: ''}); }
            catch (error) { this.pending = undefined; reject(error); }
        });
    }

    get connected() {
        if (this.token && this.token.expiresAt <= this.now()) this.disconnect();
        return !!this.token;
    }
    accessToken(): string {
        if (!this.connected) throw new StorageError(401, 'Сессия Google истекла. Подключитесь снова; черновик сохранён.');
        return this.token!.value;
    }
    disconnect() {
        this.token = undefined;
        try { this.session?.removeItem(this.sessionKey); } catch {}
    }
}
