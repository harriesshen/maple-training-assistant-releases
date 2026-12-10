// ==UserScript==
// @name         Public Raw Update Probe
// @namespace    local.test.public-raw-update-probe
// @version      1.0.1
// @description  Displays its version on the test release repository page.
// @match        https://github.com/harriesshen/maple-training-assistant-releases
// @match        https://github.com/harriesshen/maple-training-assistant-releases/*
// @run-at       document-idle
// @grant        none
// @updateURL    https://raw.githubusercontent.com/harriesshen/maple-training-assistant-releases/release/public-update-probe.user.js
// @downloadURL  https://raw.githubusercontent.com/harriesshen/maple-training-assistant-releases/release/public-update-probe.user.js
// ==/UserScript==

(() => {
    const label = document.createElement('div');
    label.textContent = 'Public Raw Update Probe 1.0.1';
    Object.assign(label.style, {
        position: 'fixed',
        right: '16px',
        bottom: '16px',
        zIndex: '2147483647',
        background: '#fff',
        color: '#111',
        border: '1px solid #111',
        padding: '8px 12px'
    });
    document.body.append(label);
})();
