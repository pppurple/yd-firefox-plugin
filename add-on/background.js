/*
 * Creates a new port connection to the native application.
 * @returns {runtime.Port} New port connection to native app
 */
function createNewPort() {
    return browser.runtime.connectNative("yt_dlp_executor");
}

const SITE_LABELS = {
    tver: "TVer",
    youtube: "YouTube",
    other: "その他",
};

const SITE_COLUMNS = {
    tver: [
        { key: "id", label: "ID" },
        { key: "ext", label: "EXT" },
        { key: "resolution", label: "解像度" },
        { key: "fps", label: "FPS" },
        { key: "tbr", label: "TBR" },
        { key: "size", label: "推定サイズ" },
        { key: "codecs", label: "コーデック" },
        { key: "note", label: "備考", className: "note-cell" },
    ],
    youtube: [
        { key: "id", label: "ID" },
        { key: "ext", label: "EXT" },
        { key: "resolution", label: "解像度" },
        { key: "fps", label: "FPS" },
        { key: "vcodec", label: "映像" },
        { key: "acodec", label: "音声" },
        { key: "size", label: "サイズ" },
        { key: "note", label: "備考", className: "note-cell" },
    ],
    other: [
        { key: "id", label: "ID" },
        { key: "ext", label: "EXT" },
        { key: "resolution", label: "解像度" },
        { key: "fps", label: "FPS" },
        { key: "tbr", label: "TBR" },
        { key: "codecs", label: "コーデック" },
        { key: "size", label: "サイズ" },
        { key: "note", label: "備考", className: "note-cell" },
    ],
};

function classifyFormat(fmt) {
    const vcodec = fmt.vcodec || "";
    const acodec = fmt.acodec || "";
    if (vcodec === "none" && acodec === "none") {
        return "storyboard";
    }
    if (acodec === "none") {
        return "video_only";
    }
    if (vcodec === "none") {
        return "audio_only";
    }
    return "combined";
}

function shortCodec(codec) {
    if (!codec || codec === "none") {
        return "-";
    }
    return codec.split(".")[0];
}

function formatFilesize(fmt) {
    const bytes = fmt.filesize != null ? fmt.filesize : fmt.filesize_approx;
    if (!bytes || bytes <= 0) {
        return "-";
    }
    const prefix = fmt.filesize ? "" : "~";
    const units = ["B", "KiB", "MiB", "GiB"];
    let value = bytes;
    let unitIndex = 0;
    while (value >= 1024 && unitIndex < units.length - 1) {
        value /= 1024;
        unitIndex++;
    }
    return `${prefix}${value.toFixed(unitIndex === 0 ? 0 : 1)} ${units[unitIndex]}`;
}

function formatBitrate(tbr) {
    if (tbr === undefined || tbr === null) {
        return "-";
    }
    return `${Math.round(tbr)}k`;
}

function buildAudioOptions(formats) {
    const options = [
        { value: "auto", label: "自動 (映像と同じ形式を優先)" },
        { value: "ba", label: "ba (最高音質 / 自動)" },
        { value: "wa", label: "wa (最低音質 / 自動)" },
    ];
    formats
        .filter((fmt) => classifyFormat(fmt) === "audio_only")
        .forEach((fmt) => {
            const parts = [fmt.format_id];
            if (fmt.ext) parts.push(fmt.ext);
            const br = fmt.abr != null ? fmt.abr : fmt.tbr;
            if (br) parts.push(`${Math.round(br)}k`);
            if (fmt.acodec && fmt.acodec !== "none") parts.push(shortCodec(fmt.acodec));
            if (fmt.language) parts.push(fmt.language);
            if (fmt.format_note) parts.push(fmt.format_note);
            options.push({
                value: fmt.format_id,
                label: parts.join(" / "),
            });
        });
    return options;
}

function buildNote(fmt, siteType) {
    const parts = [];
    if (fmt.format_note) {
        parts.push(fmt.format_note);
    }
    if (siteType === "youtube" && fmt.dynamic_range && fmt.dynamic_range !== "SDR") {
        parts.push(fmt.dynamic_range);
    }
    if (fmt.language) {
        parts.push(`[${fmt.language}]`);
    }
    if (siteType === "youtube" && fmt.tbr) {
        parts.push(formatBitrate(fmt.tbr));
    }
    if (siteType === "tver" && fmt.protocol) {
        parts.push(fmt.protocol);
    }
    return parts.join(" ") || "-";
}

