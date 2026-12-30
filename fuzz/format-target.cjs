"use strict";
// Jazzer.js target: an arbitrary .ppaaaaa archive through the shared codec.
// The codec rejects bad input by throwing; that contract is not a finding.
// Anything else (TypeError from an unguarded read, a hang, a native crash)
// must escape to the fuzzer.
const codec = require("../web/ppaaaaa.js");

const EXPECTED = [
    // new Error(...) thrown by the codec's own fail()
    error => /\n\s+at fail \(/.test(error.stack || ""),
    // JSON.parse of metadata.json or layers.json
    error => error.name === "SyntaxError"
        && /\bat JSON\.parse\b/.test(error.stack || ""),
    // fatal UTF-8 decode of archive entry names, metadata or layers
    error => error.name === "TypeError"
        && /\bat TextDecoder\.decode\b/.test(error.stack || ""),
    // DecompressionStream rejects broken deflate with an empty TypeError
    error => error.name === "TypeError" && error.message === ""
        && /webstreams/.test(error.stack || ""),
    // atob() on a layer cell with a valid prefix and broken base64
    error => error.name === "InvalidCharacterError",
    // decodeLossless() needs the browser; Node has no createImageBitmap
    error => error.name === "ReferenceError"
        && /createImageBitmap is not defined/.test(error.message),
];

module.exports.fuzz = async function (data) {
    try {
        await codec.importFile(new Blob([data]));
    } catch (error) {
        if (error == null || !EXPECTED.some(known => known(error))) {
            throw error;
        }
    }
};
