/* Static trusted markup only. Resolve CSS against this script, including file://. */
const PanetixTemplate = (() => {
    const base = document.currentScript.src;
    const template = document.createElement("template");
    template.innerHTML = `
<section class="panetix-player" data-bs-theme="dark">
    <h1 class="h3">Panetix</h1>
    <div id="file-picker">
        <label for="panetix-file" class="form-label">Открыть мульт (.ppaaaaa, .gif или .webm)</label>
        <input id="panetix-file" class="form-control mb-3" type="file">
    </div>
    <div class="card">
        <div class="panetix-stage">
            <img id="frame-display" alt="Кадр" class="card-img-top" hidden>
            <span class="panetix-wheel" role="status" aria-label="Загрузка" hidden></span>
        </div>
        <div class="card-footer" id="controls">
            <button type="button" id="play-pause-btn" disabled><span class="visually-hidden">Воспроизвести</span></button>
            <div class="d-flex align-items-center gap-2">
                <label for="frame-slider">Кадр</label><input type="range" id="frame-slider" class="form-range" min="0" max="0" value="0" disabled>
                <span id="frame-counter">0 / 0</span>
            </div>
            <span id="sound-controls" hidden>
                <button type="button" id="mute" aria-label="Выключить звук" aria-controls="volume-panel">
                    <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor"
                         stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                        <path d="M3 9h4l5-4v14l-5-4H3Z" fill="currentColor"/>
                        <path class="waves" d="M15.5 8.5a5 5 0 0 1 0 7M18 5.5a9 9 0 0 1 0 13"/>
                        <path class="silent" d="m16 10 5 5m0-5-5 5"/>
                    </svg>
                </button>
                <span id="volume-panel" hidden>
                    <input type="range" min="0" max="1" step=".01" value="1" id="volume"
                           aria-label="Громкость" aria-orientation="vertical">
                </span>
            </span>
        </div>
    </div>
    <h2 class="h4" id="panetix-title"></h2>
    <p id="panetix-description"></p>
    <p id="panetix-status" role="status">Выберите файл. Он не отправляется в интернет.</p>
    <div class="px-footer">
        <slot name="actions"></slot>
        <div class="px-meta">
            <small>Panetix <span id="px-version"></span></small>
            <slot name="statistics"></slot>
            <button type="button" id="px-fullscreen" hidden>
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor"
                     stroke-width="2" aria-hidden="true"><path d="M3 9V3h6m6 0h6v6m0 6v6h-6m-6 0H3v-6"/></svg>
            </button>
        </div>
    </div>
    <div id="px-notice" role="status"></div>
</section>`;
    return root => {
        for (const path of ["vendor/bootstrap.min.css", "player.css"]) {
            const link = document.createElement("link");
            link.rel = "stylesheet";
            link.href = new URL(path, base).href;
            root.append(link);
        }
        root.append(template.content.cloneNode(true));
    };
})();
