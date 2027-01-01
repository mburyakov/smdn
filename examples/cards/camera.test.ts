import assert from 'node:assert/strict';
import test from 'node:test';
import {Camera} from './camera.js';

function stream(settings: MediaTrackSettings) {
    const track = {
        readyState: 'live',
        getSettings: () => settings,
        stop() { this.readyState = 'ended'; },
    };
    const media = {getTracks: () => [track], getVideoTracks: () => [track]} as unknown as MediaStream;
    return {track, media};
}

function preview() {
    return {srcObject: null as MediaStream | null, async play() {}};
}

const inputs = async () => ['front', 'back'].map(deviceId => ({kind: 'videoinput', deviceId} as MediaDeviceInfo));

test('camera prefers the rear lens without audio and releases it before switching to the mirrored front preview', async () => {
    const rear = stream({facingMode: 'environment', deviceId: 'back'});
    const front = stream({facingMode: 'user', deviceId: 'front'});
    const video = preview();
    const requests: MediaStreamConstraints[] = [];
    const camera = new Camera(video, {
        async getUserMedia(constraints) {
            requests.push(constraints!);
            if (requests.length === 1) return rear.media;
            assert.equal(rear.track.readyState, 'ended');
            return front.media;
        },
        enumerateDevices: inputs,
    });
    const first = await camera.start();
    assert.equal(video.srcObject, rear.media);
    assert.equal(first?.mirrored, false);
    const second = await camera.start(first?.next);
    assert.equal(video.srcObject, front.media);
    assert.equal(second?.mirrored, true);
    assert.deepEqual(second.next, {facingMode: {exact: 'environment'}});
    assert.deepEqual(requests.map(request => request.audio), [false, false]);
    assert.deepEqual(requests.map(request => (request.video as MediaTrackConstraints).facingMode),
        [{ideal: 'environment'}, {exact: 'user'}]);
    camera.stop();
    assert.equal(video.srcObject, null);
    assert.equal(front.track.readyState, 'ended');
});

test('cameras without facing information switch by device ID and a single camera needs no switch', async () => {
    const camera = new Camera(preview(), {
        async getUserMedia() { return stream({deviceId: 'back'}).media; },
        enumerateDevices: inputs,
    });
    assert.deepEqual((await camera.start())?.next, {deviceId: {exact: 'front'}});
    camera.stop();
    const single = new Camera(preview(), {
        async getUserMedia() { return stream({facingMode: 'user'}).media; },
        async enumerateDevices() { return (await inputs()).slice(0, 1); },
    });
    assert.equal((await single.start())?.next, undefined);
    single.stop();
});

test('a late permission grant cannot reactivate a closed camera or replace a newer stream', async () => {
    const old = stream({}), active = stream({});
    let grant!: (stream: MediaStream) => void;
    const pending = new Promise<MediaStream>(resolve => { grant = resolve; });
    const video = preview();
    let requests = 0;
    const camera = new Camera(video, {
        async getUserMedia() { return ++requests === 1 ? pending : active.media; },
        enumerateDevices: inputs,
    });
    const opening = camera.start();
    camera.stop();
    await camera.start();
    grant(old.media);
    assert.equal(await opening, undefined);
    assert.equal(old.track.readyState, 'ended');
    assert.equal(video.srcObject, active.media);
    assert.equal(active.track.readyState, 'live');
    camera.stop();
});

test('denied permissions and playback errors allow retry without leaking the camera', async () => {
    const failed = stream({}), active = stream({});
    let requests = 0;
    const video = preview();
    video.play = async () => { if (requests === 2) throw new Error('No preview'); };
    const camera = new Camera(video, {
        async getUserMedia() {
            if (++requests === 1) throw new DOMException('Blocked', 'NotAllowedError');
            return requests === 2 ? failed.media : active.media;
        },
        enumerateDevices: inputs,
    });
    await assert.rejects(camera.start(), {name: 'NotAllowedError'});
    await assert.rejects(camera.start(), /No preview/);
    assert.equal(failed.track.readyState, 'ended');
    assert.equal(video.srcObject, null);
    await camera.start();
    assert.equal(video.srcObject, active.media);
    camera.stop();
});
