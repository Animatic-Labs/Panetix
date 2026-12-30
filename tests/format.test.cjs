const test = require("node:test");
const assert = require("node:assert/strict");
const {deflateRawSync} = require("node:zlib");
const f = require("../web/ppaaaaa.js");
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=","base64");
const meta = {format_version:"1.3",editor:{name:"Test editor",version:"1.3.37"},
    title:"Тест",description:"<script>",tags:["кот"],fps:12,width:1,height:1,
    frame_count:2,frame_backgrounds:["#123456","#ffffff"]};
const input = () => [new Blob([png]),new Blob([png])];
const crc = bytes => {
    let c=0xffffffff;
    for (const byte of bytes) {
        c^=byte;
        for(let i=0;i<8;i++) c=(c>>>1)^((c&1)?0xedb88320:0);
    }
    return (c^0xffffffff)>>>0;
};
// Independent fixture builder; supports deliberately malformed entries.
function zip(entries,method=8) {
    const body=[],dir=[];
    let offset=0;
    for(const [name,value] of entries) {
        const n=Buffer.from(name),raw=Buffer.from(value),data=method===8?deflateRawSync(raw):raw;
        const l=Buffer.alloc(30),c=Buffer.alloc(46),checksum=crc(raw);
        l.writeUInt32LE(0x04034b50);l.writeUInt16LE(20,4);l.writeUInt16LE(method,8);
        l.writeUInt32LE(checksum,14);l.writeUInt32LE(data.length,18);l.writeUInt32LE(raw.length,22);l.writeUInt16LE(n.length,26);
        c.writeUInt32LE(0x02014b50);c.writeUInt16LE(20,4);c.writeUInt16LE(20,6);c.writeUInt16LE(method,10);
        c.writeUInt32LE(checksum,16);c.writeUInt32LE(data.length,20);c.writeUInt32LE(raw.length,24);
        c.writeUInt16LE(n.length,28);c.writeUInt32LE(offset,42);
        body.push(l,n,data);dir.push(c,n);offset+=l.length+n.length+data.length;
    }
    const central=Buffer.concat(dir),end=Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50);end.writeUInt16LE(entries.length,8);end.writeUInt16LE(entries.length,10);
    end.writeUInt32LE(central.length,12);end.writeUInt32LE(offset,16);
    return Buffer.concat([...body,central,end]);
}
const files = (m=meta) => [["metadata.json",JSON.stringify(m)],["frames/000001.png",png],["frames/000002.png",png]];
test("round trip preserves frames and metadata",async()=>{
    const result=await f.importFile(await f.exportFile(meta,input(),meta.editor));
    assert.deepEqual(result.metadata,meta);
    assert.deepEqual(Buffer.from(await result.frames[0].arrayBuffer()),png);
});
test("only .ppaaaaa archives, .gif and .webm animations are accepted",async()=>{
    const archive=await f.exportFile(meta,input(),meta.editor);
    assert.equal(f.downloadName("Мульт"),"Мульт.ppaaaaa");
    assert.deepEqual(f.FILE_TYPES,[".ppaaaaa",".gif",".webm"]);
    assert.equal(f.downloadName("Мульт",".gif"),"Мульт.gif");
    assert.equal(f.downloadName("Мульт",".webm"),"Мульт.webm");
    for (const ext of [".2p5a",".tpfa",".pp5a",".ppfa",".zip",".gif",".webm"]) {
        if (![".gif",".webm"].includes(ext)) assert.throws(()=>f.downloadName("Мульт",ext));
        await assert.rejects(f.importFile(new File([archive],"old"+ext)));
    }
    assert.throws(()=>f.downloadName("Мульт",".zip"));
    for (const extension of f.EXTENSIONS) {
        const file=new File([archive],f.downloadName("Мульт",extension));
        const result=await f.importFile(file);
        assert.deepEqual(result.metadata,meta);
        assert.deepEqual(Buffer.from(await result.frames[0].arrayBuffer()),png);
        await assert.rejects(f.importFile(new File(["broken"],file.name)));
    }
});
test("deflate ZIP, order comes from names",async()=>{
    const result=await f.importFile(new Blob([zip(files().reverse())]));
    assert.equal(result.frames.length,2);
    assert.deepEqual(result.metadata.frame_backgrounds,meta.frame_backgrounds);
});
test("version matrix",()=>{
    for(const p of ["1.0.0","1.0.99","1.1.0","1.5.3"]) f.checkCompatibility("1.0",p);
    f.checkCompatibility("1.1","1.1.9");
    for(const [m,p] of [["1.1","1.0.9"],["2.0","1.9.0"],["1.9","2.0.0"]])
        assert.throws(()=>f.checkCompatibility(m,p),new RegExp(m.replace(".","\\.")+".*"+p.replaceAll(".","\\.")));
    for(const m of ["1","1.0.0","01.0","1.-1",null]) assert.throws(()=>f.checkCompatibility(m));
});
test("version mismatch rejected before decoding", async()=>{
    const newer=new Blob([zip(files({...meta,format_version:"1.4",editor:{name:"Test",version:"1.4.0"}}))]);
    await assert.rejects(f.importFile(newer,"1.3.81"),/1\.4.*1\.3\.81/);
    await assert.rejects(f.importFile(newer),/1\.4.*1\.3/);
    await assert.rejects(f.importFile(newer,"1.4.0"),/кодеку/);
});
test("the codec owns only the format and the caller supplies the writer", async()=>{
    assert.equal(f.FORMAT_VERSION,"1.3");
    assert.equal("VERSION" in f,false);
    await assert.rejects(f.exportFile(meta,input()));
    for (const version of ["1.0","1.0.01","1.0.0","2.0.0",null,undefined]) {
        const editor={name:"Test",version};
        await assert.rejects(f.exportFile(meta,input(),editor));
        await assert.rejects(f.importFile(new Blob([zip(files({...meta,editor}))])));
    }
    for (const version of ["1.3.0","1.3.99"]) {
        const editor={name:"Other writer",version};
        const archive=await f.exportFile(meta,input(),editor);
        const result=await f.importFile(archive,"1.3.5");
        assert.deepEqual(result.metadata.editor,editor);
        assert.equal(result.metadata.format_version,"1.3");
    }
});
test("metadata bounds",()=>{
    for(const bad of [{fps:0},{fps:31},{fps:1.5},{width:3001},{height:2001},{frame_count:5001},
        {frame_count:0},{frame_backgrounds:["red","#ffffff"]},{frame_backgrounds:[]},
        {tags:"tag"},{title:""},{editor:{name:"Animate FX",version:"1.0.0"}}])
        assert.throws(()=>f.validateMetadata({...meta,...bad}));
});
test("RGB backgrounds are valid only in format 1.3", async()=>{
    for (const invalid of ["red","#fff","#12345678","#AABBCC",null,42])
        assert.throws(()=>f.validateMetadata({...meta,frame_backgrounds:[invalid,"#ffffff"]}));
    const old = {...meta,format_version:"1.2",editor:{name:"Test",version:"1.2.0"}};
    await assert.rejects(f.importFile(new Blob([zip(files(old))])));
    old.frame_backgrounds = ["#000000","#ffffff"];
    assert.deepEqual((await f.importFile(new Blob([zip(files(old))]))).metadata,old);
});
test("traversal, duplicate, extra, missing frame",async()=>{
    for(const entries of [
        [...files(),["../escape.png",png]],
        [...files(),["frames/000001.png",png]],
        [...files(),["extra.txt","x"]],
        files().slice(0,2),
        [files()[0],files()[1],["frames/000003.png",png]]
    ]) await assert.rejects(f.importFile(new Blob([zip(entries)])));
});
test("truncated archive and trailing garbage",async()=>{
    const data=zip(files());
    for(const b of [data.subarray(0,data.length-2),Buffer.concat([data,Buffer.from("x")])])
        await assert.rejects(f.importFile(new Blob([b])));
});
test("CRC corruption in stored ZIP",async()=>{
    const data=zip(files(),0);data[45]^=1;
    await assert.rejects(f.importFile(new Blob([data])));
});
test("archive bomb size and inconsistent header",async()=>{
    const data=zip(files());
    const start=data.readUInt32LE(data.length-6);
    data.writeUInt32LE(0x7fffffff,start+24);
    await assert.rejects(f.importFile(new Blob([data])),/лимит/);
    const mismatch=zip(files());mismatch.writeUInt32LE(1,22);
    await assert.rejects(f.importFile(new Blob([mismatch])),/ZIP/);
});
test("reject non-PNG, bad PNG CRC, mismatched dimensions",async()=>{
    const bad=Buffer.from(png);bad[30]^=1;
    for(const b of [Buffer.from("<svg/>"),bad,png.subarray(0,30)]) {
        const entries=files();entries[1][1]=b;
        await assert.rejects(f.importFile(new Blob([zip(entries)])));
    }
    await assert.rejects(f.exportFile({...meta,width:2},input(),meta.editor),/Размер PNG/);
});
test("optional preview validated but not decoded",async()=>{
    const gif=Buffer.from("R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7","base64");
    await f.importFile(new Blob([zip([...files(),["preview.gif",gif]])]));
    await assert.rejects(f.importFile(new Blob([zip([...files(),["preview.gif","wrong"]])])),/GIF/);
});

