const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const fs = require("node:fs");
const path = require("node:path");
const format = require("../web/ppaaaaa.js");

const source = fs.readFileSync(path.join(__dirname, "../web/player.js"), "utf8");
const engine = vm.runInNewContext(source + "\nPanetixEngine", {
    PpaaaaaFormat:format, File, setInterval, clearInterval
});

test("file sources expose every extension with the same frames, metadata and cancellation", async () => {
    const png = format.fromDataURL("data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=");
    const archive = await format.exportFile({
        title:"Проба", description:"Текст", tags:[], fps:20, width:1, height:1,
        frame_backgrounds:["#000000","#ffffff"]
    }, [png,png], {name:"Test", version:format.FORMAT_VERSION + ".7"});
    for (const extension of format.EXTENSIONS) {
        const data = await engine.fromFile(new File([archive], "test" + extension));
        engine.check(data);
        assert.equal(data.metadata.title,"Проба");
        assert.equal(data.frameCount,2);
        const controller = new AbortController();
        const {signal} = controller;
        assert.equal((await data.getFrame(0,signal)).background,"#000000");
        assert.equal((await data.getFrame(1,signal)).background,"#ffffff");
        await assert.rejects(data.getFrame(2,signal), {name:"RangeError"});
        controller.abort();
        await assert.rejects(data.getFrame(0,signal), {name:"AbortError"});
    }
    await assert.rejects(engine.fromFile(new File(["broken"],"bad.ppaaaaa")), {code:"INVALID_FILE"});
});

test("engine is independent of page globals and network", () => {
    assert.equal(typeof engine.playback,"function");
    assert.doesNotMatch(source, /DOMContentLoaded|framesData|frameBackgrounds|\bfetch\s*\(/);
});