function resolveAudioSelector(fmt, formats, selectedAudio) {
    if (selectedAudio !== "auto") {
        return selectedAudio;
    }
    const audioFormats = formats.filter((f) => classifyFormat(f) === "audio_only");
    if (fmt.ext === "mp4" && audioFormats.some((f) => f.ext === "m4a")) {
        return "ba[ext=m4a]";
    }
    if (fmt.ext === "webm" && audioFormats.some((f) => f.ext === "webm")) {
        return "ba[ext=webm]";
    }
    return "ba";
}

function getRowValues(fmt, formats, siteType, selectedAudio) {
    const kind = classifyFormat(fmt);
    const isVideoOnly = kind === "video_only";
    const resolvedAudio = isVideoOnly && selectedAudio
        ? resolveAudioSelector(fmt, formats, selectedAudio)
        : "";
    const formatCode = isVideoOnly && resolvedAudio
        ? `${fmt.format_id}+${resolvedAudio}`
        : fmt.format_id;

    const vcodecText = shortCodec(fmt.vcodec);
    const acodecText = isVideoOnly && resolvedAudio
        ? `+${resolvedAudio}`
        : shortCodec(fmt.acodec);

    const codecsSummary = isVideoOnly && resolvedAudio
        ? `${vcodecText} + ${resolvedAudio}`
        : kind === "audio_only"
            ? acodecText
            : `${vcodecText} / ${acodecText}`;

    return {
        formatCode,
        isVideoOnly,
        cells: {
            id: formatCode,
            ext: fmt.ext || "-",
            resolution: fmt.resolution || (fmt.width && fmt.height ? `${fmt.width}x${fmt.height}` : "-"),
            fps: fmt.fps !== undefined && fmt.fps !== null ? String(fmt.fps) : "-",
            tbr: formatBitrate(fmt.tbr),
            size: formatFilesize(fmt),
            vcodec: vcodecText,
            acodec: acodecText,
            codecs: codecsSummary,
            note: buildNote(fmt, siteType),
        },
    };
}

function getPopupDocument() {
    const views = browser.extension.getViews({ type: "popup" });
    if (!views || views.length === 0) {
        return null;
    }
    return views[0].document;
}

function renderStatus(doc, { siteType, title, message, error }) {
    const statusContainer = doc.getElementById("status-container");
    if (!statusContainer) {
        return;
    }
    statusContainer.textContent = "";

    if (siteType || title) {
        const header = doc.createElement("div");
        header.className = "status-header";

        if (siteType) {
            const badge = doc.createElement("span");
            badge.className = `site-badge ${siteType}`;
            badge.textContent = SITE_LABELS[siteType] || siteType;
            header.appendChild(badge);
        }
        if (title) {
            const titleEl = doc.createElement("span");
            titleEl.className = "video-title";
            titleEl.textContent = title;
            header.appendChild(titleEl);
        }
        statusContainer.appendChild(header);
    }

    if (message) {
        const msgEl = doc.createElement("div");
        msgEl.className = "status-message";
        msgEl.textContent = message;
        statusContainer.appendChild(msgEl);
    }

    if (error) {
        const errEl = doc.createElement("div");
        errEl.className = "status-error";
        errEl.textContent = error;
        statusContainer.appendChild(errEl);
    }
}

