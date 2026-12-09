import assert from 'node:assert/strict';
import test from 'node:test';
import {responseBlob, type ReadProgress} from './storage.js';

test('download progress counts streamed binary bytes before completion and preserves the media type', async () => {
    const updates: ReadProgress[] = [], chunks = [new Uint8Array([0, 255, 7]), new Uint8Array([80, 75, 4])];
    const stream = new ReadableStream<Uint8Array>({async pull(controller) {
        const chunk = chunks.shift();
        if (!chunk) {controller.close(); return;}
        await new Promise(resolve => setTimeout(resolve, 110)); controller.enqueue(chunk);
    }});
    const blob = await responseBlob(new Response(stream, {headers: {'Content-Length': '6', 'Content-Type': 'application/zip'}}), progress => updates.push(progress));
    assert.deepEqual(new Uint8Array(await blob.arrayBuffer()), new Uint8Array([0, 255, 7, 80, 75, 4]));
    assert.equal(blob.type, 'application/zip');
    assert.deepEqual(updates[0], {loaded: 0, total: 6});
    assert(updates.some(p => p.loaded > 0 && p.loaded < 6 && p.total === 6));
    assert.deepEqual(updates.at(-1), {loaded: 6, total: 6});
    assert(updates.every((p, i) => i === 0 || p.loaded >= updates[i - 1]!.loaded));
});

test('unknown or encoded response lengths stay indeterminate until complete, and broken streams never report completion', async () => {
    for (const headers of [new Headers(), new Headers({'Content-Encoding': 'gzip', 'Content-Length': '2'})]) {
        const updates: ReadProgress[] = [];
        const blob = await responseBlob(new Response('decoded text', {headers}), p => updates.push(p));
        assert.equal(await blob.text(), 'decoded text'); assert.equal(updates[0]!.total, undefined);
        assert.deepEqual(updates.at(-1), {loaded: 12, total: 12});
    }
    const updates: ReadProgress[] = [];
    const stream = new ReadableStream({start(controller) {controller.error(new Error('connection lost'));}});
    await assert.rejects(responseBlob(new Response(stream, {headers: {'Content-Length': '100'}}), p => updates.push(p)), /connection lost/);
    assert(!updates.some(p => p.loaded === 100));
});
