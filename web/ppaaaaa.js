/* Ppaaaaa format codec, shared with Panetix. See FORMAT.md. */
(function (root) {
    "use strict";
    const FORMAT_VERSION = "1.3";
    const MiB = 1024 * 1024;
    const LIMITS = Object.freeze({archive: 256 * MiB, total: 256 * MiB,
        metadata: 256 * 1024, frame: 32 * MiB, preview: 8 * MiB, count: 5000,
        width: 3000, height: 2000});
    const enc = new TextEncoder();
    const dec = new TextDecoder("utf-8", {fatal: true});
    const fail = message => { throw new Error(message); };
    const assert = (condition, message) => { if (!condition) fail(message); };
    const view = bytes => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const crcTable = Uint32Array.from({length: 256}, (_, n) => {
        for (let i = 0; i < 8; i++) n = (n >>> 1) ^ ((n & 1) ? 0xedb88320 : 0);
        return n >>> 0;
    });
    function crc32(bytes) {
        let c = 0xffffffff;
        for (const byte of bytes) c = (c >>> 8) ^ crcTable[(c ^ byte) & 255];
        return (c ^ 0xffffffff) >>> 0;
    }
    function versionParts(value, count) {
        assert(typeof value === "string" && value.length <= 32 &&
            new RegExp("^(0|[1-9][0-9]*)(\\.(0|[1-9][0-9]*)){" + (count - 1) + "}$").test(value),
            "Некорректная версия: " + String(value));
        const parts = value.split(".").map(Number);
        assert(parts.every(Number.isSafeInteger), "Некорректная версия");
        return parts;
    }
    function checkCompatibility(format, program) {
        const [major, minor] = versionParts(format, 2);
        const [pMajor, pMinor] = program === undefined
            ? versionParts(FORMAT_VERSION, 2) : versionParts(program, 3);
        assert(major === pMajor && minor <= pMinor,
            "Несовместимый формат файла " + format + ". " + (program === undefined
                ? "Поддерживаемый формат: " + FORMAT_VERSION : "Версия программы: " + program) + ".");
    }
    function checkProgram(program) {
        const supported = versionParts(program, 3).slice(0, 2).join(".");
        assert(supported === FORMAT_VERSION,
            "Версия программы " + program + " не соответствует кодеку " + FORMAT_VERSION);
    }
    const isBackground = c => typeof c === "string" && c.length === 7 && /^#[0-9a-f]{6}$/.test(c);
    const frameName = i => "frames/" + String(i + 1).padStart(6, "0") + ".png";
    function validateMetadata(m, program) {
        if (program !== undefined) checkProgram(program);
        assert(m && typeof m === "object" && !Array.isArray(m), "Некорректные метаданные");
        checkCompatibility(m.format_version, program);
        const integer = (v, min, max) => Number.isInteger(v) && v >= min && v <= max;
        const string = (v, max) => typeof v === "string" && v.length <= max;
        assert(m.editor && string(m.editor.name, 100) && m.editor.name.trim(), "Нет названия редактора");
        const editorVersion = versionParts(m.editor.version, 3);
        assert(editorVersion.slice(0, 2).join(".") === m.format_version, "Версия редактора не соответствует формату");
        assert(string(m.title, 100) && m.title.trim(), "Некорректное название");
        assert(string(m.description, 1000), "Некорректное описание");
        assert(Array.isArray(m.tags) && m.tags.length <= 20 && m.tags.every(t => string(t, 30) && t.trim()), "Некорректные теги");
        assert(integer(m.fps, 1, 30), "FPS должен быть целым числом от 1 до 30");
        assert(integer(m.width, 1, LIMITS.width) && integer(m.height, 1, LIMITS.height), "Недопустимый размер кадров");
        assert(integer(m.frame_count, 1, LIMITS.count), "Недопустимое количество кадров");
        assert(Array.isArray(m.frame_backgrounds) && m.frame_backgrounds.length === m.frame_count &&
            m.frame_backgrounds.every(c => m.format_version === "1.3" ? isBackground(c) :
                c === "#000000" || c === "#ffffff"), "Некорректные фоны кадров");
        return m;
    }
    async function inflate(parts, expected, format) {
        assert(typeof DecompressionStream !== "undefined", "Браузер не поддерживает распаковку. Обновите браузер.");
        const reader = new Blob(parts).stream().pipeThrough(new DecompressionStream(format)).getReader();
        const out = new Uint8Array(expected);
        let pos = 0;
        try {
            for (;;) {
                const {done, value} = await reader.read();
                if (done) break;
                assert(value.length <= expected - pos, "Превышен размер распакованных данных");
                out.set(value, pos);
                pos += value.length;
            }
            assert(pos === expected, "Неверный размер распакованных данных");
            return out;
        } finally {
            await reader.cancel().catch(() => {});
            reader.releaseLock();
        }
    }
    async function validatePNG(bytes, width, height, accept) {
        assert(bytes.length >= 45 && bytes.length <= LIMITS.frame, "Недопустимый размер PNG");
        const d = view(bytes);
        assert(d.getUint32(0) === 0x89504e47 && d.getUint32(4) === 0x0d0a1a0a, "Кадр не является PNG");
        let pos = 8, header = false, ended = false, dataEnded = false, palette = false;
        let depth, channels, interlace, color;
        const parts = [];
        while (pos < bytes.length) {
            assert(pos + 12 <= bytes.length, "Обрезанный PNG");
            const len = d.getUint32(pos), end = pos + 12 + len;
            assert(end <= bytes.length, "Обрезанный блок PNG");
            const type = dec.decode(bytes.subarray(pos + 4, pos + 8));
            assert(/^[A-Za-z]{4}$/.test(type) &&
                crc32(bytes.subarray(pos + 4, end - 4)) === d.getUint32(end - 4), "Повреждённый блок PNG");
            const start = pos + 8;
            if (!header) {
                assert(type === "IHDR" && len === 13 && d.getUint32(start) === width &&
                    d.getUint32(start + 4) === height, "Размер PNG не совпадает с метаданными");
                depth = bytes[start + 8]; color = bytes[start + 9]; interlace = bytes[start + 12];
                const depths = {0: [1,2,4,8,16], 2: [8,16], 3: [1,2,4,8], 4: [8,16], 6: [8,16]};
                channels = {0: 1, 2: 3, 3: 1, 4: 2, 6: 4}[color];
                assert(depths[color]?.includes(depth) && bytes[start + 10] === 0 &&
                    bytes[start + 11] === 0 && interlace <= 1, "Некорректный заголовок PNG");
                header = true;
            } else if (type === "IDAT") {
                assert(!dataEnded, "Непоследовательные блоки IDAT");
                parts.push(bytes.subarray(start, end - 4));
            } else {
                if (parts.length) dataEnded = true;
                if (type === "PLTE") {
                    assert(!palette && !parts.length && len > 0 && len <= 768 && len % 3 === 0, "Некорректная палитра");
                    palette = true;
                } else if (type === "IEND") {
                    assert(len === 0 && end === bytes.length && parts.length, "Некорректный конец PNG");
                    ended = true;
                } else {
                    assert(type !== "IHDR" && /^[a-z]/.test(type) &&
                        !["acTL","fcTL","fdAT","iCCP","zTXt","iTXt"].includes(type),
                        "Неподдерживаемый блок PNG: " + type);
                }
            }
            pos = end;
        }
        assert(ended && (color !== 3 || palette), "Неполный PNG");
        const passes = interlace ? [[0,0,8,8],[4,0,8,8],[0,4,4,8],[2,0,4,4],[0,2,2,4],[1,0,2,2],[0,1,1,2]] : [[0,0,1,1]];
        const rows = passes.map(([x,y,dx,dy]) => {
            const w = Math.ceil((width-x)/dx), h = Math.ceil((height-y)/dy);
            return w > 0 && h > 0 ? [Math.ceil(w * channels * depth / 8) + 1, h] : [0,0];
        });
        const raw = await inflate(parts, rows.reduce((s,[r,h]) => s+r*h,0), "deflate");
        let offset = 0;
        for (const [row, height] of rows) for (let y = 0; y < height; y++, offset += row)
            assert(raw[offset] <= 4, "Некорректный фильтр PNG");
        // Browser decoder additionally checks the image as it will be displayed.
        if (typeof createImageBitmap === "function") {
            const bitmap = await createImageBitmap(new Blob([bytes], {type:"image/png"}));
            // Only an explicit synchronous transfer gives the caller ownership.
            let taken = false;
            try {
                assert(bitmap.width === width && bitmap.height === height, "Неверный размер PNG");
                taken = accept?.(bitmap) === true;
            } finally {
                if (!taken) bitmap.close();
            }
        }
    }
    const blends = Object.freeze(["source-over","multiply","screen","overlay","darken","lighten","difference","lighter"]);
    async function validateLayers(data,meta) {
        const {stack,rows} = data ?? {};
        assert(Array.isArray(stack) && stack.length >= 1 && stack.length <= 16 &&
            stack.every(l => l && typeof l.name === "string" && l.name.trim() && l.name.length <= 60 &&
                typeof l.visible === "boolean" && typeof l.locked === "boolean" &&
                Number.isInteger(l.opacity) && l.opacity >= 0 && l.opacity <= 100 && blends.includes(l.blend)) &&
            Array.isArray(rows) && rows.length === meta.frame_count,"Некорректные слои");
        const checked = new Set();
        for (const row of rows) {
            assert(Array.isArray(row) && row.length === stack.length,"Неверное число слоёв");
            for (const cell of row) {
                if (cell === null || checked.has(cell)) continue;
                await validateFrame(fromDataURL(cell),meta.width,meta.height);
                checked.add(cell);
            }
        }
    }

    function allowedName(name) {
        return name === "layers.json" || /^frames\/[0-9]{6}\.webp$/.test(name) || /^audio\/[0-9]{3}\.bin$/.test(name) || name === "metadata.json" || name === "preview.gif" || /^frames\/[0-9]{6}\.png$/.test(name);
    }
    function entryLimit(name) {
        if (name.startsWith("audio/")) return 64 * MiB;
        return name === "metadata.json" ? LIMITS.metadata : name === "preview.gif" ? LIMITS.preview : LIMITS.frame;
    }
    // Strict single-disk ZIP32: central directory and local headers must agree.
    async function readZip(file) {
        assert(file.size >= 22 && file.size <= LIMITS.archive, "Недопустимый размер архива");
        const bytes = new Uint8Array(await file.arrayBuffer()), d = view(bytes);
        const end = bytes.length - 22;
        assert(d.getUint32(end,true) === 0x06054b50 && d.getUint16(end+20,true) === 0 &&
            d.getUint16(end+4,true) === 0 && d.getUint16(end+6,true) === 0, "Некорректный или неподдерживаемый ZIP");
        const count = d.getUint16(end+10,true), start = d.getUint32(end+16,true);
        assert(count === d.getUint16(end+8,true) && count >= 2 && count <= LIMITS.count+130 &&
            start + d.getUint32(end+12,true) === end, "Некорректный каталог ZIP");
        const entries = new Map(), ranges = [];
        let pos = start, total = 0;
        for (let i = 0; i < count; i++) {
            assert(pos+46 <= end && d.getUint32(pos,true) === 0x02014b50, "Повреждённый каталог ZIP");
            const flags = d.getUint16(pos+8,true), method = d.getUint16(pos+10,true);
            const crc = d.getUint32(pos+16,true), compressed = d.getUint32(pos+20,true), size = d.getUint32(pos+24,true);
            const n = d.getUint16(pos+28,true), extra = d.getUint16(pos+30,true), comment = d.getUint16(pos+32,true);
            const local = d.getUint32(pos+42,true), next = pos+46+n+extra+comment;
            assert(next <= end && n <= 64 && !(flags & ~0x800) && (method === 0 || method === 8) &&
                d.getUint16(pos+34,true) === 0 && ((d.getUint32(pos+38,true) >>> 16) & 0xf000) !== 0xa000,
                "Неподдерживаемая запись ZIP");
            const name = dec.decode(bytes.subarray(pos+46,pos+46+n));
            assert(allowedName(name) && !entries.has(name), "Недопустимое или повторное имя в архиве: " + name);
            assert(size > 0 && size <= entryLimit(name) && (total += size) <= LIMITS.total, "Превышен лимит распаковки");
            assert(local+30 <= start && d.getUint32(local,true) === 0x04034b50 &&
                d.getUint16(local+6,true) === flags && d.getUint16(local+8,true) === method &&
                d.getUint32(local+14,true) === crc && d.getUint32(local+18,true) === compressed &&
                d.getUint32(local+22,true) === size && d.getUint16(local+26,true) === n, "Заголовки ZIP не совпадают");
            const data = local+30+n+d.getUint16(local+28,true);
            assert(data+compressed <= start && dec.decode(bytes.subarray(local+30,local+30+n)) === name &&
                (method !== 0 || size === compressed), "Повреждённая запись ZIP");
            ranges.push([local,data+compressed]);
            entries.set(name,{data,compressed,size,crc,method});
            pos = next;
        }
        assert(pos === end, "Некорректный каталог ZIP");
        ranges.sort((a,b) => a[0]-b[0]);
        let cursor = 0;
        for (const [a,b] of ranges) { assert(a === cursor, "Перекрытие или скрытые данные ZIP"); cursor = b; }
        assert(cursor === start, "Скрытые данные ZIP");
        return {entries, async get(name) {
            const e = entries.get(name);
            assert(e, "Отсутствует " + name);
            const compressed = bytes.subarray(e.data,e.data+e.compressed);
            const raw = e.method === 0 ? compressed : await inflate([compressed],e.size,"deflate-raw");
            assert(crc32(raw) === e.crc, "Неверная контрольная сумма: " + name);
            return raw;
        }};
    }
    function writeZip(entries) {
        const parts = [], directory = [];
        let offset = 0, dirSize = 0, total = 0;
        for (const [name, raw] of entries) {
            assert(raw.length <= entryLimit(name) && (total += raw.length) <= LIMITS.total, "Мульт слишком большой");
            const n = enc.encode(name), crc = crc32(raw);
            const local = new Uint8Array(30+n.length), l = view(local);
            l.setUint32(0,0x04034b50,true); l.setUint16(4,20,true); l.setUint16(6,0x800,true); l.setUint16(12,33,true);
            l.setUint32(14,crc,true); l.setUint32(18,raw.length,true); l.setUint32(22,raw.length,true); l.setUint16(26,n.length,true);
            local.set(n,30);
            const central = new Uint8Array(46+n.length), c = view(central);
            c.setUint32(0,0x02014b50,true); c.setUint16(4,20,true); c.setUint16(6,20,true);
            c.setUint16(8,0x800,true); c.setUint16(14,33,true); c.setUint32(16,crc,true); c.setUint32(20,raw.length,true);
            c.setUint32(24,raw.length,true); c.setUint16(28,n.length,true); c.setUint32(42,offset,true); central.set(n,46);
            parts.push(local,raw); directory.push(central);
            offset += local.length+raw.length; dirSize += central.length;
        }
        const end = new Uint8Array(22), d = view(end);
        d.setUint32(0,0x06054b50,true); d.setUint16(8,entries.length,true); d.setUint16(10,entries.length,true);
        d.setUint32(12,dirSize,true); d.setUint32(16,offset,true);
        assert(offset+dirSize+22 <= LIMITS.archive, "Мульт слишком большой");
        return new Blob([...parts,...directory,end],{type:"application/zip"});
    }
    async function validateFrame(blob, width, height, accept) {
        assert(blob instanceof Blob && blob.type === "image/png" && blob.size <= LIMITS.frame, "Неверный PNG");
        await validatePNG(new Uint8Array(await blob.arrayBuffer()), width, height, accept);
    }
    // GIF is a presentation format. Decode individual image blocks through
    // the browser, composing offsets and disposal on one logical canvas.
    const GIF_PIXELS = 600_000_000;
    const le = n => [n & 255, n >> 8 & 255];

    function gifTimeline(delays, maxFps, maxFrames) {
        // Compare cumulative boundaries, so rounding does not accumulate.
        // On ties prefer fewer duplicates. GIF time units are centiseconds.
        let best;
        for (let fps = 1; fps <= maxFps; fps++) {
            let time = 0, count = 0, error = 0;
            const copies = [];
            for (const delay of delays) {
                time += delay;
                const end = Math.max(count + 1, Math.round(time * fps / 100));
                copies.push(end - count);
                count = end;
                error += Math.abs(count * 100 / fps - time);
            }
            if (count <= maxFrames && (!best || error < best.error - 1e-6))
                best = {fps, copies, count, error};
        }
        assert(best, "Превышен лимит длительности GIF");
        return best;
    }

    async function importGif(file, options) {
        const {signal, maxFps = 30, maxFrames = LIMITS.count} = options;
        const data = new Uint8Array(await file.arrayBuffer());
        const invalid = "Повреждён GIF";
        let pos = 0;
        function take(n) {
            assert(pos + n <= data.length, invalid);
            const bytes = data.subarray(pos, pos + n);
            pos += n;
            return bytes;
        }
        const byte = () => take(1)[0];
        const word = () => byte() + 256 * byte();
        const table = flags => take(flags & 128 ? 6 << (flags & 7) : 0);
        const skipBlocks = () => {
            while (true) {
                const n = byte();
                if (!n) return;
                take(n);
            }
        };
        assert(["GIF87a","GIF89a"].includes(dec.decode(take(6))), invalid);
        const width = word(), height = word();
        assert(width && height && width <= LIMITS.width && height <= LIMITS.height,
            "Превышен лимит размера GIF");
        const flags = byte(), background = byte();
        byte(); // Pixel aspect ratio
        const globalTable = table(flags);
        const blocks = [];
        let control;
        for (;;) {
            const marker = byte();
            if (marker === 0x3b) break;
            if (marker === 0x21) {
                const label = byte();
                if (label === 0xf9) {
                    assert(byte() === 4, invalid);
                    control = take(4);
                    assert(byte() === 0, invalid);
                } else {
                    assert(label !== 1, "Текстовые блоки GIF не поддерживаются");
                    skipBlocks();
                }
                continue;
            }
            assert(marker === 0x2c, invalid);
            const x = word(), y = word(), w = word(), h = word(), packed = byte();
            assert(w && h && x + w <= width && y + h <= height, invalid);
            const palette = packed & 128 ? table(packed) : globalTable;
            assert(palette.length, invalid);
            const start = pos, bits = byte();
            assert(bits >= 2 && bits <= 8 && data[pos], invalid);
            skipBlocks();
            assert(pos - start <= LIMITS.frame && blocks.length < Math.min(maxFrames, LIMITS.count)
                && (blocks.length + 1) * width * height <= GIF_PIXELS, "Превышен лимит GIF");
            const delay = control ? control[1] + 256 * control[2] : 0;
            const disposal = control ? (control[0] >> 2) & 7 : 0;
            assert(disposal <= 3, invalid);
            const transparent = control && (control[0] & 1) ? control[3] : null;
            blocks.push({x,y,w,h,packed,palette,delay:delay || 10,disposal,transparent,
                pixels:data.subarray(start,pos)});
            control = null;
        }
        assert(blocks.length && pos === data.length, invalid);
        const timeline = gifTimeline(blocks.map(b => b.delay), Math.min(30, maxFps),
            Math.min(maxFrames, LIMITS.count, Math.floor(GIF_PIXELS / (width * height))));
        const canvas = document.createElement("canvas");
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext("2d", {willReadFrequently:true});
        function clear(b, x, y, w, h) {
            if (b.transparent !== null || background * 3 >= globalTable.length) {
                ctx.clearRect(x,y,w,h);
            } else {
                const at = background * 3;
                ctx.fillStyle = "rgb(" + globalTable.subarray(at,at+3).join(",") + ")";
                ctx.fillRect(x,y,w,h);
            }
        }
        clear(blocks[0],0,0,width,height);
        const frames = [];
        let total = 0;
        for (const [i,b] of blocks.entries()) {
            signal?.throwIfAborted();
            const {x,y,w,h,palette,packed,transparent,pixels,disposal} = b;
            const header = [71,73,70,56,57,97,...le(w),...le(h),
                0xf0 | (Math.log2(palette.length / 3) - 1),0,0];
            const descriptor = [0x2c,0,0,0,0,...le(w),...le(h),packed & 64];
            const gce = transparent === null ? [] : [0x21,0xf9,4,1,0,0,transparent,0];
            const part = new Blob([new Uint8Array(header),palette,new Uint8Array(gce),
                new Uint8Array(descriptor),pixels,new Uint8Array([0x3b])], {type:"image/gif"});
            const restore = disposal === 3 ? ctx.getImageData(x,y,w,h) : null;
            const bitmap = await createImageBitmap(part);
            try { ctx.drawImage(bitmap,x,y); } finally { bitmap.close(); }
            const png = await new Promise(resolve => canvas.toBlob(resolve,"image/png"));
            assert(png && png.size <= LIMITS.frame, invalid);
            total += png.size * timeline.copies[i];
            assert(total <= LIMITS.total, "Превышен лимит кадров GIF");
            for (let j = 0; j < timeline.copies[i]; j++) frames.push(png);
            if (restore) ctx.putImageData(restore,x,y);
            else if (disposal === 2) clear(b,x,y,w,h);
        }
        const title = file.name.slice(0,-4).trim().slice(0,100) || "GIF";
        return {metadata:{width,height,title,description:"",tags:[],fps:timeline.fps,
            frame_count:frames.length,frame_backgrounds:frames.map(() => "#ffffff")},frames};
    }

    // Validate the EBML document type and read track descriptors. The browser
    // performs the actual decoding (VP8, VP9 or AV1 as supported).
    function webmTracks(data) {
        const invalid = "Повреждён WebM";
        let pos = 0;
        function vint(end, id = false) {
            assert(pos < end && data[pos], invalid);
            let mask = 128, n = 1;
            while (!(data[pos] & mask)) { mask >>= 1; n++; }
            assert(pos + n <= end && (!id || n <= 4), invalid);
            let value = data[pos++] & (id ? 255 : mask - 1);
            let unknown = !id && value === mask - 1;
            for (let i = 1; i < n; i++) {
                unknown = unknown && data[pos] === 255;
                value = value * 256 + data[pos++];
            }
            assert(unknown || Number.isSafeInteger(value), invalid);
            return unknown ? null : value;
        }
        function element(end) {
            const id = vint(end, true), size = vint(end);
            const stop = size === null ? end : pos + size;
            assert(stop <= end, invalid);
            return {id, stop, unknown:size === null};
        }
        function children(end, visit) {
            while (pos < end) {
                const item = element(end);
                assert(!item.unknown, invalid);
                visit(item.id, item.stop);
                pos = item.stop;
            }
        }
        function uint(end) {
            assert(end - pos <= 8 && end > pos, invalid);
            let value = 0;
            while (pos < end) value = value * 256 + data[pos++];
            return value;
        }
        const header = element(data.length);
        assert(header.id === 0x1a45dfa3 && !header.unknown, invalid);
        let type;
        children(header.stop, (id,end) => {
            if (id === 0x4282) type = dec.decode(data.subarray(pos,end));
        });
        assert(type === "webm", invalid);
        const segment = element(data.length);
        assert(segment.id === 0x18538067, invalid);
        let video = false, audio = false, fps;
        while (pos < segment.stop) {
            const item = element(segment.stop);
            assert(!item.unknown, invalid);
            if (item.id === 0x1654ae6b) {
                children(item.stop, (id,end) => {
                    if (id !== 0xae) return;
                    let kind, duration;
                    children(end, (key,stop) => {
                        if (key === 0x83) kind = uint(stop);
                        if (key === 0x23e383) duration = uint(stop);
                    });
                    if (kind === 1 && !video) {
                        video = true;
                        if (duration > 0) fps = Math.round(1e9 / duration);
                    }
                    if (kind === 2) audio = true;
                });
                break;
            }
            pos = item.stop;
        }
        assert(video, invalid);
        return {audio, fps};
    }

    function videoEvent(video, event, signal, action) {
        signal?.throwIfAborted();
        return new Promise((resolve, reject) => {
            const finish = error => {
                clearTimeout(timer);
                video.removeEventListener(event, ready);
                video.removeEventListener("error", failed);
                signal?.removeEventListener("abort", cancel);
                error ? reject(error) : resolve();
            };
            const ready = () => finish();
            const failed = () => finish(Error("Не удалось декодировать WebM"));
            const cancel = () => finish(signal.reason);
            const timer = setTimeout(failed, 15000);
            video.addEventListener(event, ready, {once:true});
            video.addEventListener("error", failed, {once:true});
            signal?.addEventListener("abort", cancel, {once:true});
            try { action(); } catch (error) { finish(error); }
        });
    }

    // Keep an audio-only PCM file when it fits the existing sound budget.
    // A longer compressed track can still use the original WebM if it fits.
    function webmSoundFile(audio, file) {
        const channels = audio.numberOfChannels, size = audio.length * channels * 2;
        if (size + 44 > 64 * MiB) {
            assert(file.size <= 64 * MiB, "Превышен лимит звука WebM");
            return file;
        }
        const raw = new ArrayBuffer(size + 44), data = new DataView(raw);
        const tag = (at, text) => new Uint8Array(raw,at,text.length).set(enc.encode(text));
        tag(0,"RIFF"); data.setUint32(4,size+36,true);
        tag(8,"WAVEfmt "); data.setUint32(16,16,true);
        data.setUint16(20,1,true); data.setUint16(22,channels,true);
        data.setUint32(24,audio.sampleRate,true);
        data.setUint32(28,audio.sampleRate*channels*2,true);
        data.setUint16(32,channels*2,true); data.setUint16(34,16,true);
        tag(36,"data"); data.setUint32(40,size,true);
        const samples = Array.from({length:channels},(_,i)=>audio.getChannelData(i));
        for (let i=0; i<audio.length; i++) {
            for (let c=0; c<channels; c++) {
                const sample = Math.max(-1,Math.min(1,samples[c][i]));
                data.setInt16(44+2*(i*channels+c),sample*(sample<0?32768:32767),true);
            }
        }
        return new Blob([raw],{type:"audio/wav"});
    }

    async function importWebM(file, options) {
        const {signal, maxFps = 30, maxFrames = LIMITS.count} = options;
        signal?.throwIfAborted();
        const raw = await file.arrayBuffer();
        const tracks = webmTracks(new Uint8Array(raw));
        signal?.throwIfAborted();
        const video = document.createElement("video");
        const url = URL.createObjectURL(new Blob([file], {type:"video/webm"}));
        video.preload = "auto";
        video.muted = true;
        try {
            await videoEvent(video,"loadeddata",signal,() => { video.src = url; });
            const width = video.videoWidth, height = video.videoHeight;
            assert(width && height && width <= LIMITS.width && height <= LIMITS.height,
                "Превышен лимит размера WebM");
            if (!Number.isFinite(video.duration))
                await videoEvent(video,"seeked",signal,() => { video.currentTime = LIMITS.count + 1; });
            const duration = video.duration;
            assert(Number.isFinite(duration) && duration > 0, "Неизвестная длительность WebM");
            const fps = Math.min(30,maxFps,Math.max(1,tracks.fps || 30));
            const count = Math.max(1,Math.round(duration * fps));
            assert(count <= Math.min(maxFrames,LIMITS.count) && count * width * height <= GIF_PIXELS,
                "Превышен лимит кадров WebM");
            const canvas = document.createElement("canvas");
            canvas.width = width;
            canvas.height = height;
            const ctx = canvas.getContext("2d");
            const frames = [];
            let total = 0;
            for (let i = 0; i < count; i++) {
                signal?.throwIfAborted();
                const time = Math.min((i + .5) / fps, duration - Math.min(.001,duration / 2));
                if (Math.abs(video.currentTime - time) > 1e-6)
                    await videoEvent(video,"seeked",signal,() => { video.currentTime = time; });
                ctx.clearRect(0,0,width,height);
                ctx.drawImage(video,0,0);
                const png = await new Promise(resolve => canvas.toBlob(resolve,"image/png"));
                assert(png && png.size <= LIMITS.frame && (total += png.size) <= LIMITS.total,
                    "Превышен лимит кадров WebM");
                frames.push(png);
            }
            const title = file.name.slice(0,-5).trim().slice(0,100) || "WebM";
            const metadata = {width,height,title,description:"",tags:[],fps,
                frame_count:count,frame_backgrounds:frames.map(() => "#ffffff")};
            if (tracks.audio) {
                assert(duration <= 900, "Превышен лимит звука WebM");
                const decoder = new OfflineAudioContext(2,1,44100);
                const audio = await decoder.decodeAudioData(raw);
                signal?.throwIfAborted();
                assert(audio.numberOfChannels <= 2 && audio.duration <= 900,
                    "Превышен лимит звука WebM");
                const length = Math.min(audio.duration,count/fps);
                metadata.sound = checkSound({mode:"loop",files:[webmSoundFile(audio,file)],clips:[{file:0,track:0,
                    at:0,start:0,length,volume:1,muted:false,fadeIn:0,fadeOut:0}]});
            }
            return {metadata,frames};
        } finally {
            video.removeAttribute("src");
            video.load();
            URL.revokeObjectURL(url);
        }
    }

    // Exact local palette for flat drawings. For richer frames use the
    // average colour in each occupied 3:3:2 RGB bucket.
    function indexGif(rgba) {
        const palette = new Uint8Array(768), indices = new Uint8Array(rgba.length / 4);
        const colors = new Map();
        for (let i = 0; i < indices.length; i++) {
            const j = i * 4;
            const color = rgba[j] << 16 | rgba[j+1] << 8 | rgba[j+2];
            if (!colors.has(color)) {
                if (colors.size === 256) {
                    const sums = new Uint32Array(768), counts = new Uint32Array(256);
                    for (let k = 0; k < indices.length; k++) {
                        const t = k * 4;
                        const key = (rgba[t] & 224) | (rgba[t+1] >> 3 & 28) | (rgba[t+2] >> 6);
                        counts[key]++;
                        indices[k] = key;
                        for (let c = 0; c < 3; c++) sums[3*key+c] += rgba[t+c];
                    }
                    for (let k = 0; k < palette.length; k++)
                        palette[k] = Math.round(sums[k] / (counts[Math.floor(k/3)] || 1));
                    break;
                }
                palette.set(rgba.subarray(j,j+3),colors.size*3);
                colors.set(color,colors.size);
            }
            indices[i] = colors.get(color);
        }
        return {palette,indices};
    }

    function gifLzw(indices) {
        const bytes = new Uint8Array(indices.length * 2 + 16);
        let at = 0, buffer = 0, bits = 0, width = 9, next = 258;
        const dictionary = new Map();
        function write(code) {
            buffer |= code << bits;
            bits += width;
            while (bits >= 8) {
                bytes[at++] = buffer & 255;
                buffer >>>= 8;
                bits -= 8;
            }
            if (next === 1 << width && width < 12) width++;
        }
        write(256);
        let prefix = indices[0];
        for (let i = 1; i < indices.length; i++) {
            const key = prefix << 8 | indices[i];
            const match = dictionary.get(key);
            if (match !== undefined) {
                prefix = match;
                continue;
            }
            write(prefix);
            if (next < 4096) dictionary.set(key,next++);
            else {
                write(256);
                dictionary.clear();
                width = 9;
                next = 258;
            }
            prefix = indices[i];
        }
        write(prefix);
        write(257);
        if (bits) bytes[at++] = buffer;
        const blocks = new Uint8Array(2 + at + Math.ceil(at / 255));
        blocks[0] = 8;
        let pos = 1;
        for (let start = 0; start < at; start += 255) {
            const n = Math.min(255,at-start);
            blocks[pos++] = n;
            blocks.set(bytes.subarray(start,start+n),pos);
            pos += n;
        }
        return blocks;
    }

    async function exportGif(meta, frames) {
        const {width,height,fps,frame_backgrounds:backgrounds} = meta;
        assert(width * height * frames.length <= GIF_PIXELS, "Превышен лимит GIF");
        const canvas = document.createElement("canvas");
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext("2d",{willReadFrequently:true});
        const parts = [new Uint8Array([71,73,70,56,57,97,...le(width),...le(height),0x70,0,0,
            0x21,0xff,11,...enc.encode("NETSCAPE2.0"),3,1,0,0,0])];
        let size = parts[0].length + 1;
        for (const [i,frame] of frames.entries()) {
            const bitmap = await createImageBitmap(frame);
            try {
                ctx.fillStyle = backgrounds[i];
                ctx.fillRect(0,0,width,height);
                ctx.drawImage(bitmap,0,0,width,height);
            } finally { bitmap.close(); }
            const {palette,indices} = indexGif(ctx.getImageData(0,0,width,height).data);
            const delay = Math.round((i+1)*100/fps) - Math.round(i*100/fps);
            const header = new Uint8Array([0x21,0xf9,4,4,...le(delay),0,0,
                0x2c,0,0,0,0,...le(width),...le(height),0x87]);
            const blocks = gifLzw(indices);
            size += header.length + palette.length + blocks.length;
            assert(size <= LIMITS.archive, "Превышен лимит размера GIF");
            parts.push(header,palette,blocks);
        }
        return new Blob([...parts,new Uint8Array([0x3b])],{type:"image/gif"});
    }

    async function importFile(file, program, accept, options = {}) {
        assert(file.size <= LIMITS.archive, "Превышен лимит файла");
        if (typeof file.name === "string") {
            const name = file.name.toLowerCase();
            if (name.endsWith(".gif")) return importGif(file, options);
            if (name.endsWith(".webm")) return importWebM(file, options);
            assert(name.endsWith(".ppaaaaa"), "Неподдерживаемое расширение файла");
        }
        const zip = await readZip(file);
        const metadata = validateMetadata(JSON.parse(dec.decode(await zip.get("metadata.json"))),program);
        const audio = metadata.sound;
        const count = audio?.files ?? 0;
        assert(audio === undefined || (metadata.format_version !== "1.0" && Number.isInteger(count) &&
            count >= 0 && count <= 128 && audio.files === count), "Неверные данные звука");
        if (audio) {
            audio.files = [];
            let size = 0;
            for (let i = 0; i < count; i++) {
                const raw = await zip.get(audioName(i));
                assert((size += raw.length) <= 64 * MiB, "Превышен лимит звука");
                audio.files.push(new Blob([raw]));
            }
            checkSound(audio);
        }
        assert(!("layers" in metadata), "Слои должны храниться отдельно");
        const layered = zip.entries.has("layers.json");
        if (layered) {
            assert(["1.2","1.3"].includes(metadata.format_version),"Версия без слоёв");
            metadata.layers = JSON.parse(dec.decode(await zip.get("layers.json")));
            await validateLayers(metadata.layers,metadata);
        }
        const expected = Number(layered)+metadata.frame_count+count+1+Number(zip.entries.has("preview.gif"));
        assert(zip.entries.size === expected, "Количество файлов не соответствует метаданным");
        const frames = [];
        let decodedSize = 0;
        for (let i = 0; i < metadata.frame_count; i++) {
            options.signal?.throwIfAborted();
            const webp = frameName(i).replace(".png",".webp");
            if (metadata.format_version !== "1.0" && zip.entries.has(webp)) {
                const bytes = await zip.get(webp);
                const canvas = await decodeLossless(bytes,metadata.width,metadata.height);
                const png = await new Promise(resolve=>canvas.toBlob(resolve));
                await validateFrame(png,metadata.width,metadata.height,bitmap=>accept?.(bitmap,png,i));
                assert((decodedSize+=png.size)<=LIMITS.total,"Превышен лимит кадров");
                frames.push(png);
                continue;
            }
            const raw = await zip.get(frameName(i));
            const blob = new Blob([raw],{type:"image/png"});
            await validatePNG(raw,metadata.width,metadata.height, bitmap => accept?.(bitmap, blob, i));
            assert((decodedSize+=blob.size)<=LIMITS.total,"Превышен лимит кадров");
            frames.push(blob);
        }
        if (zip.entries.has("preview.gif")) {
            const raw = await zip.get("preview.gif");
            assert(raw.length >= 14 && ["GIF87a","GIF89a"].includes(dec.decode(raw.subarray(0,6))) &&
                raw[raw.length-1] === 0x3b, "Некорректное GIF-превью");
            // Preview is never decoded or displayed by either application.
        }
        return {metadata,frames};
    }
    async function decodeLossless(bytes,width,height) {
        assert(bytes.length >= 25,"Неверный WebP Lossless");
        const d = new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
        const size = d.getUint32(16,true), bits = d.getUint32(21,true);
        assert(d.getUint32(0)===0x52494646 && d.getUint32(4,true)===bytes.length-8 &&
            d.getUint32(8)===0x57454250 && d.getUint32(12)===0x5650384c &&
            20+size+(size%2)===bytes.length && bytes[20]===47 && bits>>>29===0 &&
            (bits&16383)+1===width && ((bits>>>14)&16383)+1===height, "Неверный WebP Lossless");
        const bitmap = await createImageBitmap(new Blob([bytes],{type:"image/webp"}));
        try {
            assert(bitmap.width===width && bitmap.height===height,"Неверный размер WebP");
            const canvas = document.createElement("canvas");
            canvas.width=width;
            canvas.height=height;
            canvas.getContext("2d").drawImage(bitmap,0,0);
            return canvas;
        } finally { bitmap.close(); }
    }

    async function encodeLossless(blob,width,height) {
        if (typeof document==="undefined") return null;
        const bitmap = await createImageBitmap(blob);
        try {
            const canvas = document.createElement("canvas");
            canvas.width=width;
            canvas.height=height;
            const ctx=canvas.getContext("2d");
            ctx.drawImage(bitmap,0,0);
            const encoded=await new Promise(resolve=>canvas.toBlob(resolve,"image/webp",1));
            if (encoded?.type!=="image/webp" || encoded.size>=blob.size) return null;
            let bytes=new Uint8Array(await encoded.arrayBuffer());
            // Canvas may wrap VP8L in VP8X with a colour profile.
            const view=new DataView(bytes.buffer);
            if (view.getUint32(12)===0x56503858) {
                for (let p=12;p+8<=bytes.length;) {
                    const length=view.getUint32(p+4,true);
                    const end=p+8+length+(length%2);
                    if (view.getUint32(p)===0x5650384c && end<=bytes.length) {
                        bytes.copyWithin(12,p,end);
                        bytes=bytes.subarray(0,12+end-p);
                        new DataView(bytes.buffer).setUint32(4,bytes.length-8,true);
                        break;
                    }
                    p=end;
                }
            }
            const decoded=await decodeLossless(bytes,width,height);
            const pixels=decoded.getContext("2d").getImageData(0,0,width,height).data;
            const original=ctx.getImageData(0,0,width,height).data;
            for (let i=0;i<original.length;i++) if (pixels[i]!==original[i]) return null;
            return bytes;
        } catch { return null; }
        finally { bitmap.close(); }
    }

    const audioName = i => "audio/" + String(i).padStart(3,"0") + ".bin";
    async function exportFile(metadata, frames, editor) {
        const m = validateMetadata({
            ...metadata, format_version: FORMAT_VERSION,
            editor: {name: editor?.name, version: editor?.version},
            frame_count: frames.length
        }, editor?.version);
        const files = m.sound ? checkSound(m.sound).files : [];
        if (m.sound) m.sound = {...m.sound,files:files.length};
        const layers = m.layers;
        delete m.layers;
        const entries = [["metadata.json",enc.encode(JSON.stringify(m))]];
        let total = entries[0][1].length;
        if (layers) {
            const bytes = enc.encode(JSON.stringify(layers));
            assert(bytes.length <= LIMITS.frame,"Слои занимают больше 32 МиБ");
            await validateLayers(layers,m);
            entries.push(["layers.json",bytes]);
            total += bytes.length;
        }
        for (const [i,file] of files.entries()) {
            entries.push([audioName(i),new Uint8Array(await file.arrayBuffer())]);
            total += file.size;
        }
        for (let i = 0; i < frames.length; i++) {
            assert(frames[i].size <= LIMITS.frame && (total += frames[i].size) <= LIMITS.total,"Мульт слишком большой");
            const raw = new Uint8Array(await frames[i].arrayBuffer());
            await validatePNG(raw,m.width,m.height);
            const smaller = await encodeLossless(frames[i],m.width,m.height);
            entries.push(smaller ? [frameName(i).replace(".png",".webp"),smaller] : [frameName(i),raw]);
        }
        return writeZip(entries);
    }
    function fromDataURL(url) {
        assert(typeof url === "string" && url.startsWith("data:image/png;base64,") && url.length <= LIMITS.frame*2,"Некорректный PNG");
        const binary = atob(url.slice(22));
        return new Blob([Uint8Array.from(binary,c=>c.charCodeAt(0))],{type:"image/png"});
    }
    function toDataURL(blob) {
        return new Promise((resolve,reject) => {
            const r = new FileReader(); r.onload=()=>resolve(r.result); r.onerror=()=>reject(r.error); r.readAsDataURL(blob);
        });
    }
    const EXTENSIONS = Object.freeze([".ppaaaaa"]);
    const FILE_TYPES = Object.freeze([...EXTENSIONS, ".gif", ".webm"]);
    function downloadName(title, extension = EXTENSIONS[0]) {
        assert(FILE_TYPES.includes(extension), "Неподдерживаемое расширение файла");
        return (title.replace(/[\\/:*?"<>|\x00-\x1f]/g,"_").slice(0,100)||"cartoon")+extension;
    }
    function download(blob,title,extension) {
        const name = downloadName(title,extension);
        const url = URL.createObjectURL(blob), a = document.createElement("a");
        a.href=url; a.download=name;
        document.body.appendChild(a); a.click(); a.remove(); setTimeout(()=>URL.revokeObjectURL(url),60000);
    }
    function checkSound(sound) {
        const bad = "Некорректная звуковая дорожка";
        const range = (n, max) => Number.isFinite(n) && n >= 0 && n <= max;
        assert(["loop","music","once"].includes(sound?.mode) &&
            Array.isArray(sound.files) && sound.files.length <= 128 &&
            Array.isArray(sound.clips) && sound.clips.length <= 128, bad);
        let size = 0, duration = 0;
        for (const file of sound.files)
            assert(file instanceof Blob && file.size && (size += file.size) <= 64 * MiB, bad);
        for (const c of sound.clips) {
            assert(c && Number.isInteger(c.file) && range(c.file, sound.files.length-1) &&
                Number.isInteger(c.track) && range(c.track,15) && range(c.at,900) &&
                range(c.start,900) && range(c.length,900) && c.length >= .001 &&
                range(c.volume,2) && range(c.fadeIn,c.length) && range(c.fadeOut,c.length) &&
                c.fadeIn + c.fadeOut <= c.length && typeof c.muted === "boolean" &&
                (duration += c.length) <= 900.00001, bad);
        }
        return sound;
    }

    async function decodeSound(sound, signal) {
        checkSound(sound);
        const decoder = new OfflineAudioContext(2, 1, 44100);
        const buffers = [];
        let seconds = 0;
        for (const file of sound.files) {
            signal?.throwIfAborted();
            const buffer = await decoder.decodeAudioData(await file.arrayBuffer());
            assert(buffer.numberOfChannels <= 2 && (seconds += buffer.duration) <= 900,
                "Допускается до 15 минут моно или стерео");
            buffers.push(buffer);
        }
        signal?.throwIfAborted();
        for (const c of sound.clips)
            assert(c.start + c.length <= buffers[c.file].duration + .001, "Звук короче фрагмента");
        return buffers;
    }

    function mix(sound, buffers, seconds) {
        const end = Math.max(...sound.clips.map(c=>c.at+c.length));
        const duration = seconds === undefined ? end : Math.min(seconds,Math.max(1,end));
        const ctx = new OfflineAudioContext(2, Math.max(1,Math.ceil(Math.min(1800,duration) * 44100)), 44100);
        for (const c of sound.clips) {
            if (c.muted || c.at >= duration) continue;
            const source = ctx.createBufferSource(), gain = ctx.createGain();
            source.buffer = buffers[c.file];
            source.connect(gain).connect(ctx.destination);
            const end = c.at + c.length;
            gain.gain.setValueAtTime(c.fadeIn ? 0 : c.volume,c.at);
            if (c.fadeIn) gain.gain.linearRampToValueAtTime(c.volume,c.at+c.fadeIn);
            gain.gain.setValueAtTime(c.volume,end-c.fadeOut);
            if (c.fadeOut) gain.gain.linearRampToValueAtTime(0,end);
            source.start(c.at,c.start,c.length);
        }
        return ctx.startRendering();
    }

    class SoundPlayer {
        offset = 0;
        volume = 1;
        prepare(sound, buffers, seconds) {
            this.pause();
            this.offset = 0;
            this.mode = sound?.mode;
            this.seconds = seconds;
            this.buffer = sound?.clips.length ? mix(sound,buffers,sound.mode === "music" ? undefined : seconds) : null;
            this.buffer?.catch(() => {});
        }
        async play(position, destination, sample = false) {
            this.pause();
            if (!this.buffer) return;
            const token = this.token;
            const ctx = this.ctx ??= new AudioContext();
            const ready = ctx.resume();
            const buffer = await this.buffer;
            await ready;
            if (token !== this.token) return;
            const src = this.src = ctx.createBufferSource();
            src.buffer = buffer;
            src.loop = !sample && (this.mode==="music" ||
                (this.mode==="loop" && Math.abs(buffer.duration-this.seconds)<.0001));
            this.gain = ctx.createGain();
            this.gain.gain.value = this.volume;
            src.connect(this.gain).connect(destination ?? ctx.destination);
            const start = this.mode === "music" && !sample ? this.offset : position;
            this.origin = ctx.currentTime - start;
            if (!src.loop && start>=buffer.duration) {
                this.src=null;
                src.disconnect();
                return;
            }
            src.start(0,start % buffer.duration);
            if (sample) src.stop(ctx.currentTime + .12);
        }
        pause() {
            this.token = {};
            if (!this.src) return;
            if (this.mode === "music") this.offset = this.ctx.currentTime - this.origin;
            this.src.stop();
            this.src.disconnect();
            this.src = null;
        }
        sync(position) {
            if (this.mode!=="loop" || !this.buffer) return;
            if (position===0 || (this.src && Math.abs(this.ctx.currentTime-this.origin-position)>.12))
                this.play(position).catch(()=>this.pause());
        }
        setVolume(value) {
            this.volume = value;
            if (this.gain) this.gain.gain.value = value;
        }
        close() {
            this.pause();
            this.ctx?.close();
            this.ctx = null;
        }
    }

    const api = Object.freeze({isBackground,blends,validateLayers,decodeLossless,checkSound,decodeSound,mix,SoundPlayer,FORMAT_VERSION,LIMITS,checkCompatibility,validateMetadata,validateFrame,importFile,exportFile,exportGif,fromDataURL,toDataURL,EXTENSIONS,FILE_TYPES,downloadName,download});
    root.PpaaaaaFormat = api;
    if (typeof module !== "undefined") module.exports = api;
})(globalThis);
