import {Camera, captureFrame} from '../../camera.ts';

const messages = {
    NotAllowedError: 'Разрешите доступ к камере в настройках сайта и браузера на устройстве.',
    NotFoundError: 'Камера не найдена. Проверьте подключение или выберите фото в галерее.',
    NotReadableError: 'Камера недоступна. Закройте другие приложения, использующие камеру, и повторите попытку.',
    OverconstrainedError: 'Не удалось переключить камеру. Нажмите «Повторить», чтобы открыть основную.',
};

export function setupCamera(attach) {
    const dialog = document.querySelector('#viewfinder');
    const video = dialog.querySelector('video');
    const camera = new Camera(video, navigator.mediaDevices);
    const shutter = dialog.querySelector('#shutter');
    const flip = dialog.querySelector('#flip-camera');
    const done = dialog.querySelector('#camera-done');
    const status = dialog.querySelector('#camera-status');
    const retry = dialog.querySelector('#camera-retry');
    const last = dialog.querySelector('#last-shot');
    const count = dialog.querySelector('#shot-count');
    let shots = 0;

    function failed(message) {
        camera.stop();
        shutter.disabled = true;
        flip.hidden = true;
        status.textContent = message;
        retry.hidden = false;
    }

    async function start(source) {
        shutter.disabled = true;
        flip.hidden = retry.hidden = true;
        status.textContent = 'Включаем камеру…';
        if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
            status.textContent = window.isSecureContext
                ? 'Браузер не поддерживает съёмку. Выберите фото в галерее.'
                : 'Для съёмки откройте сайт по HTTPS.';
            return;
        }
        try {
            const preview = await camera.start(source);
            if (!preview) return;
            video.classList.toggle('mirrored', preview.mirrored);
            preview.track.onended = () => failed('Камера отключилась. Попробуйте включить её снова.');
            status.textContent = '';
            shutter.disabled = false;
            flip.hidden = !preview.next;
            flip.onclick = () => start(preview.next);
        } catch (error) {
            failed(messages[error.name] ?? 'Не удалось включить камеру. Проверьте доступ и повторите попытку.');
        }
    }

    function clearThumbnail() {
        if (last.src) URL.revokeObjectURL(last.src);
        last.removeAttribute('src');
        last.hidden = true;
    }

    shutter.onclick = async () => {
        shutter.disabled = flip.disabled = done.disabled = true;
        status.textContent = '';
        try {
            const file = await captureFrame(video);
            attach(file);
            if (!dialog.open) return;
            clearThumbnail();
            last.src = URL.createObjectURL(file);
            last.hidden = false;
            count.textContent = 'Снято: ' + ++shots;
        } catch (error) {
            status.textContent = error.message;
        } finally {
            done.disabled = flip.disabled = false;
            shutter.disabled = !video.srcObject;
        }
    };
    retry.onclick = () => start();
    done.onclick = () => dialog.close();
    dialog.oncancel = event => { if (done.disabled) event.preventDefault(); };
    dialog.onclose = () => {
        camera.stop();
        clearThumbnail();
    };
    function leave() {
        camera.stop();
        dialog.close();
    }
    document.addEventListener('visibilitychange', () => { if (document.hidden && dialog.open) leave(); });
    window.addEventListener('pagehide', leave);

    return () => {
        shots = 0;
        count.textContent = 'Камера';
        dialog.showModal();
        void start();
    };
}
