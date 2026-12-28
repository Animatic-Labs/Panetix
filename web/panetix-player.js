(() => {
    "use strict";
    const {VERSION, check, fromFile, stream, failure, abort} = PanetixEngine;
    const messages = {
        INVALID_FILE:"Не удалось открыть файл.",
        INVALID_SOURCE:"Неверные данные мульта.",
        UNSUPPORTED_FORMAT:"Версия формата файла не поддерживается.",
        LIMIT_EXCEEDED:"Превышен допустимый размер или лимит мульта.",
        SOURCE_CHANGED:"Мульт изменился. Откройте его заново.",
        FRAME_LOAD_FAILED:"Ошибка загрузки кадра.",
        NO_SOURCE:"Откройте мульт.",
        INVALID_INDEX:"Такого кадра нет.",
        NOT_READY:"Проигрыватель ещё не подключён."
    };
    const flag = value => {
        if (typeof value !== "boolean") throw new TypeError("Ожидается boolean");
        return value;
    };

    class PanetixPlayer extends HTMLElement {
        #listeners;
        #source = null;
        #stream;
        #controls = true;
        #autoplay = false;
        #sound = new PpaaaaaFormat.SoundPlayer();
        #warm = new Map();
        #warming;
        #loop = false;
        #playing = false;
        #loading = false;
        #buffering = false;
        #current = -1;
        #epoch = 0;
        #clock = PanetixEngine.playback(this, index => {
            if (!this.loading && !this.buffering && !this.#decoding)
                this.#show(index, "play").catch(() => {});
        }, () => {
            this.#ended = true;
            this.#halt();
            this.#emit("ended", {index:this.#current});
        });
        #visible;
        #decoding;
        #ended = false;
        #retry = null;
        #info = "";
        #import;
        #ui;

        constructor() {
            super();
            const root = this.attachShadow({mode:"open"});
            PanetixTemplate(root);
            const el = id => root.getElementById(id);
            this.#ui = {
                image:el("frame-display"), slider:el("frame-slider"), button:el("play-pause-btn"),
                counter:el("frame-counter"), file:el("panetix-file"), status:el("panetix-status"),
                title:el("panetix-title"), description:el("panetix-description"),
                controls:el("controls"), picker:el("file-picker"), wheel:root.querySelector(".panetix-wheel")
            };
            this.#ui.file.accept = PpaaaaaFormat.FILE_TYPES.join(",");
            el("px-version").textContent = VERSION;
            const stats = root.querySelector('slot[name="statistics"]');
            const layout = () => root.querySelector(".panetix-player")
                .classList.toggle("embedded", stats.assignedElements().length > 0);
            stats.addEventListener("slotchange", layout);
            layout();
            // Upgrade values assigned before customElements.define.
            for (const key of ["controls","autoplay","loop","source"]) {
                if (!Object.hasOwn(this, key)) continue;
                const value = this[key];
                delete this[key];
                this[key] = value;
            }
        }

        get version() { return VERSION; }
        get apiVersion() { return "1.3"; }
        get formatVersion() { return PpaaaaaFormat.FORMAT_VERSION; }
        get ready() { return !!this.#listeners; }
        get fps() { return this.#source?.fps ?? 0; }
        get frameCount() { return this.#source?.frameCount ?? 0; }
        get currentFrame() { return this.#current; }
        get playing() { return this.#playing; }
        get loading() { return this.#loading; }
        get buffering() { return this.#buffering; }
        get controls() { return this.#controls; }
        set controls(value) {
            this.#controls = flag(value);
            this.#ui.controls.hidden = !value;
        }
        get autoplay() { return this.#autoplay; }
        set autoplay(value) { this.#autoplay = flag(value); }
        get loop() { return this.#source?.sound?.clips.length ? this.#source.sound.mode !== "once" : this.#loop; }
        set loop(value) { this.#loop = flag(value); }
        get source() { return this.#source; }
        set source(value) {
            if (value !== null) {
                try { check(value); }
                catch { throw new TypeError("Ожидается AnimationSource"); }
            }
            if (!this.ready) this.#source = value;
            else if (value === null) this.unload();
            else this.loadSource(value).catch(() => {});
        }

        #restoreVolume = () => {};
        #refreshVolume = () => {};

        #startSound() {
            const playback = this.#sound.play(this.#current/this.fps);
            this.#refreshVolume();
            playback.then(this.#refreshVolume, () => {
                if (this.playing) this.#report("INVALID_FILE","play");
            });
        }

        #setupVolume(options) {
            const group = this.shadowRoot.getElementById("sound-controls");
            const mute = group.querySelector("button");
            const range = group.querySelector("input");
            const popup = group.querySelector("#volume-panel");
            const key = "panetix.volume.v1";
            let level = 1, muted = false, touch = false;
            const show = open => {
                popup.hidden = !open;
                mute.setAttribute("aria-expanded",String(open));
            };
            const blocked = () => this.playing && this.#sound.ctx?.state === "suspended";
            const apply = this.#refreshVolume = () => {
                const value = muted ? 0 : level;
                this.#sound.setVolume(value);
                range.value = String(value);
                range.setAttribute("aria-valuetext",Math.round(value*100)+"%");
                const silent = muted || blocked();
                mute.setAttribute("aria-pressed",String(silent));
                mute.setAttribute("aria-label",silent ? "Включить звук" : "Выключить звук");
            };
            this.#restoreVolume = () => {
                show(false);
                try {
                    const state = JSON.parse(localStorage.getItem(key));
                    if (Number.isFinite(state?.level) && state.level>0 && state.level<=1 &&
                        typeof state.muted==="boolean") {
                        level=state.level;
                        muted=state.muted;
                    }
                } catch { /* Storage may be disabled or malformed. */ }
                apply();
            };
            const save = () => {
                apply();
                try { localStorage.setItem(key,JSON.stringify({level,muted})); }
                catch { /* Keep the current setting in this player. */ }
            };
            this.#restoreVolume();
            range.addEventListener("input",()=>{
                muted = range.valueAsNumber===0;
                if (!muted) level=range.valueAsNumber;
                save();
                if (!muted && blocked()) this.#startSound();
            },options);
            mute.addEventListener("pointerdown",e=>{touch=e.pointerType==="touch";},options);
            mute.addEventListener("click",e=>{
                if (touch && e.detail && popup.hidden) show(true);
                else if (blocked() && !muted) this.#startSound();
                else {
                    muted=!muted;
                    save();
                    if (!muted && blocked()) this.#startSound();
                }
                touch=false;
            },options);
            group.addEventListener("pointerenter",e=>{
                if (e.pointerType!=="touch") show(true);
            },options);
            group.addEventListener("pointerleave",e=>{
                if (e.pointerType!=="touch" && !range.matches(":active")) show(false);
            },options);
            mute.addEventListener("focus",()=>{if (mute.matches(":focus-visible") && !touch) show(true);},options);
            group.addEventListener("focusout",e=>{if (!group.contains(e.relatedTarget)) show(false);},options);
            group.addEventListener("keydown",e=>{
                if (e.key==="Escape") {
                    mute.focus();
                    show(false);
                }
                if (e.target===range) e.stopPropagation();
            },options);
            document.addEventListener("pointerdown",e=>{
                if (!e.composedPath().includes(group)) show(false);
            },{...options,capture:true});
            window.addEventListener("storage",e=>{
                if (e.key===key) this.#restoreVolume();
            },options);
        }

        connectedCallback() {
            if (this.ready) return;
            this.#listeners = new AbortController();
            const options = {signal:this.#listeners.signal};
            this.#setupVolume(options);
            const {file, slider, button} = this.#ui;
            const fullscreen = this.shadowRoot.getElementById("px-fullscreen");
            const notice = this.shadowRoot.getElementById("px-notice");
            const panel = this.shadowRoot.querySelector(".panetix-player");
            let timer;
            const hide = () => {
                clearTimeout(timer);
                panel.classList.remove("show-controls");
            };
            const reveal = () => {
                if (document.fullscreenElement !== this) return;
                clearTimeout(timer);
                panel.classList.add("show-controls");
                timer = setTimeout(hide, 2000);
            };
            for (const event of ["pointermove", "pointerdown", "pointerup", "keydown", "focusin"]) {
                this.addEventListener(event, reveal, options);
            }
            options.signal.addEventListener("abort", hide, {once:true});
            const updateFullscreen = () => {
                const active = document.fullscreenElement === this;
                if (active) reveal();
                else hide();
                const group = this.shadowRoot.getElementById("sound-controls");
                const target = panel.querySelector(active ? ".card" : "#controls");
                if (group.parentElement!==target) {
                    target.append(group);
                    this.#restoreVolume();
                }
                fullscreen.title = active ? "Выйти из полноэкранного режима" : "На весь экран";
                fullscreen.setAttribute("aria-label", fullscreen.title);
                fullscreen.setAttribute("aria-pressed", String(active));
                notice.textContent = "";
            };
            fullscreen.hidden = !document.fullscreenEnabled;
            updateFullscreen();
            document.addEventListener("fullscreenchange", updateFullscreen, options);
            fullscreen.addEventListener("click", async () => {
                try {
                    if (document.fullscreenElement === this) await document.exitFullscreen();
                    else await this.requestFullscreen();
                } catch {
                    notice.textContent = "Полноэкранный режим недоступен";
                }
            }, options);
            let pending;
            const cancelTap = () => {
                clearTimeout(pending?.timer);
                pending = null;
            };
            options.signal.addEventListener("abort", cancelTap, {once:true});
            document.addEventListener("fullscreenchange", cancelTap, options);
            this.#ui.image.addEventListener("click", event => {
                if (!this.controls || button.disabled) return;
                const stream = this.#stream;
                const {clientX:x, clientY:y} = event;
                if (pending && pending.stream === stream &&
                    Math.hypot(x - pending.x, y - pending.y) <= 32) {
                    cancelTap();
                    fullscreen.click();
                    return;
                }
                cancelTap();
                if (fullscreen.hidden) return button.click();
                const timer = setTimeout(() => {
                    pending = null;
                    if (this.controls && this.#stream === stream) button.click();
                }, 300);
                pending = {timer, stream, x, y};
            }, options);
            file.addEventListener("change", () => {
                const selected = file.files[0];
                file.value = "";
                if (selected) this.loadFile(selected).catch(() => {});
            }, options);
            slider.addEventListener("input", () => {
                this.pause();
                this.seek(Number(slider.value)).catch(() => {});
            }, options);
            button.addEventListener("click", () => {
                if (this.playing) this.pause();
                else this.play().catch(() => {});
            }, options);
            window.addEventListener("pagehide", event => {
                if (event.persisted) this.pause();
                else this.unload();
            }, options);
            if (this.#source) this.loadSource(this.#source).catch(() => {});
            this.#emit("ready");
        }

        disconnectedCallback() {
            this.#listeners?.abort();
            this.#listeners = null;
            this.#reset();
        }

        #emit(name, detail = {}) {
            this.dispatchEvent(new CustomEvent("px-" + name, {detail, bubbles:true, composed:true}));
        }

        #report(code, operation) {
            this.#ui.status.classList.add("px-error");
            this.#ui.status.textContent = messages[code];
            this.#emit("error", {code, operation});
            return failure(code);
        }

        #require(operation, needsSource = false) {
            if (!this.ready) throw this.#report("NOT_READY", operation);
            if (needsSource && !this.#stream) throw this.#report("NO_SOURCE", operation);
        }

        #wait(loading, buffering) {
            this.#loading = loading;
            this.#ui.wheel.hidden = !(loading || buffering);
            if (this.#buffering !== buffering) {
                this.#buffering = buffering;
                this.#emit("buffering", {buffering});
            }
        }

        #invalidate() {
            ++this.#epoch;
            for (const {url} of this.#warm.values()) URL.revokeObjectURL(url);
            this.#warm.clear();
            this.#warming = null;
            this.#clock.stop();
            if (this.#decoding) URL.revokeObjectURL(this.#decoding);
            this.#decoding = null;
            this.#stream?.cancelExcept();
        }

        #reset() {
            this.#sound.close();
            this.#sound.prepare(null);
            this.shadowRoot.getElementById("sound-controls").hidden=true;
            this.#import?.abort();
            this.#import = null;
            this.#invalidate();
            this.#source = this.#stream = this.#retry = null;
            this.#current = -1;
            this.#info = "";
            this.#playing = this.#ended = false;
            const ui = this.#ui;
            ui.image.hidden = true;
            this.shadowRoot.querySelector(".panetix-player").style.removeProperty("--ratio");
            ui.picker.hidden = false;
            ui.image.removeAttribute("src");
            if (this.#visible) URL.revokeObjectURL(this.#visible);
            this.#visible = null;
            ui.slider.max = ui.slider.value = "0";
            ui.slider.disabled = ui.button.disabled = true;
            delete ui.button.dataset.state;
            ui.button.firstElementChild.textContent = "Воспроизвести";
            ui.counter.textContent = "0 / 0";
            ui.title.textContent = ui.description.textContent = "";
            ui.status.textContent = "Выберите файл. Он не отправляется в интернет.";
            this.#wait(false, false);
        }

        unload() {
            this.#require("unload");
            this.#reset();
        }

        loadSource(source) { return this.#open(source, false); }
        loadFile(file) { return this.#open(file, true); }

        async #open(input, local) {
            const operation = local ? "loadFile" : "loadSource";
            this.#require(operation);
            this.#reset();
            const epoch = this.#epoch;
            const ui = this.#ui;
            this.#wait(true, false);
            ui.picker.hidden = !local;
            ui.status.classList.remove("px-error");
            ui.status.textContent = local ? "Проверка файла…" : "Загрузка…";
            try {
                this.#import = new AbortController();
                const source = local ? await fromFile(input, this.#import.signal) : input;
                if (epoch !== this.#epoch) throw abort();
                check(source);
                const sound = source.sound ?? (source.getSound ? await source.getSound(this.#import.signal) : null);
                if (epoch !== this.#epoch) throw abort();
                this.#source = sound ? {...source,sound} : source;
                if (sound) {
                    const buffers = await PpaaaaaFormat.decodeSound(sound);
                    if (epoch !== this.#epoch) throw abort();
                    this.#sound.prepare(sound,buffers,source.frameCount/source.fps);
                }
                const controls = this.shadowRoot.getElementById("sound-controls");
                controls.hidden = !sound?.clips.length;
                this.#restoreVolume();
                const frames = stream(source, local, () => {
                    if (frames === this.#stream) {
                        this.#reset();
                        this.#report("SOURCE_CHANGED", "play");
                    }
                });
                this.#stream = frames;
                ui.slider.max = String(this.frameCount - 1);
                this.shadowRoot.querySelector(".panetix-player").style.setProperty(
                    "--ratio", String(source.width / source.height)
                );
                ui.title.textContent = source.metadata?.title ?? "";
                ui.description.textContent = source.metadata?.description ?? "";
                this.#info = this.frameCount + " кадров · " + this.fps + " FPS · " +
                    source.width + " × " + source.height + (local ? " · Формат " + this.formatVersion : "");
                ui.status.textContent = this.#info;
            } catch (error) {
                if (epoch !== this.#epoch) throw abort();
                this.#reset();
                throw this.#report(Object.hasOwn(messages, error?.code) ? error.code : "INVALID_SOURCE", operation);
            }
            await this.#show(0, operation);
            if (epoch !== this.#epoch) return;
            if (this.playing) this.#startClock();
            else if (this.autoplay) await this.play();
        }

        async #warmStart(epoch) {
            // Keep the stream's three-request limit and cap decoded images at 64 MiB.
            const count = Math.min(10,this.frameCount);
            const retain = Math.max(1,
                Math.floor(64 * 1024 * 1024 / (4*this.#source.width*this.#source.height)));
            let next = 1;
            const worker = async () => {
                while (next < count && epoch === this.#epoch) {
                    const i = next++;
                    let url;
                    try {
                        const {image,background} = await this.#stream.read(i);
                        if (epoch !== this.#epoch) return;
                        const frame = new Image();
                        frame.src = url = URL.createObjectURL(image);
                        await frame.decode();
                        if (epoch !== this.#epoch) return;
                        if (i>=retain) continue;
                        this.#warm.set(i,{url,frame,image,background});
                        url = null;
                    } catch (error) {
                        if (error?.code === "SOURCE_CHANGED" && epoch === this.#epoch) {
                            this.#reset();
                            this.#report("SOURCE_CHANGED","play");
                        }
                        // A failed speculative read is retried when displayed.
                    } finally {
                        if (url) URL.revokeObjectURL(url);
                    }
                }
            };
            await Promise.all([worker(),worker(),worker()]);
        }

        async #show(index, operation) {
            const epoch = this.#epoch;
            const ui = this.#ui;
            const tick = operation === "play";
            try {
                this.#wait(!tick, tick && !this.#stream.cached(index));
                if (epoch !== this.#epoch) throw abort();
                const ready = this.#warm.get(index);
                this.#warm.delete(index);
                const {image, background} = ready ?? await this.#stream.read(index);
                if (epoch !== this.#epoch) throw abort();
                this.#decoding = ready?.url ?? URL.createObjectURL(image);
                if (!ready) {
                    const frame = new Image();
                    frame.src = this.#decoding;
                    await frame.decode();
                }
                if (epoch !== this.#epoch) throw abort();
                ui.image.style.backgroundColor = background;
                ui.image.src = this.#decoding;
                ui.image.hidden = false;
                if (this.#visible) URL.revokeObjectURL(this.#visible);
                this.#visible = this.#decoding;
                this.#decoding = null;
                if (tick && this.#sound.ctx?.state==="running") this.#sound.sync(index/this.fps);
                this.#current = index;
                if (ui.status.textContent !== this.#info) {
                    ui.status.classList.remove("px-error");
                    ui.status.textContent = this.#info;
                }
                if (this.#retry !== null) {
                    delete ui.button.dataset.state;
                    ui.button.firstElementChild.textContent = "Воспроизвести";
                }
                this.#retry = null;
                this.#ended = false;
                ui.slider.disabled = ui.button.disabled = false;
                ui.slider.value = String(index);
                ui.counter.textContent = (index + 1) + " / " + this.frameCount;
                if (operation === "loadSource" || operation === "loadFile")
                    this.#warming = this.#warmStart(epoch);
                if (this.playing && !this.#warming) this.#stream.prefetch(index, this.loop);
                this.#wait(false, false);
                if (epoch === this.#epoch) this.#emit("frame", {index});
            } catch (error) {
                if (epoch !== this.#epoch) throw abort();
                const code = ["LIMIT_EXCEEDED","SOURCE_CHANGED"].includes(error?.code)
                    ? error.code : "FRAME_LOAD_FAILED";
                if (code === "SOURCE_CHANGED" || this.#current < 0) this.#reset();
                else {
                    this.#invalidate();
                    this.#wait(false, false);
                    this.pause();
                    this.#retry = index;
                    ui.button.dataset.state = "retry";
                    ui.button.firstElementChild.textContent = "Повторить";
                }
                throw this.#report(code, operation);
            }
        }

        async #startClock() {
            const epoch = this.#epoch;
            if (this.#warming || this.#sound.buffer) this.#wait(false,true);
            if (this.#warming) await this.#warming;
            if (epoch !== this.#epoch || !this.playing) return;
            this.#warming = null;
            if (this.#sound.buffer) {
                await this.#sound.buffer.catch(()=>{});
                if (epoch!==this.#epoch || !this.playing) return;
                this.#startSound();
            }
            this.#wait(false,false);
            if (epoch!==this.#epoch || !this.playing) return;
            this.#clock.stop();
            this.#stream.prefetch(this.#current, this.loop);
            this.#clock.start();
        }

        async play() {
            this.#require("play", true);
            if (this.playing) return;
            if (this.#retry !== null || this.#ended) {
                const frames = this.#stream;
                await this.seek(this.#retry ?? 0);
                if (frames !== this.#stream) throw abort();
            }
            this.#playing = true;
            this.#ui.button.dataset.state = "playing";
            this.#ui.button.firstElementChild.textContent = "Пауза";
            if (!this.loading) this.#startClock();
            this.#emit("play", {index:this.#current});
        }

        #halt() {
            this.#sound.pause();
            this.#clock.stop();
            this.#playing = false;
            this.#refreshVolume();
            delete this.#ui.button.dataset.state;
            this.#ui.button.firstElementChild.textContent = "Воспроизвести";
        }

        pause() {
            this.#require("pause");
            if (!this.playing) return;
            this.#halt();
            if (!this.loading) {
                this.#invalidate();
                this.#wait(false, false);
            }
            this.#emit("pause", {index:this.#current});
        }

        async seek(index) {
            this.#require("seek", true);
            if (!Number.isInteger(index) || index < 0 || index >= this.frameCount)
                throw this.#report("INVALID_INDEX", "seek");
            this.#invalidate();
            const epoch = this.#epoch;
            if (this.#source.sound?.mode !== "music") this.#sound.pause();
            await this.#show(index, "seek");
            if (epoch === this.#epoch) this.#startClock();
        }

        async stop() {
            this.#require("stop", true);
            this.pause();
            this.#sound.offset=0;
            await this.seek(0);
        }
    }

    customElements.define("panetix-player", PanetixPlayer);
})();