function renderFormatTable(doc, response, state) {
    const listContainer = doc.getElementById("list-container");
    if (!listContainer) {
        return;
    }
    listContainer.textContent = "";

    const siteType = response.siteType || "other";
    const columns = SITE_COLUMNS[siteType] || SITE_COLUMNS.other;
    const formats = response.formats || [];

    const table = doc.createElement("table");
    table.setAttribute("id", "listTable");

    const thead = doc.createElement("thead");
    const headerRow = doc.createElement("tr");
    columns.forEach((col) => {
        const th = doc.createElement("th");
        th.textContent = col.label;
        headerRow.appendChild(th);
    });
    thead.appendChild(headerRow);
    table.appendChild(thead);

    const tbody = doc.createElement("tbody");

    const visibleFormats = formats.filter((fmt) => {
        const kind = classifyFormat(fmt);
        if (kind === "storyboard") {
            return false;
        }
        if (state.filter === "combined_or_muxed") {
            return kind === "combined" || kind === "video_only";
        }
        if (state.filter === "muxed_only") {
            return kind === "combined";
        }
        if (state.filter === "audio_only") {
            return kind === "audio_only";
        }
        return true;
    });

    visibleFormats.forEach((fmt) => {
        const rowData = getRowValues(fmt, formats, siteType, state.selectedAudio);
        const tr = doc.createElement("tr");
        tr.dataset.formatCode = rowData.formatCode;
        if (rowData.isVideoOnly) {
            tr.classList.add("combined-audio-row");
        }

        columns.forEach((col) => {
            const td = doc.createElement("td");
            if (col.className) {
                td.className = col.className;
            }
            td.textContent = rowData.cells[col.key] != null ? rowData.cells[col.key] : "-";
            tr.appendChild(td);
        });
        tbody.appendChild(tr);
    });

    // Always provide config-default "best" option
    const bestRow = doc.createElement("tr");
    bestRow.dataset.formatCode = "best";
    bestRow.classList.add("best-row");
    columns.forEach((col, idx) => {
        const td = doc.createElement("td");
        if (idx === 0) {
            td.textContent = "best";
        } else if (col.key === "note") {
            td.className = col.className || "";
            td.textContent = "config のデフォルト設定でダウンロード";
        } else {
            td.textContent = "-";
        }
        bestRow.appendChild(td);
    });
    tbody.appendChild(bestRow);

    table.appendChild(tbody);
    listContainer.appendChild(table);
}

function renderControls(doc, response, state) {
    const controlsContainer = doc.getElementById("controls-container");
    if (!controlsContainer) {
        return;
    }
    controlsContainer.textContent = "";

    const formats = response.formats || [];
    const hasVideoOnly = formats.some((fmt) => classifyFormat(fmt) === "video_only");
    const hasAudioOnly = formats.some((fmt) => classifyFormat(fmt) === "audio_only");

    if (hasVideoOnly) {
        const audioLabel = doc.createElement("label");
        audioLabel.textContent = "組み合わせ音声:";
        const audioSelect = doc.createElement("select");
        audioSelect.id = "audio-select";

        buildAudioOptions(formats).forEach((opt) => {
            const optionEl = doc.createElement("option");
            optionEl.value = opt.value;
            optionEl.textContent = opt.label;
            if (opt.value === state.selectedAudio) {
                optionEl.selected = true;
            }
            audioSelect.appendChild(optionEl);
        });

        audioSelect.addEventListener("change", () => {
            state.selectedAudio = audioSelect.value;
            renderFormatTable(doc, response, state);
        });

        audioLabel.appendChild(audioSelect);
        controlsContainer.appendChild(audioLabel);
    }

    if (hasVideoOnly || hasAudioOnly) {
        const filterLabel = doc.createElement("label");
        filterLabel.textContent = "表示フィルタ:";
        const filterSelect = doc.createElement("select");
        filterSelect.id = "filter-select";

        const filterOptions = [
            { value: "combined_or_muxed", label: "映像+音声 (結合含む)" },
            { value: "muxed_only", label: "単体で音声ありのみ" },
            { value: "audio_only", label: "音声のみ" },
            { value: "all", label: "すべて" },
        ];
        filterOptions.forEach((opt) => {
            const optionEl = doc.createElement("option");
            optionEl.value = opt.value;
            optionEl.textContent = opt.label;
            if (opt.value === state.filter) {
                optionEl.selected = true;
            }
            filterSelect.appendChild(optionEl);
        });

        filterSelect.addEventListener("change", () => {
            state.filter = filterSelect.value;
            renderFormatTable(doc, response, state);
        });

        filterLabel.appendChild(filterSelect);
        controlsContainer.appendChild(filterLabel);
    }
}

/*
 * Handles format list response from native app.
 * @param {Object} response - Response from native app containing structured format list
 */
