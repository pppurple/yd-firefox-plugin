function setInitialStatus(message) {
    const statusContainer = document.getElementById("status-container");
    if (!statusContainer) {
        return;
    }
    statusContainer.textContent = "";
    const msgEl = document.createElement("div");
    msgEl.className = "status-message";
    msgEl.textContent = message;
    statusContainer.appendChild(msgEl);
}

function showClickFeedback(formatCode) {
    const statusContainer = document.getElementById("status-container");
    if (!statusContainer) {
        return;
    }
    let feedback = statusContainer.querySelector(".status-message");
    if (!feedback) {
        feedback = document.createElement("div");
        feedback.className = "status-message";
        statusContainer.appendChild(feedback);
    }
    feedback.textContent = `ダウンロードを開始しました: ${formatCode}`;
}

function listenForClicks() {
    document.addEventListener("click", async (e) => {
        if (!(e.target instanceof Element)) {
            return;
        }
        const row = e.target.closest("tr[data-format-code]");
        if (!row) {
            return;
        }
        const formatCode = row.dataset.formatCode;
        if (!formatCode) {
            return;
        }
        console.log("formatCode:", formatCode);
        showClickFeedback(formatCode);
        await browser.runtime.sendMessage({ formatCode });
    });
}

(async () => {
    setInitialStatus("フォーマット一覧を取得中...");
    listenForClicks();
    await browser.runtime.sendMessage({ init: true });
})();
