type Source = Pick<MediaTrackConstraints, 'deviceId' | 'facingMode'>;
type Preview = Pick<HTMLVideoElement, 'srcObject' | 'play'>;

function release(stream: MediaStream) {
    for (const track of stream.getTracks()) track.stop();
}

/** Only one camera may be active, even when permission is granted after closing the viewfinder. */
export class Camera {
    private generation = 0;
    private stream?: MediaStream;

    constructor(private video: Preview, private devices: Pick<MediaDevices, 'getUserMedia' | 'enumerateDevices'>) {}

    stop() {
        this.generation++;
        if (this.stream) release(this.stream);
        this.stream = undefined;
        this.video.srcObject = null;
    }

    async start(source: Source = {facingMode: {ideal: 'environment'}}) {
        // Android devices may require releasing the current camera before switching.
        this.stop();
        const generation = this.generation;
        try {
            const stream = await this.devices.getUserMedia({
                audio: false,
                video: {...source, width: {ideal: 1920}, height: {ideal: 1080}},
            });
            if (generation !== this.generation) {
                release(stream);
                return;
            }
            this.stream = stream;
            const track = stream.getVideoTracks()[0];
            if (!track) throw new DOMException('Нет камеры', 'NotFoundError');
            this.video.srcObject = stream;
            await this.video.play();
            if (generation !== this.generation) return;
            const {facingMode, deviceId} = track.getSettings();
            const inputs = await this.devices.enumerateDevices().catch(() => []);
            if (generation !== this.generation) return;
            if (track.readyState === 'ended') throw new DOMException('Камера отключена', 'NotReadableError');
            const cameras = inputs.filter(device => device.kind === 'videoinput');
            let next: Source | undefined;
            if (cameras.length !== 1 && (facingMode === 'user' || facingMode === 'environment')) {
                next = {facingMode: {exact: facingMode === 'user' ? 'environment' : 'user'}};
            } else if (cameras.length > 1) {
                const index = cameras.findIndex(camera => camera.deviceId === deviceId);
                next = {deviceId: {exact: cameras[(index + 1) % cameras.length]!.deviceId}};
            }
            return {track, mirrored: facingMode === 'user', next};
        } catch (error) {
            if (generation !== this.generation) return;
            this.stop();
            throw error;
        }
    }
}

export async function captureFrame(video: HTMLVideoElement): Promise<File> {
    if (!video.videoWidth || !video.videoHeight || video.readyState < 2) throw new Error('Дождитесь изображения с камеры');
    const canvas = document.createElement('canvas');
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    const context = canvas.getContext('2d');
    if (!context) throw new Error('Не удалось подготовить снимок');
    context.drawImage(video, 0, 0);
    const timestamp = new Date().toISOString().replace(/[-:]/g, '').replace('T', '_').replace('.', '_');
    const jpeg = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.92));
    if (!jpeg) throw new Error('Не удалось сохранить снимок');
    return new File([jpeg], 'IMG_' + timestamp + '.jpg', {type: jpeg.type});
}
