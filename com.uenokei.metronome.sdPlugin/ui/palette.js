/**
 * 設定画面の色と音色の一覧を config.json から作る。
 *
 * HTML に名前を直書きすると config.json と二重管理になり、足したときに
 * 設定画面に出てこない。**同じファイルを読んで <option> を組み立てる。**
 */
(async () => {
    const fill = (select, entries, extra) => {
        if (!select) return;
        select.innerHTML =
            (extra ?? "") +
            Object.entries(entries)
                .map(([key, v]) => `<option value="${key}">${v.label}</option>`)
                .join("");
    };
    try {
        const config = await (await fetch("../config.json")).json();
        fill(document.querySelector('sdpi-select[setting="color"]'), config.themes);
        fill(document.querySelector('sdpi-select[setting="background"]'), config.backgrounds);
        fill(document.querySelector('sdpi-select[setting="click"]'), config.clicks);
    } catch (err) {
        // 読めなくても HTML に書かれた既定の一覧が残るので、設定画面は使える。
        console.warn("config.json を読めませんでした", err);
    }
})();
