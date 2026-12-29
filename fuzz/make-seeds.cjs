"use strict";
// Builds the starting corpus for the Jazzer.js targets. Everything here is
// generated from the codec itself, so seeds follow the current format.
const fs = require("node:fs");
const path = require("node:path");
const codec = require("../web/ppaaaaa.js");

const PNG = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
    "base64");
const PNG_URL = "data:image/png;base64," + PNG.toString("base64");
const META = {
    format_version: "1.3",
    editor: {name: "Fuzz editor", version: "1.3.0"},
    title: "Seed", description: "", tags: [], fps: 12,
    width: 1, height: 1, frame_count: 1, frame_backgrounds: ["#ffffff"],
};
const LAYER = {name: "Ink", visible: true, locked: false,
    opacity: 100, blend: "source-over"};

function crc32(bytes) {
    let c = 0xffffffff;
    for (const byte of bytes) {
        c ^= byte;
        for (let i = 0; i < 8; i++) {
            c = (c >>> 1) ^ ((c & 1) ? 0xedb88320 : 0);
        }
    }
    return (c ^ 0xffffffff) >>> 0;
}

// Stored ZIP32 for the legacy formats, which exportFile cannot write.
function storedZip(entries) {
    const body = [], directory = [];
    let offset = 0;
    for (const [name, value] of entries) {
        const n = Buffer.from(name), raw = Buffer.from(value);
        const local = Buffer.alloc(30), central = Buffer.alloc(46);
        const checksum = crc32(raw);
        local.writeUInt32LE(0x04034b50); local.writeUInt16LE(20, 4);
        local.writeUInt16LE(0, 8); local.writeUInt32LE(checksum, 14);
        local.writeUInt32LE(raw.length, 18); local.writeUInt32LE(raw.length, 22);
        local.writeUInt16LE(n.length, 26);
        central.writeUInt32LE(0x02014b50); central.writeUInt16LE(20, 4);
        central.writeUInt16LE(20, 6); central.writeUInt16LE(0, 10);
        central.writeUInt32LE(checksum, 16); central.writeUInt32LE(raw.length, 20);
        central.writeUInt32LE(raw.length, 24);
        central.writeUInt16LE(n.length, 28); central.writeUInt32LE(offset, 42);
        body.push(local, n, raw); directory.push(central, n);
        offset += local.length + n.length + raw.length;
    }
    const central = Buffer.concat(directory), end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50); end.writeUInt16LE(entries.length, 8);
    end.writeUInt16LE(entries.length, 10);
    end.writeUInt32LE(central.length, 12); end.writeUInt32LE(offset, 16);
    return Buffer.concat([...body, central, end]);
}

function write(directory, name, data) {
    fs.mkdirSync(directory, {recursive: true});
    fs.writeFileSync(path.join(directory, name), data);
}

async function bytesOf(blob) {
    return Buffer.from(await blob.arrayBuffer());
}

// A seed that the codec cannot import teaches the fuzzer nothing.
async function seed(name, bytes) {
    write("format-seeds", name, bytes);
    await codec.importFile(new Blob([bytes]));
}

async function main() {
    const frames = [new Blob([PNG], {type: "image/png"})];
    await seed("archive-1.3-basic", await bytesOf(
        await codec.exportFile(META, frames, META.editor)));
    await seed("archive-1.3-layers", await bytesOf(
        await codec.exportFile({
            ...META, frame_count: 2,
            frame_backgrounds: ["#ffffff", "#123456"],
            layers: {
                stack: [LAYER],
                rows: [[PNG_URL], [null]],
            },
        }, [new Blob([PNG]), new Blob([PNG])], META.editor)));
    await seed("archive-1.3-sound", await bytesOf(
        await codec.exportFile({
            ...META,
            sound: {
                mode: "music", files: [new Blob([Buffer.from("seed")])],
                clips: [{track: 0, file: 0, volume: 1, muted: false, at: 0,
                    start: 0, length: 1, fadeIn: 0, fadeOut: 0}],
            },
        }, frames, META.editor)));

    const legacy = {...META, format_version: "1.0",
        editor: {name: "Fuzz editor", version: "1.0.4"}};
    await seed("archive-1.0", storedZip([
        ["metadata.json", JSON.stringify(legacy)],
        ["frames/000001.png", PNG],
    ]));
    const layered = {...META, format_version: "1.2",
        editor: {name: "Fuzz editor", version: "1.2.0"}};
    await seed("archive-1.2-layers", storedZip([
        ["metadata.json", JSON.stringify(layered)],
        ["layers.json", JSON.stringify({stack: [LAYER], rows: [[PNG_URL]]})],
        ["frames/000001.png", PNG],
    ]));

    write("metadata-seeds", "metadata-1.3", JSON.stringify(META));
    write("metadata-seeds", "metadata-1.0", JSON.stringify(legacy));
    fs.mkdirSync("format-corpus", {recursive: true});
    fs.mkdirSync("metadata-corpus", {recursive: true});
    console.log("seeds written: format-seeds, metadata-seeds");
}

main().catch(error => { console.error(error); process.exit(1); });
