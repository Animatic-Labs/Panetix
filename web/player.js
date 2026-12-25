/* PX API 1.0. No DOM or network dependency in the frame stream. */
const PanetixEngine = (() => {
    "use strict";
    const VERSION = "1.0.4";
    const failure = code => Object.assign(new Error(code), {code});
    const abort = () => new DOMException("Отменено", "AbortError");

    function check(source) {
        if (typeof source?.getFrame !== "function") throw failure("INVALID_SOURCE");
        for (const [key, limit] of Object.entries({width:3000, height:2000, frameCount:5000, fps:30})) {
            const n = source[key];
            if (!Number.isInteger(n) || n < 1) throw failure("INVALID_SOURCE");
            if (n > limit) throw failure("LIMIT_EXCEEDED");
        }
        const {title = "", description = "", tags = []} = source.metadata ?? {};
        if (typeof title !== "string" || typeof description !== "string" ||
            !Array.isArray(tags) || tags.some(tag => typeof tag !== "string"))
            throw failure("INVALID_SOURCE");
    }

    async function fromFile(file) {
        if (!(file instanceof File)) throw failure("INVALID_FILE");
        if (file.size > PpaaaaaFormat.LIMITS.archive) throw failure("LIMIT_EXCEEDED");
        let archive;
        try {
            archive = await PpaaaaaFormat.importFile(file, VERSION);
        } catch (error) {
            if (error.message.startsWith("Несовместимый формат")) throw failure("UNSUPPORTED_FORMAT");
            if (error.message.includes("лимит")) throw failure("LIMIT_EXCEEDED");
            throw failure("INVALID_FILE");
        }
        const {metadata:m, frames} = archive;
        return {
            width:m.width, height:m.height, frameCount:m.frame_count, fps:m.fps,
            metadata:{title:m.title, description:m.description, tags:m.tags},
            async getFrame(index, signal) {
                signal.throwIfAborted();
                if (!Number.isInteger(index) || !frames[index]) throw new RangeError();
                return {image:frames[index], background:m.frame_backgrounds[index]};
            }
        };
    }

    // Reject oversized dimensions and animation chunks before browser decoding.
    async function validate(frame, source) {
        const {image, background} = frame ?? {};
        const invalid = () => { throw failure("FRAME_LOAD_FAILED"); };
        if (!(image instanceof Blob) || image.type !== "image/png" || image.size < 45 ||
            !["#000000","#ffffff"].includes(background)) invalid();
        if (image.size > PpaaaaaFormat.LIMITS.frame) throw failure("LIMIT_EXCEEDED");
        const data = new DataView(await image.arrayBuffer());
        if (data.getUint32(0) !== 0x89504e47 || data.getUint32(4) !== 0x0d0a1a0a ||
            data.getUint32(8) !== 13 || data.getUint32(12) !== 0x49484452 ||
            data.getUint32(16) !== source.width || data.getUint32(20) !== source.height) invalid();
        const forbidden = new Set(["acTL","fcTL","fdAT","iCCP","zTXt","iTXt"]);
        let pixels = false;
        for (let pos = 8; pos + 12 <= data.byteLength;) {
            const kind = String.fromCharCode(...new Uint8Array(data.buffer, pos + 4, 4));
            const size = data.getUint32(pos);
            if (forbidden.has(kind) || (kind === "IHDR" && pos !== 8)) invalid();
            if (kind === "IDAT") pixels = true;
            pos += 12 + size;
            if (kind === "IEND") {
                if (!pixels || size || pos !== data.byteLength) invalid();
                return {image, background};
            }
        }
        invalid();
    }

    function stream(source, local, changed) {
        const cache = new Map(), pending = new Map();
        const {frameCount:count, fps} = source;
        let bytes = 0, latency = 120;

        function cancelExcept(index) {
            for (const [key, controller] of pending) {
                if (key !== index) {
                    pending.delete(key);
                    controller.abort();
                }
            }
        }

        function read(index) {
            if (cache.has(index)) {
                const frame = cache.get(index);
                cache.delete(index);
                cache.set(index, frame);
                return Promise.resolve(frame);
            }
            if (pending.has(index)) return pending.get(index).promise;
            // A failed prefetch may need an immediate retry while other slots are busy.
            if (pending.size >= 3) {
                const last = Array.from(pending.keys()).at(-1);
                pending.get(last).abort();
                pending.delete(last);
            }
            const controller = new AbortController();
            const {signal} = controller;
            const started = Date.now();
            // The provider may ignore cancellation or never settle.
            const cancelled = new Promise((_, reject) => {
                signal.addEventListener("abort", () => reject(signal.reason), {once:true});
            });
            const timer = setTimeout(() => controller.abort(failure("FRAME_LOAD_FAILED")), 20000);
            const task = Promise.resolve().then(async () => {
                signal.throwIfAborted();
                const frame = await source.getFrame(index, signal);
                signal.throwIfAborted();
                return local ? frame : validate(frame, source);
            });
            controller.promise = Promise.race([task, cancelled]).then(frame => {
                signal.throwIfAborted();
                latency = 0.75 * latency + 0.25 * (Date.now() - started);
                cache.set(index, frame);
                bytes += frame.image.size;
                while (cache.size > 1 && (cache.size > 48 || bytes > 32 * 1024 * 1024)) {
                    const oldest = cache.keys().next().value;
                    bytes -= cache.get(oldest).image.size;
                    cache.delete(oldest);
                }
                return frame;
            }).finally(() => {
                clearTimeout(timer);
                if (pending.get(index) === controller) pending.delete(index);
            });
            pending.set(index, controller);
            return controller.promise;
        }

        function prefetch(index, loop) {
            const ahead = Math.min(count-1, 24, Math.max(2, Math.ceil(2 * fps * latency / 1000)));
            for (let offset = 1; offset <= ahead && pending.size < 3; offset++) {
                if (!loop && index + offset >= count) break;
                const next = (index + offset) % count;
                if (!cache.has(next) && !pending.has(next)) {
                    read(next).catch(error => {
                        if (error?.code === "SOURCE_CHANGED") changed();
                    });
                }
            }
        }
        return {read, prefetch, cancelExcept, cached:index => cache.has(index)};
    }
    // Keep timing independent of the UI. A slow decode must not skip a frame.
    function playback(player, advance, ended) {
        let timer;
        function stop() {
            clearInterval(timer);
            timer = undefined;
        }
        function start() {
            stop();
            timer = setInterval(() => {
                const next = player.currentFrame + 1;
                if (next === player.frameCount && !player.loop) ended();
                else if (player.frameCount > 1) advance(next % player.frameCount);
            }, 1000 / player.fps);
        }
        return {start, stop};
    }
    return Object.freeze({VERSION, check, fromFile, stream, playback, failure, abort});
})();

