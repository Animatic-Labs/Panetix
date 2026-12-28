/* PX API 1.2. No DOM or network dependency in the frame stream. */
const PanetixEngine = (() => {
    "use strict";
    const VERSION = "1.2.0";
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

    async function fromFile(file, signal) {
        if (!(file instanceof File)) throw failure("INVALID_FILE");
        if (file.size > PpaaaaaFormat.LIMITS.archive) throw failure("LIMIT_EXCEEDED");
        let archive;
        try {
            archive = await PpaaaaaFormat.importFile(file, VERSION, undefined, {signal});
        } catch (error) {
            if (error.message.startsWith("Несовместимый формат")) throw failure("UNSUPPORTED_FORMAT");
            if (error.message.includes("лимит")) throw failure("LIMIT_EXCEEDED");
            throw failure("INVALID_FILE");
        }
        const {metadata:m, frames} = archive;
        return {
            width:m.width, height:m.height, frameCount:m.frame_count, fps:m.fps,
            sound:m.sound, metadata:{title:m.title, description:m.description, tags:m.tags},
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
