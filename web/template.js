/* Static trusted markup only. Resolve CSS against this script, including file://. */
const PanetixTemplate = (() => {
    const base = document.currentScript.src;
    const template = document.createElement("template");
    template.innerHTML = `
<section class="panetix-player" data-bs-theme="dark">
    <h1 class="h3">Panetix <small class="text-muted" id="px-version"></small></h1>
    <div id="file-picker">
        <label for="panetix-file" class="form-label">Открыть мульт</label>
        <input id="panetix-file" class="form-control mb-3" type="file">
    </div>
    <p id="panetix-status" role="status">Выберите файл. Он не отправляется в интернет.</p>
    <div class="card shadow mb-3">
        <div class="panetix-stage">
            <img id="frame-display" alt="Кадр" class="card-img-top" hidden>
            <span class="panetix-wheel" role="status" aria-label="Загрузка" hidden></span>
        </div>
        <div class="card-footer" id="controls">
            <div class="d-flex align-items-center gap-2 mb-2">
                <label for="frame-slider">Кадр</label><input type="range" id="frame-slider" class="form-range" min="0" max="0" value="0" disabled>
                <span id="frame-counter">0 / 0</span>
            </div>
            <button type="button" id="play-pause-btn" class="btn btn-primary" disabled>▶️ Воспроизвести</button>
        </div>
    </div>
    <h2 class="h4" id="panetix-title"></h2>
    <p id="panetix-description"></p>
    <div class="d-flex align-items-center gap-2 flex-wrap">
        <slot name="actions"></slot>
        <slot name="statistics"></slot>
    </div>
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
