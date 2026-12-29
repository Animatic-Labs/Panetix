async () => {
    const assert = (ok, message) => { if (!ok) throw new Error(message); };
    const rejects = async (promise, code) => {
        try { await promise; } catch (e) {
            assert(e.name === code || e.code === code, String(e) + " expected " + code);
            return;
        }
        throw new Error("Missing " + code);
    };
    const one = document.querySelector("panetix-player");
    document.body.append(early);
    assert(early.ready && !early.controls && early.loop, "pre-registration properties");
    early.remove();
    const two = document.createElement("panetix-player");
    const root = one.shadowRoot;
    const image = root.querySelector("img");
    const file = root.querySelector("input[type=file]");
    const live = new Set();
    const create = URL.createObjectURL.bind(URL), revoke = URL.revokeObjectURL.bind(URL);
    URL.createObjectURL = blob => { const url = create(blob); live.add(url); return url; };
    URL.revokeObjectURL = url => { live.delete(url); revoke(url); };
    assert(!document.getElementById("frame-display") && root.mode === "open", "shadow");
    assert(one.apiVersion === "1.5" && one.formatVersion === "1.3", "version");
    const stats = document.createElement("span");
    stats.slot = "statistics";
    one.append(stats);
    await Promise.resolve();
    const footer = root.querySelector(".px-footer");
    const original = getComputedStyle(footer).backgroundColor;
    one.style.setProperty("--bs-tertiary-bg", "magenta");
    assert(getComputedStyle(footer).backgroundColor === original, "isolated panel");
    one.style.setProperty("--px-panel-background", "#123456");
    assert(getComputedStyle(footer).backgroundColor === "rgb(18, 52, 86)", "panel theme");
    one.style.removeProperty("--px-panel-background");
    one.style.removeProperty("--bs-tertiary-bg");
    stats.remove();
    await Promise.resolve();
    assert(getComputedStyle(root.querySelector("button")).display !== "none", "external styles");
    assert(getComputedStyle(root.querySelector(".panetix-wheel")).animationName === "none", "motion");
    assert(!two.ready && two.controls && !two.autoplay && !two.loop, "defaults");
    await rejects(two.play(), "NOT_READY");
    const png = PpaaaaaFormat.fromDataURL("data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=");
    const blob = new Blob([png], {type:"image/png"});
    const frame = {image:blob, background:"#ffffff"};
    const src = {width:1, height:1, frameCount:2, fps:20, async getFrame() { return frame; }};
    const archive = await PpaaaaaFormat.exportFile({
        title:"<b>Мульт</b>", description:"Текст", tags:[], fps:20, width:1, height:1,
        frame_backgrounds:["#123456","#ffffff"]
    }, [blob,blob], {name:"Test", version:"1.3.0"});
    const once = (target, type) => new Promise(resolve => target.addEventListener(type, resolve, {once:true}));
    for (const ext of PpaaaaaFormat.EXTENSIONS) {
        const dt = new DataTransfer();
        dt.items.add(new File([archive], "test" + ext));
        file.files = dt.files;
        const shown = once(one, "px-frame");
        file.dispatchEvent(new Event("change"));
        const event = await shown;
        assert(event.composed && event.bubbles && !event.cancelable, "event");
        assert(one.currentFrame === 0 && one.frameCount === 2 && !one.playing, ext);
        assert(root.getElementById("panetix-title").textContent === "<b>Мульт</b>", "safe title");
        assert(image.style.backgroundColor === "rgb(18, 52, 86)" && !image.hidden, "background");
        await one.seek(1);
        assert(image.style.backgroundColor === "rgb(255, 255, 255)", "seek");
    }
    await rejects(one.loadFile(new File(["broken"], "bad.ppaaaaa")), "INVALID_FILE");
    await rejects(one.loadSource({...src, width:2}), "FRAME_LOAD_FAILED");
    await rejects(one.loadSource({...src, getFrame:async () => ({...frame, background:"red"})}), "FRAME_LOAD_FAILED");
    await rejects(one.loadSource({...src, fps:31}), "LIMIT_EXCEEDED");
    await rejects(one.loadSource(null), "INVALID_SOURCE");
    two.source = src;
    two.controls = false;
    const initial = once(two, "px-frame");
    document.body.append(two);
    await initial;
    assert(two.shadowRoot.getElementById("controls").hidden, "controls");
    await rejects(two.seek(2), "INVALID_INDEX");
    const ended = once(two, "px-ended");
    await two.play();
    await ended;
    assert(!two.playing && two.currentFrame === 1, "end");
    await two.play();
    two.pause();
    assert(two.currentFrame === 0, "restart");
    let late, signal;
    const blocked = (_, s) => new Promise(resolve => { late = resolve; signal = s; });
    const slow = rejects(one.loadSource({...src, getFrame:blocked}), "AbortError");
    await Promise.resolve();
    assert(one.loading, "loading");
    await one.loadSource(src);
    await slow;
    one.append(stats);
    one.style.width = "900px";
    await image.decode();
    assert(root.querySelector(".card").offsetWidth === 900, "embedded width");
    assert(image.offsetWidth === 898, "frame fills card between borders");
    one.style.removeProperty("width");
    assert(image.offsetWidth === image.offsetHeight, "square frame");
    if (document.fullscreenEnabled) {
        const entered = once(document, "fullscreenchange");
        await one.requestFullscreen();
        await entered;
        const controls = root.getElementById("controls");
        const fullscreen = root.getElementById("px-fullscreen");
        const visible = () => getComputedStyle(controls).opacity === "1";
        const exitClickable = () => {
            const box = fullscreen.getBoundingClientRect();
            return fullscreen.contains(root.elementFromPoint(
                box.x + box.width / 2, box.y + box.height / 2
            ));
        };
        assert(visible() && exitClickable(), "controls on fullscreen entry");
        const size = Math.min(innerWidth, innerHeight);
        assert(image.offsetWidth === size && image.offsetHeight === size, "fullscreen fit");
        assert(getComputedStyle(root.querySelector(".card")).backgroundColor === "rgb(0, 0, 0)", "black bars");
        await new Promise(resolve => setTimeout(resolve, 150));
        one.dispatchEvent(new PointerEvent("pointermove"));
        assert(visible(), "mouse controls");
        await new Promise(resolve => setTimeout(resolve, 2100));
        assert(!visible() && !exitClickable() && image.offsetHeight === size, "idle controls");
        one.dispatchEvent(new PointerEvent("pointerdown", {pointerType:"touch"}));
        assert(visible() && exitClickable(), "touch controls");
        await document.exitFullscreen();
        assert(visible(), "controls after exit");
    }
    stats.remove();
    assert(signal.aborted, "abort");
    late({...frame, background:"#000000"});
    await one.seek(1);
    assert(one.currentFrame === 1 && two.currentFrame === 0, "isolation");
    await one.stop();
    let attempts = 0;
    await one.loadSource({...src, async getFrame(i) {
        if (i && ++attempts <= 2) {
            throw new Error("temporary");
        }
        return frame;
    }});
    await new Promise(resolve=>setTimeout(resolve,30));
    assert(attempts===1,"initial prefetch");
    await rejects(one.seek(1), "FRAME_LOAD_FAILED");
    await one.play();
    one.pause();
    assert(one.currentFrame === 1, "retry");
    const stream = {...src, frameCount:52, getFrame:(i,s) => i === 1 ? blocked(i,s) : Promise.resolve(frame)};
    await one.loadSource(stream);
    const wheel = root.querySelector(".panetix-wheel");
    await one.play();
    assert(one.currentFrame===0 && one.buffering && !wheel.hidden, "startup spinner");
    one.pause();
    assert(!one.buffering && wheel.hidden, "cancel startup");
    await one.loadSource(stream);
    const old = rejects(one.seek(1), "AbortError");
    await Promise.resolve();
    await one.seek(44);
    await old;
    assert(signal.aborted && one.currentFrame === 44, "cancel seek");
    await one.stop();
    const buffering = once(one, "px-buffering");
    await one.play();
    await buffering;
    assert(one.buffering, "buffering");
    one.pause();
    assert(!one.buffering && !one.playing && signal.aborted, "pause");
    await one.loadSource({...src, getFrame:async i => {
        if (i) throw Object.assign(new Error(), {code:"SOURCE_CHANGED"});
        return frame;
    }});
    await rejects(one.seek(1), "SOURCE_CHANGED");
    assert(one.frameCount === 0, "revision");
    two.remove();
    document.body.append(two);
    assert(two.ready && two.source === null && two.currentFrame === -1, "reconnect");
    await rejects(two.play(), "NO_SOURCE");
    one.autoplay = true;
    await one.loadSource(src);
    assert(one.playing, "autoplay");
    await once(one,"px-frame");
    assert(!one.buffering && wheel.hidden, "spinner hidden during playback");
    one.remove();
    assert(!one.ready && !one.playing && live.size === 0, "cleanup");
}
