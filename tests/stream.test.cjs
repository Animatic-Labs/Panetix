const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const fs = require("node:fs");
const path = require("node:path");
const js = fs.readFileSync(path.join(__dirname, "../web/player.js"), "utf8");

function engine(clock = {}) {
    return vm.runInNewContext(js + "\nPanetixEngine", {
        PanetixTemplate: true, AbortController, DOMException, setTimeout, clearTimeout, ...clock
    });
}

// Model validated local frames by size without allocating tens of MiB.
function source(size, getFrame = async () => ({image:{size}})) {
    return {frameCount:100, fps:30, getFrame};
}

test("PX stream evicts by recency, frame count and byte limit", async () => {
    for (const [size, count] of [[100,48], [16 * 1024 ** 2,2], [33 * 1024 ** 2,1]]) {
        const stream = engine().stream(source(size), true);
        for (let i = 0; i < count; ++i) await stream.read(i);
        await stream.read(0);
        await stream.read(count);
        assert.equal(stream.cached(0), count > 1);
        assert.equal(stream.cached(count), true);
        if (count > 1) assert.equal(stream.cached(1), false);
    }
});

test("PX prefetch shares requests, caps concurrency and cancels pending reads", async () => {
    const calls = [];
    const frames = engine().stream(source(1, (i, signal) => {
        calls.push({i,signal});
        return new Promise(() => {});
    }), true);
    frames.prefetch(0, false);
    frames.prefetch(0, false);
    await Promise.resolve();
    assert.deepEqual(calls.map(c => c.i), [1,2,3]);
    const read = frames.read(1);
    assert.equal(read, frames.read(1));
    frames.cancelExcept();
    await assert.rejects(read, {name:"AbortError"});
    assert.ok(calls.every(c => c.signal.aborted));
});

test("PX 20 second timeout settles even if provider ignores signal", async () => {
    let expire;
    const px = engine({setTimeout(fn, ms) {assert.equal(ms, 20000); expire = fn;}});
    let stalled = true;
    const frames = px.stream(source(1, () => stalled ? new Promise(() => {}) : {image:{size:1}}), true);
    const first = frames.read(0);
    await Promise.resolve();
    expire();
    await assert.rejects(first, {code:"FRAME_LOAD_FAILED"});
    stalled = false;
    await frames.read(0);
    assert.ok(frames.cached(0));
});