// Temporary bridge for the old Django templates until stage 6.
(() => {
    "use strict";
    if (typeof PanetixTemplate !== "undefined") return;
    const {VERSION} = PanetixEngine;
    function createStream(config, count) {
        const cache = new Map();
        const pending = new Map();
        const fps = Number(config.fps) || 12;
        const maxBytes = 32 * 1024 * 1024;
        let bytes = 0, latency = 120;

        function read(index) {
            if (cache.has(index)) {
                const frame = cache.get(index);
                cache.delete(index);
                cache.set(index, frame);
                return Promise.resolve(frame);
            }
            if (pending.has(index)) return pending.get(index).promise;
            const url = new URL(config.url, location.href);
            if (url.origin !== location.origin) throw new Error("Invalid origin");
            url.searchParams.set("index", index);
            url.searchParams.set("version", config.version);
            const controller = new AbortController();
            const timeout = setTimeout(() => controller.abort(), 20000);
            const started = Date.now();
            const promise = fetch(url, {signal:controller.signal, mode:"same-origin"})
                .then(async response => {
                    if (!response.ok) throw new Error(String(response.status));
                    const blob = await response.blob();
                    if (controller.signal.aborted || blob.type !== "image/png" || !blob.size)
                        throw new Error("Invalid frame");
                    const color = response.headers.get("X-Frame-Background");
                    const frame = [blob, color === "#000000" ? color : "#ffffff"];
                    latency = 0.75 * latency + 0.25 * (Date.now() - started);
                    cache.set(index, frame);
                    bytes += blob.size;
                    while (cache.size > 1 && (cache.size > 48 || bytes > maxBytes)) {
                        const oldest = cache.keys().next().value;
                        bytes -= cache.get(oldest)[0].size;
                        cache.delete(oldest);
                    }
                    return frame;
                })
                .finally(() => {
                    clearTimeout(timeout);
                    if (pending.get(index)?.controller === controller) pending.delete(index);
                });
            pending.set(index, {controller, promise});
            return promise;
        }

        function cancelExcept(index) {
            for (const [key, request] of pending) {
                if (key !== index) {
                    request.controller.abort();
                    pending.delete(key);
                }
            }
        }

        function prefetch(index) {
            const ahead = Math.min(count-1, 24, Math.max(2, Math.ceil(2 * fps * latency / 1000)));
            for (let offset = 1; offset <= ahead && pending.size < 3; offset++) {
                const next = (index + offset) % count;
                if (!cache.has(next) && !pending.has(next)) read(next).catch(() => {});
            }
        }
        return {read, prefetch, cancelExcept};
    }

    document.addEventListener("DOMContentLoaded", () => {
        const image = document.getElementById("frame-display");
        const slider = document.getElementById("frame-slider");
        const button = document.getElementById("play-pause-btn");
        const counter = document.getElementById("frame-counter");
        const input = document.getElementById("panetix-file");
        if (input) input.accept = PpaaaaaFormat.EXTENSIONS.join(",");
        const version = document.getElementById("px-version");
        if (version) {
            version.textContent = VERSION;
            document.title = "Panetix " + VERSION;
        }
        const status = document.getElementById("panetix-status");
        const title = document.getElementById("panetix-title");
        const description = document.getElementById("panetix-description");
        if (!image || !slider || !button || !counter) return;
        let frames = [], backgrounds = [], fps = 12, current = 0, interval = null, urls = [];
        const stage = document.querySelector?.(".panetix-stage");
        const wheel = stage?.querySelector(".panetix-wheel");
        let visibleUrl = null;
        let count = 0, stream = null, generation = 0, loading = false;
        let seeking = false, seekTimer, failed = false, importing = false;

        function busy() {
            if (wheel) wheel.hidden = !(seeking || importing || loading);
        }

        async function show(index) {
            if (index < 0 || index >= count) return;
            const id = ++generation;
            current = index;
            loading = true;
            const timer = wheel && setTimeout(() => {
                if (id === generation) busy();
            }, 100);
            let nextUrl = null;
            try {
                let src = frames[index], color = backgrounds[index];
                if (stream) {
                    const [blob, background] = await stream.read(index);
                    if (id !== generation) return;
                    if (interval !== null) stream.prefetch(index);
                    nextUrl = URL.createObjectURL(blob);
                    src = nextUrl;
                    color = background;
                }
                if (id !== generation) return;
                if (typeof Image !== "undefined" && Image.prototype.decode) {
                    const frame = new Image();
                    frame.src = src;
                    await frame.decode();
                }
                if (id !== generation) return;
                image.src = src;
                image.hidden = false;
                image.style.backgroundColor = color || "#ffffff";
                slider.value = index;
                counter.textContent = (index+1) + " / " + count;
                if (visibleUrl) URL.revokeObjectURL(visibleUrl);
                visibleUrl = nextUrl;
                nextUrl = null;
            } catch (error) {
                if (id !== generation) return;
                pause();
                failed = true;
                counter.textContent = error.message === "409" ? "Мульт изменился. Обновите страницу." : "Ошибка загрузки";
                button.textContent = "Повторить";
            } finally {
                if (nextUrl) URL.revokeObjectURL(nextUrl);
                if (timer) clearTimeout(timer);
                if (id === generation) {
                    loading = false;
                    busy();
                }
            }
        }

        function pause() {
            clearInterval(interval); interval = null;
            button.textContent = "▶️ Воспроизвести";
        }
        function play() {
            if (interval !== null || !count) return;
            button.textContent = "⏸️ Пауза";
            interval = setInterval(() => {
                if (!loading && count > 1) show((current+1)%count);
            }, 1000/fps);
            if (!loading && !failed && stream && visibleUrl) stream.prefetch(current);
            if (failed) {
                failed = false;
                show(current);
            }
        }
        function release() {
            if (visibleUrl) URL.revokeObjectURL(visibleUrl);
            visibleUrl = null;
            for (const url of urls) URL.revokeObjectURL(url);
            urls = [];
        }
        function load(data, colors, rate, ownedUrls = [], total = data.length) {
            pause(); release();
            frames=data; backgrounds=colors; fps=rate; urls=ownedUrls;
            count=total; failed=false; slider.max=count-1; button.disabled=false; slider.disabled=false;
            play(); show(0); busy();
        }
        button.addEventListener("click",()=>interval === null ? play() : pause());
        slider.addEventListener("input", () => {
            pause();
            failed = false;
            const index = Number(slider.value);
            stream?.cancelExcept(index);
            if (wheel) {
                seeking = true;
                busy();
                clearTimeout(seekTimer);
                seekTimer = setTimeout(() => { seeking = false; busy(); }, 160);
            }
            return show(index);
        });
        if (stage?.dataset.url) {
            const total = Number(stage.dataset.count);
            stream = createStream(stage.dataset, total);
            load([], [], Number(stage.dataset.fps) || 12, [], total);
        } else if (window.framesData?.length) load(window.framesData,window.frameBackgrounds || [],window.fps || 12);
        else { slider.disabled=true; button.disabled=true; image.hidden=true; }
        input?.addEventListener("change",async()=>{
            const file=input.files[0]; input.value="";
            if(!file) return;
            importing=true; busy(); input.disabled=true; status.textContent="Проверка файла…";
            try {
                const {metadata:m,frames:blobs}=await PpaaaaaFormat.importFile(file,VERSION);
                const next=blobs.map(blob=>URL.createObjectURL(blob));
                load(next,m.frame_backgrounds,m.fps,next);
                title.textContent=m.title;
                description.textContent=m.description;
                status.textContent=m.frame_count+" кадров · "+m.fps+" FPS · "+m.width+" × "+m.height+" · Формат "+m.format_version;
            } catch(error) {
                status.textContent="Ошибка: "+error.message;
            } finally { importing=false; busy(); input.disabled=false; }
        });
        window.addEventListener("pagehide",event=>{pause();if(!event.persisted) { ++generation; stream?.cancelExcept(); release(); }});
    });
})();
