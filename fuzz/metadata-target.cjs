"use strict";
// Jazzer.js target: metadata.json without the ZIP around it. Reaching this
// validator through importFile is hard for a byte-level mutator, because the
// metadata is usually deflated; this target keeps its coverage honest.
const codec = require("../web/ppaaaaa.js");
const decoder = new TextDecoder("utf-8", {fatal: true});

const EXPECTED = [
    error => /\n\s+at fail \(/.test(error.stack || ""),
    error => error.name === "SyntaxError"
        && /\bat JSON\.parse\b/.test(error.stack || ""),
    error => error.name === "TypeError"
        && /\bat TextDecoder\.decode\b/.test(error.stack || ""),
];

module.exports.fuzz = function (data) {
    try {
        codec.validateMetadata(JSON.parse(decoder.decode(data)));
    } catch (error) {
        if (error == null || !EXPECTED.some(known => known(error))) {
            throw error;
        }
    }
};