test("checked PNG stays owned by the codec unless explicitly taken", async t => {
    const closed = [];
    const previous = globalThis.createImageBitmap;
    t.after(() => {
        if (previous) globalThis.createImageBitmap = previous;
        else delete globalThis.createImageBitmap;
    });
    globalThis.createImageBitmap = async () => ({
        width:1, height:1, close() { closed.push(this); }
    });
    let first;
    const archive = await f.importFile(new Blob([zip(files())]), undefined, (bitmap, blob, i) => {
        if (i === 0) first = {bitmap,blob};
        return i === 0;
    });
    assert.equal(first.blob, archive.frames[0]);
    assert.equal(closed.length, 1);
    first.bitmap.close();
    await assert.rejects(f.validateFrame(first.blob,1,1,() => { throw Error("cancel"); }));
    assert.equal(closed.length, 3);
});

test("1.3 keeps layer pixels, validates rows and reads flattened 1.1", async()=>{
    const old = {...meta,format_version:"1.1",editor:{name:"Test",version:"1.1.0"},frame_backgrounds:["#000000","#ffffff"]};
    assert.equal((await f.importFile(new Blob([zip(files(old))]))).frames.length,2);
    const layer = {name:"Ink",visible:true,locked:false,opacity:70,blend:"multiply"};
    const url = "data:image/png;base64,"+png.toString("base64");
    const layers = {stack:[layer],rows:[[url],[null]]};
    const archive = await f.exportFile({...meta,layers},input(),meta.editor);
    assert.deepEqual((await f.importFile(archive)).metadata.layers,layers);
    for (const bad of [{rows:[[url]]},{rows:[[null],[null,null]]},{stack:Array(17).fill(layer)},
        {stack:[{...layer,blend:"copy"}]},{rows:[["https://example.invalid"],[null]]}]) {
        await assert.rejects(f.validateLayers({...layers,...bad},meta));
    }
});
test("1.0 remains readable and 1.3 sound round trips", async()=>{
    const old={...meta,format_version:"1.0",editor:{name:"Test",version:"1.0.4"},frame_backgrounds:["#000000","#ffffff"]};
    const legacy=await f.importFile(new Blob([zip(files(old))]),"1.3.0");
    assert.equal(legacy.frames.length,2);
    const clip={track:0,file:0,volume:1,muted:false,at:0,start:0,length:1,fadeIn:0,fadeOut:0};
    const sound={mode:"music",files:[new Blob(["test"])],clips:[clip]};
    const archive=await f.exportFile({...meta,sound},input(),meta.editor);
    const result=await f.importFile(archive,"1.3.0");
    assert.deepEqual(result.metadata.sound.clips,[clip]);
    assert.equal(await result.metadata.sound.files[0].text(),"test");
    for (const change of [{file:1},{at:-1},{volume:Infinity},{length:901},{track:16},{fadeOut:2}])
        assert.throws(()=>f.checkSound({...sound,clips:[{...clip,...change}]}));
    assert.throws(()=>f.checkSound({...sound,clips:Array(129).fill(clip)}));
    await assert.rejects(f.decodeLossless(new Uint8Array(30),2,2));
    await assert.rejects(f.decodeLossless(new Uint8Array(1),1,1));
});