function handleFormatListResponse(response) {
    const doc = getPopupDocument();
    if (!doc) {
        return;
    }

    if (response.error) {
        const controlsContainer = doc.getElementById("controls-container");
        const listContainer = doc.getElementById("list-container");
        if (controlsContainer) controlsContainer.textContent = "";
        if (listContainer) listContainer.textContent = "";
        renderStatus(doc, {
            siteType: response.siteType,
            title: response.title,
            error: response.error,
        });
        return;
    }

    const formats = response.formats || [];
    const hasVideoOnly = formats.some((fmt) => classifyFormat(fmt) === "video_only");
    const state = {
        selectedAudio: "auto",
        filter: hasVideoOnly ? "combined_or_muxed" : "all",
    };

    renderStatus(doc, {
        siteType: response.siteType,
        title: response.title,
        message: "ダウンロードする行をクリックしてください",
    });
    renderControls(doc, response, state);
    renderFormatTable(doc, response, state);
}

// Store active downloads by unique request ID
const activeDownloads = new Map();
let nextDownloadId = 1;
let errorBadgeTimer = null;

function clearErrorBadgeTimer() {
    if (errorBadgeTimer !== null) {
        clearTimeout(errorBadgeTimer);
        errorBadgeTimer = null;
    }
}

/*
 * Updates the browser action badge with current download count.
 */
function updateBadge() {
    const count = activeDownloads.size;
    if (count > 0) {
        clearErrorBadgeTimer();
        browser.browserAction.setBadgeText({ text: count.toString() });
        browser.browserAction.setBadgeBackgroundColor({ color: "#4CAF50" });
    } else if (errorBadgeTimer === null) {
        browser.browserAction.setBadgeText({ text: "" });
    }
}

function showErrorBadge() {
    if (activeDownloads.size > 0) {
        return;
    }
    clearErrorBadgeTimer();
    browser.browserAction.setBadgeText({ text: "ERR" });
    browser.browserAction.setBadgeBackgroundColor({ color: "#d93025" });
    errorBadgeTimer = setTimeout(() => {
        errorBadgeTimer = null;
        updateBadge();
    }, 6000);
}

/*
 * Handles popup initialization and download requests.
 * Creates separate ports for listing formats and downloading.
 */
async function listenForPopup(message) {
    if (message.init) {
        clearErrorBadgeTimer();
        updateBadge();
        browser.tabs.query({ active: true, lastFocusedWindow: true }, (tabs) => {
            const url = tabs && tabs[0] && tabs[0].url;
            if (!url || !/^https?:\/\//i.test(url)) {
                const doc = getPopupDocument();
                if (doc) {
                    renderStatus(doc, { error: "このページは yt-dlp の対象外です (http/https のみ対応)" });
                }
                return;
            }

            const listPort = createNewPort();
            let settled = false;

            listPort.onMessage.addListener((response) => {
                if (response.type === "list") {
                    settled = true;
                    handleFormatListResponse(response);
                    listPort.disconnect();
                }
            });

            listPort.onDisconnect.addListener(() => {
                if (!settled) {
                    const doc = getPopupDocument();
                    if (doc) {
                        const err = listPort.error ? listPort.error.message : "ネイティブアプリとの接続が切断されました";
                        renderStatus(doc, { error: err });
                    }
                }
            });

            listPort.postMessage({ type: "list", url });
        });
    }

    if (message.formatCode) {
        browser.tabs.query({ active: true, lastFocusedWindow: true }, (tabs) => {
            const url = tabs && tabs[0] && tabs[0].url;
            if (!url || !/^https?:\/\//i.test(url)) {
                return;
            }

            const downloadId = nextDownloadId++;
            const downloadPort = createNewPort();
            activeDownloads.set(downloadId, { url, formatCode: message.formatCode });
            updateBadge();

            const cleanup = () => {
                if (activeDownloads.has(downloadId)) {
                    activeDownloads.delete(downloadId);
                    updateBadge();
                }
            };

            downloadPort.onMessage.addListener((response) => {
                if (response.type === "download") {
                    cleanup();
                    if (response.error) {
                        console.error("Download failed:", response.error, response.url);
                        showErrorBadge();
                        const doc = getPopupDocument();
                        if (doc) {
                            renderStatus(doc, { error: response.error });
                        }
                    } else {
                        console.log("Download complete:", response.url, response.formatCode);
                    }
                    downloadPort.disconnect();
                }
            });

            downloadPort.onDisconnect.addListener(() => {
                cleanup();
            });

            downloadPort.postMessage({
                type: "download",
                url,
                formatCode: message.formatCode,
            });
        });
    }
}

browser.runtime.onMessage.addListener(listenForPopup);
