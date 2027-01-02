// ==UserScript==
// @name         楓葉練功分析助手
// @namespace    local.maple.training
// @version      2.6.1
// @description  Local inventory and warehouse badges, market tools, BOSS alerts, personal logs and reminders
// @match        https://play.szg08.com/game/*
// @run-at       document-start
// @grant        none
// @sandbox      raw
// @updateURL    https://raw.githubusercontent.com/harriesshen/maple-training-assistant-releases/release/maple-training-assistant.user.js
// @downloadURL  https://raw.githubusercontent.com/harriesshen/maple-training-assistant-releases/release/maple-training-assistant.user.js
// ==/UserScript==

(function () {
    'use strict';

    const VERSION = '2.6.1';
    const HOUR_MS = 3600000;
    const UPDATE_URL = 'https://raw.githubusercontent.com/harriesshen/maple-training-assistant-releases/release/maple-training-assistant.user.js';
    const UPDATE_STORAGE_KEY = 'maple-update-check-v1';
    const UPDATE_ERRORS = {
        network: '網路或瀏覽器安全限制，無法連線',
        timeout: '連線逾時',
        http: '公開版本伺服器回傳 HTTP 錯誤',
        metadata: '版本資料格式無效',
        lock: '無法取得跨分頁檢查鎖'
    };
    let updateState = { checkedAt: null, latest: null, status: 'idle' };
    let updatePending = null;
    let updateNotice = null;
    let updateLink = null;
    let updateButton = null;

    function compareVersions(left, right) {
        const parse = value => typeof value === 'string' && /^\d+(?:\.\d+){0,3}$/.test(value) &&
            value.length <= 64 && value.split('.').every(part => Number.isSafeInteger(Number(part)))
            ? value.split('.').map(Number) : null;
        const a = parse(left), b = parse(right);
        if (!a || !b) return null;
        for (let i = 0; i < Math.max(a.length, b.length); i++) {
            if ((a[i] || 0) !== (b[i] || 0)) return (a[i] || 0) > (b[i] || 0) ? 1 : -1;
        }
        return 0;
    }

    function readUpdateState() {
        try {
            const saved = JSON.parse(localStorage.getItem(UPDATE_STORAGE_KEY));
            if (saved && Number.isFinite(saved.checkedAt) && saved.checkedAt >= 0 &&
                saved.checkedAt <= Date.now() && ['error', 'current', 'newer'].includes(saved.status) &&
                (saved.latest === null || compareVersions(saved.latest, VERSION) !== null) &&
                (saved.status === 'error' || saved.latest !== null)) {
                updateState = { checkedAt: saved.checkedAt, latest: saved.latest,
                    error: Object.hasOwn(UPDATE_ERRORS, saved.error) ? saved.error : null,
                    status: saved.status === 'error' ? 'error' :
                        compareVersions(saved.latest, VERSION) > 0 ? 'newer' : 'current' };
            }
        } catch {}
    }

    function renderUpdateNotice() {
        if (!updateNotice) return;
        const newer = compareVersions(updateState.latest, VERSION) > 0;
        const versionText = newer ? `目前版本 ${VERSION}／最新版本 ${updateState.latest}` : `目前版本 ${VERSION}`;
        const remaining = updateState.checkedAt === null ? 0 :
            Math.max(0, Math.ceil((updateState.checkedAt + HOUR_MS - Date.now()) / 60000));
        const retryText = remaining > 0 ? `；${remaining} 分鐘後可再次檢查` : '；可再次檢查';
        updateNotice.textContent = updatePending ? `${versionText}，正在檢查更新…` :
            updateState.status === 'error' ? `${versionText}，無法檢查更新：${UPDATE_ERRORS[updateState.error] || '原因未記錄'}${retryText}。可使用下方連結手動檢視公開版本。` :
                updateState.status === 'current' ? `${versionText}，未發現較新版本${retryText}。` : versionText;
        updateLink.hidden = !newer && updateState.status !== 'error';
        updateLink.textContent = newer ? '前往更新（安裝後重新整理遊戲）' : '檢視公開版本（確認後手動安裝）';
        updateButton.disabled = !!updatePending;
        updateButton.textContent = updatePending ? '檢查中…' : '檢查更新（每小時一次）';
        updateButton.title = '自動與手動檢查共用每小時限制；更新後請重新整理遊戲頁面';
        if (bossSummary) {
            const ready = bossAlerts().filter(row => row.status === 'ready' || row.status === 'spawned').length;
            bossSummary.textContent = newer ? '功能 · 更新' : ready ? `功能 · ${ready}` : '功能';
            bossSummary.setAttribute('aria-label', `功能列表，BOSS ${ready} 隻可前往${newer ? '，有新版可更新' : ''}`);
        }
    }

    function checkForUpdates() {
        if (updatePending) return updatePending;
        const run = async () => {
            readUpdateState();
            if (updateState.checkedAt !== null && Date.now() >= updateState.checkedAt &&
                Date.now() - updateState.checkedAt < HOUR_MS) return;
            const previous = updateState.latest;
            updateState = { checkedAt: Date.now(), latest: previous, status: 'error', error: null };
            const save = () => { try { localStorage.setItem(UPDATE_STORAGE_KEY, JSON.stringify(updateState)); } catch {} };
            save();
            const controller = new AbortController();
            const timeout = setTimeout(() => controller.abort(), 10000);
            let failure = 'network';
            try {
                const response = await originalFetch.call(window, UPDATE_URL, { credentials: 'omit',
                    referrerPolicy: 'no-referrer', cache: 'no-cache', redirect: 'error', signal: controller.signal });
                if (!response.ok) { failure = 'http'; throw Error('Update HTTP error'); }
                const text = await response.text();
                failure = 'metadata';
                const header = text.match(/^\/\/ ==UserScript==\r?\n([\s\S]*?)^\/\/ ==\/UserScript==/m);
                const versions = header?.[1].match(/^\/\/\s+@version\s+([^\r\n]+)$/gm) || [];
                const latest = versions.length === 1 ? versions[0].replace(/^\/\/\s+@version\s+/, '').trim() : null;
                if (text.length > 512000 || !text.startsWith('// ==UserScript==') ||
                    compareVersions(latest, VERSION) === null) throw Error('Invalid update metadata');
                updateState.latest = latest;
                updateState.error = null;
                updateState.status = compareVersions(latest, VERSION) > 0 ? 'newer' : 'current';
            } catch (error) {
                updateState.error = controller.signal.aborted || error?.name === 'AbortError' ? 'timeout' : failure;
            } finally { clearTimeout(timeout); save(); }
        };
        updatePending = Promise.resolve().then(() => typeof navigator.locks?.request === 'function'
            ? navigator.locks.request(UPDATE_STORAGE_KEY, run) : run()).catch(() => {
                updateState.status = 'error';
                updateState.error = 'lock';
            }).finally(() => { updatePending = null; renderUpdateNotice(); });
        renderUpdateNotice();
        return updatePending;
    }
    let activeCharacterId = null;
    let requestSequence = 0;
    let acceptedSequence = 0;
    const syncClocks = new Map();
    let character = null;
    let nextLevelRow = null;
    let catalog = null;
    let catalogRaw = null;
    let monsterIndex = new Map();
    let lastCatalogRead = 0;

    let knowledgeSnapshot = null;
    let knowledgeButton = null;
    let knowledgeOriginalTitle = '';
    let knowledgeStyle = null;

    const bossDeadlines = new Map();
    const bossNativeButtons = new Map();
    let bossSequence = 0;
    let bossTravel = null;
    let bossRoot = null;
    let bossList = null;
    let bossNotice = null;
    let bossSummary = null;
    let bossPopup = null;
    let featureMenu = null;
    let featureHeading = null;
    let featureBack = null;
    let featureBossButton = null;
    let featureLogButton = null;
    let featureLogPanel = null;
    let featureFilterPanel = null;
    let featureFilterButton = null;
    let ownershipToggle = null;
    let featureView = 'menu';
    let bossOpen = false;
    let bossPosition = null;
    let bossDrag = null;
    let bossSuppressClick = false;
    const BOSS_POSITION_KEY = 'maple-boss-position-v1';
    let bossRenderKey = '';
    const FAVORITE_STORAGE_PREFIX = 'maple-favorite-maps-v1:';
    const favoriteNativeButtons = new Map();
    const favoriteNativeOwners = new WeakMap();
    const favoriteBridgeButtons = new Map();
    let favoriteUI = null;
    let favoriteOwner = null;
    let favoriteOpen = false;
    let favoriteRenderKey = '';
    let favoriteNotice = '';

    const fmt = n =>
        Number.isFinite(n)
            ? Math.round(n).toLocaleString('zh-TW')
            : '—';

    const clamp = (n, min, max) =>
        Math.max(min, Math.min(max, n));

    const finite = n =>
        typeof n === 'number' &&
        Number.isFinite(n);

    const positive = n =>
        finite(n) && n > 0;

    function characterId(c) {
        return c?.id == null || c.id === '' ? null : String(c.id);
    }

    function switchCharacter(c) {
        const id = characterId(c);
        if (id === activeCharacterId) return;
        activeCharacterId = id;
        resetItemOwnershipView();
        nextLevelRow?.remove();
        nextLevelRow = null;
        knowledgeSnapshot = null;
        restoreKnowledgeButton();
        mountListingHistory();
        if (bossRoot) setBossOpen(false);
        bossDeadlines.clear();
        bossNativeButtons.clear();
        clearFavoriteTravelBridges();
        favoriteNativeButtons.clear();
        favoriteOpen = false;
        favoriteNotice = '';
        bossTravel = null;
        bossSequence = 0;
        bossRenderKey = '';
    }

    function nextLevelEstimate() {
        const c = character;
        if (!c) return { status: 'no-character' };
        if (!Number.isSafeInteger(c.lv) || c.lv < 1 || c.lv >= Number.MAX_SAFE_INTEGER ||
            !Number.isSafeInteger(c.xp) || c.xp < 0 ||
            !Number.isSafeInteger(c.nextXp) || c.nextXp <= 0) return { status: 'no-experience' };
        const state = { targetLevel: c.lv + 1, remainingXp: Math.max(0, c.nextXp - c.xp), paused: c.auto === false };
        if (!state.remainingXp) return { ...state, status: 'level-update' };
        const report = c.sessionReport;
        if (!report || !Number.isSafeInteger(report.activeMs) || report.activeMs < 0 ||
            !Number.isSafeInteger(report.xp) || report.xp < 0) return { ...state, status: 'no-rate' };
        if (!report.activeMs) return { ...state, status: 'no-time' };
        if (!report.xp) return { ...state, status: 'no-gains' };
        const hourlyXp = report.xp / report.activeMs * HOUR_MS;
        const remainingMs = state.remainingXp / report.xp * report.activeMs;
        if (!positive(remainingMs) || remainingMs > Number.MAX_SAFE_INTEGER) return { ...state, status: 'too-long' };
        return { ...state, status: 'ready', hourlyXp, remainingMs };
    }

    function formatLevelDuration(ms) {
        if (ms < 60000) return '不到 1 分鐘';
        const minutes = Math.floor(ms / 60000);
        const parts = [];
        const days = Math.floor(minutes / 1440);
        const hours = Math.floor(minutes / 60) % 24;
        if (days) parts.push(`${days} 天`);
        if (hours) parts.push(`${hours} 小時`);
        if (minutes % 60) parts.push(`${minutes % 60} 分`);
        return `約 ${parts.join(' ')}`;
    }

    function renderNextLevelEstimate() {
        const totals = document.querySelector?.('dl.dashboard-totals');
        if (nextLevelRow && nextLevelRow.parentElement !== totals) {
            nextLevelRow.remove();
            nextLevelRow = null;
        }
        if (!totals) return;
        if (!nextLevelRow) {
            nextLevelRow = element('div', null, totals);
            nextLevelRow.className = 'next-level-estimate';
            nextLevelRow.style.cursor = 'default';
            element('dt', '預估升級', nextLevelRow);
            element('dd', null, nextLevelRow);
        }
        if (totals.lastElementChild !== nextLevelRow) totals.append(nextLevelRow);
        const state = document.getElementById?.('switching') ? { status: 'no-character' } : nextLevelEstimate();
        const messages = { 'no-character': '等待角色資料', 'no-experience': '等待經驗資料',
            'no-rate': '等待收益資料', 'no-time': '尚無掛機時間', 'no-gains': '尚無經驗收益',
            'level-update': '等待升級資料更新', 'too-long': '預估時間過長' };
        const duration = state.status === 'ready' ? formatLevelDuration(state.remainingMs) : null;
        const text = duration ? `${state.paused ? '已停止掛機 · ' : ''}${duration}` : messages[state.status];
        const title = duration ? `Lv.${character.lv} → Lv.${state.targetLevel}；剩餘經驗：${fmt(state.remainingXp)} EXP；` +
            `本次掛機平均：${fmt(state.hourlyXp)} EXP／小時（本輪獲得經驗 ÷ 有效掛機時間，含離線收益）。` +
            `${state.paused ? '已停止掛機，以下為恢復掛機後的參考耗時。' : ''}` +
            '依本次平均速度估算剩餘有效掛機時間，實際時間會隨收益變化。' : messages[state.status];
        const value = nextLevelRow.querySelector('dd');
        if (value.textContent !== text) value.textContent = text;
        if (nextLevelRow.title !== title) nextLevelRow.title = title;
    }

    function refreshCatalog() {
        try {
            const raw = sessionStorage.getItem(
                'mapleSessionCatalog'
            );

            if (!raw || raw === catalogRaw) {
                return;
            }

            const data = JSON.parse(raw);

            if (
                !Array.isArray(data.maps) ||
                !Array.isArray(data.mobs) ||
                !data.maps.length ||
                !data.mobs.length
            ) {
                return;
            }

            catalog = data;
            catalogRaw = raw;

            monsterIndex = new Map(
                data.mobs.map(mob => [
                    String(mob.id),
                    mob
                ])
            );
        } catch (error) {
            console.warn(
                '[Maple Training] Catalog parsing failed',
                error
            );
        }
    }

    const PERSONAL_LOG_TYPES = ['battle', 'experience', 'loot'];
    const PERSONAL_LOG_MAX_TIME = 8640000000000000;
    const PERSONAL_LOG_RETENTION_MS = 24 * HOUR_MS;
    const PERSONAL_LOG_CLEANUP_INTERVAL_MS = 60000;
    const PERSONAL_LOG_CLEANUP_BATCH_SIZE = 200;
    let personalLogDatabase = null;
    let personalLogQueue = Promise.resolve();
    let personalLogStatus = '等待個人日誌';
    let personalLogRevision = 0;
    let personalLogUI = null;
    let personalLogLastCleanup = null;
    const personalLogChannel = typeof BroadcastChannel === 'function' ? new BroadcastChannel('maple-personal-logs-v1') : null;
    if (personalLogChannel) personalLogChannel.onmessage = () => { personalLogRevision++; };

    function personalLogObject(value) {
        return value !== null && typeof value === 'object' && !Array.isArray(value);
    }

    function personalLogCutoff() {
        return Math.max(0, Date.now() - PERSONAL_LOG_RETENTION_MS);
    }

    function openPersonalLogDatabase() {
        if (personalLogDatabase) return personalLogDatabase;
        personalLogDatabase = new Promise((resolve, reject) => {
            const request = indexedDB.open('maple-personal-logs', 1);
            let failed = false;
            request.onupgradeneeded = () => {
                const db = request.result;
                for (const name of ['records', 'counts']) {
                    const store = db.createObjectStore(name, { keyPath: 'id' });
                    store.createIndex('ownerTime', ['characterId', 'time', 'id']);
                    store.createIndex('ownerTypeTime', ['characterId', 'type', 'time', 'id']);
                }
                db.createObjectStore('owners', { keyPath: 'id' });
            };
            request.onsuccess = () => {
                const db = request.result;
                if (failed) { db.close(); return; }
                db.onversionchange = () => {
                    db.close();
                    personalLogDatabase = null;
                    personalLogStatus = '日誌資料庫版本已變更，下一次操作將重新連線';
                };
                resolve(db);
            };
            request.onerror = () => reject(request.error || Error('日誌資料庫開啟失敗'));
            request.onblocked = () => { failed = true; reject(Error('日誌資料庫開啟遭封鎖，請關閉舊分頁後重試')); };
        }).catch(error => { personalLogDatabase = null; throw error; });
        return personalLogDatabase;
    }

    function personalLogTransaction(db, stores, mode, action) {
        return new Promise((resolve, reject) => {
            const tx = db.transaction(stores, mode);
            let result;
            let failure;
            const protect = callback => (...args) => {
                try { callback(...args); }
                catch (error) { failure = error; tx.abort(); }
            };
            tx.oncomplete = () => resolve(result);
            tx.onabort = () => reject(failure || tx.error || Error('日誌交易中斷'));
            tx.onerror = () => { failure ||= tx.error; };
            protect(() => action(tx, value => { result = value; }, protect))();
        });
    }

    function personalLogFilter(options = {}) {
        const { characterId: id, type = '', from = 0, to = PERSONAL_LOG_MAX_TIME, before = null, limit = 50 } = options;
        if (typeof id !== 'string' || !id || (type !== '' && !PERSONAL_LOG_TYPES.includes(type)) ||
            !Number.isSafeInteger(from) || !Number.isSafeInteger(to) || from < 0 || to > PERSONAL_LOG_MAX_TIME || from > to ||
            !Number.isInteger(limit) || limit < 1 || limit > 200) throw Error('無效的日誌篩選條件');
        const prefix = type ? [id, type] : [id];
        if (before && (!Array.isArray(before) || before.length !== prefix.length + 2 ||
            !prefix.every((part, index) => before[index] === part) || !Number.isSafeInteger(before.at(-2)) ||
            before.at(-2) < from || before.at(-2) > to || typeof before.at(-1) !== 'string')) {
            throw Error('無效的日誌分頁位置');
        }
        return { characterId: id, type, from, to, before, limit, prefix };
    }

    function personalLogRange(filter) {
        return IDBKeyRange.bound([...filter.prefix, filter.from, ''],
            filter.before || [...filter.prefix, filter.to, []], false, Boolean(filter.before));
    }

    function personalLogHidden(owner, type, time) {
        return (owner.cleared || []).some(range => range.type === type && time >= range.from && time <= range.to);
    }

    function personalLogPacket(data) {
        const c = data?.character;
        const delta = data?.viewDelta;
        if (!personalLogObject(c) || typeof c.id !== 'string' || !c.id || delta?.version !== 1 || delta.characterId !== c.id ||
            !Array.isArray(data.characters) || !data.characters.some(own => own?.id === c.id) ||
            !positive(data.serverTime)) return null;
        if (!Array.isArray(c.log) && !Array.isArray(c.experienceLog)) return null;
        const cursor = data.combatCursor;
        const solo = typeof cursor?.instanceId === 'string' && cursor.instanceId.startsWith(`solo:${c.id}:`) &&
            typeof cursor.epoch === 'string' && cursor.epoch.length > 0 && Number.isSafeInteger(cursor.order) && cursor.order >= 0;
        const partyMembers = data.party?.members;
        const party = typeof data.party?.code === 'string' && data.party.code.length > 0 &&
            typeof cursor?.instanceId === 'string' && cursor.instanceId.startsWith(`party:${data.party.code}:`) &&
            c.mapInstanceId === cursor.instanceId && typeof cursor.epoch === 'string' && cursor.epoch.length > 0 &&
            Number.isSafeInteger(cursor.order) && cursor.order >= 0 && Array.isArray(partyMembers) &&
            partyMembers.filter(member => member?.self === true).length === 1 &&
            partyMembers.some(member => member?.id === c.id && member.self === true && member.mapInstanceId === cursor.instanceId);
        const streams = [];
        let skipped = 0;
        for (const field of ['log', 'experienceLog']) {
            if (!Array.isArray(c[field])) continue;
            const entries = [];
            for (const item of c[field]) {
                const type = field === 'experienceLog' ? 'experience' : item?.kind;
                if (!PERSONAL_LOG_TYPES.includes(type)) continue;
                if (!personalLogObject(item) || !Number.isSafeInteger(item.time) || item.time <= 0 || item.time > PERSONAL_LOG_MAX_TIME) {
                    skipped++; continue;
                }
                const row = { characterId: c.id, type, time: item.time };
                if (type === 'experience') {
                    if (item.sourceId !== c.id || !Number.isSafeInteger(item.xp) || item.xp < 0 ||
                        typeof item.mobName !== 'string' || !item.mobName) { skipped++; continue; }
                    Object.assign(row, { sourceId: item.sourceId, mobName: item.mobName, xp: item.xp });
                } else {
                    if ((!solo && !party) || typeof item.t !== 'string' || !item.t ||
                        (party && item.sourceId !== undefined && item.sourceId !== c.id)) { skipped++; continue; }
                    row.text = item.t;
                    if (type === 'battle') {
                        if (party) {
                            // Party personal logs contain incoming damage without event identifiers.
                            if (typeof c.name !== 'string' || !c.name ||
                                !item.t.includes(` → ${c.name}：`) || item.eventId !== undefined ||
                                partyMembers.some(member => member?.id !== c.id && member?.name === c.name)) { skipped++; continue; }
                        } else {
                            if (!Number.isSafeInteger(item.order) || item.order < 0 || item.order > cursor.order ||
                                item.eventId !== `${cursor.instanceId}:${cursor.epoch}:${item.order}`) { skipped++; continue; }
                            row.eventId = item.eventId;
                            row.order = item.order;
                        }
                    }
                }
                entries.push(row);
            }
            streams.push({ field, entries, token: delta.logs?.[field], prepend: delta.prepend?.[field] });
        }
        if (party && Array.isArray(data.summary?.events)) {
            const entries = [];
            for (const event of data.summary.events) {
                if (!personalLogObject(event) || event.actor !== c.id) continue;
                if (event.instanceId !== cursor.instanceId || !Number.isSafeInteger(event.at) || event.at <= 0 ||
                    event.at > PERSONAL_LOG_MAX_TIME || !Number.isSafeInteger(event.order) || event.order < 0 ||
                    event.order > cursor.order || event.eventId !== `${cursor.instanceId}:${cursor.epoch}:${event.order}` ||
                    !Number.isFinite(event.damage) || event.damage < 0 ||
                    (event.kind !== undefined && !['attack', 'burn', 'poison'].includes(event.kind))) { skipped++; continue; }
                const mob = catalog?.mobs?.find(m => m.id === event.mob)?.name || event.mob || '怪物';
                const skill = catalog?.skills?.find(s => s.msId === event.skill)?.name ||
                    ({ burn: '燃燒', poison: '中毒' }[event.kind]) || '攻擊';
                entries.push({ characterId: c.id, type: 'battle', time: event.at, eventId: event.eventId,
                    order: event.order, text: `${c.name || c.id} ${skill} → ${mob}：${event.damage} 傷害` });
            }
            // Summary event IDs are independent of character.log delta tokens.
            streams.push({ field: 'partyEvents', entries });
        }
        return { id: c.id, name: typeof c.name === 'string' ? c.name : c.id, serverTime: data.serverTime, streams, skipped };
    }

    function enqueuePersonalLogOperation(operation) {
        const result = personalLogQueue.then(operation).catch(error => {
            personalLogStatus = '日誌儲存或讀取失敗：' + (error?.message || 'Unknown error');
            personalLogRevision++;

            throw error;
        });
        personalLogQueue = result.catch(() => {});
        return result;
    }

    async function ensurePersonalLogRetention(db) {
        const now = Date.now();
        if (personalLogLastCleanup !== null && now >= personalLogLastCleanup &&
            now - personalLogLastCleanup < PERSONAL_LOG_CLEANUP_INTERVAL_MS) return 0;
        const cutoff = personalLogCutoff();
        const owners = await personalLogTransaction(db, ['owners'], 'readonly', (tx, done, protect) => {
            const ids = [];
            const request = tx.objectStore('owners').openCursor();
            request.onsuccess = protect(() => {
                const cursor = request.result;
                if (!cursor) { done(ids); return; }
                ids.push(cursor.value.id);
                cursor.continue();
            });
        });
        let removed = 0;
        for (const id of owners) {
            let batch;
            do {
                batch = await personalLogTransaction(db, ['records', 'counts', 'owners'], 'readwrite', (tx, done, protect) => {
                    const result = { records: 0, counts: 0, more: false };
                    done(result);
                    const request = tx.objectStore('owners').get(id);
                    request.onsuccess = protect(() => {
                        const owner = request.result;
                        if (!owner) return;
                        const boundary = Math.max(cutoff, owner.expiredBefore || 0);
                        owner.expiredBefore = boundary;
                        owner.cleared = (owner.cleared || []).filter(range => range.to >= boundary)
                            .map(range => ({ ...range, from: Math.max(range.from, boundary) }));
                        for (const field of Object.keys(owner.heads || {})) {
                            if (owner.heads[field].serverTime < boundary) delete owner.heads[field];
                        }
                        tx.objectStore('owners').put(owner);
                        for (const name of ['records', 'counts']) {
                            const cursorRequest = tx.objectStore(name).index('ownerTime')
                                .openCursor(IDBKeyRange.bound([id, 0, ''], [id, boundary], false, true));
                            cursorRequest.onsuccess = protect(() => {
                                const cursor = cursorRequest.result;
                                if (!cursor) return;
                                if (result[name] >= PERSONAL_LOG_CLEANUP_BATCH_SIZE) { result.more = true; return; }
                                cursor.delete();
                                result[name]++;
                                cursor.continue();
                            });
                        }
                    });
                });
                removed += batch.records;
            } while (batch.more);
        }
        personalLogLastCleanup = now;
        if (removed) {
            personalLogStatus = `已自動清理 ${removed} 筆超過 24 小時的日誌`;
            personalLogRevision++;

            personalLogChannel?.postMessage({ changed: true });
        }
        return removed;
    }

    function cleanupPersonalLogs() {
        return enqueuePersonalLogOperation(async () => ensurePersonalLogRetention(await openPersonalLogDatabase()));
    }

    function observePersonalLogs(data) {
        const packet = personalLogPacket(data);
        if (!packet) return Promise.resolve();
        return enqueuePersonalLogOperation(async () => {
            const db = await openPersonalLogDatabase();
            await ensurePersonalLogRetention(db);
            const tally = await personalLogTransaction(db, ['records', 'counts', 'owners'], 'readwrite', (tx, done, protect) => {
                const owners = tx.objectStore('owners');
                const records = tx.objectStore('records');
                const counts = tx.objectStore('counts');
                const request = owners.get(packet.id);
                request.onsuccess = protect(() => {
                    const owner = request.result || { id: packet.id, name: packet.name, heads: {}, cleared: [], latestTime: 0 };
                    const cutoff = Math.max(personalLogCutoff(), owner.expiredBefore || 0);
                    owner.expiredBefore = cutoff;
                    if (packet.serverTime >= owner.latestTime) owner.name = packet.name;
                    const inserted = { count: 0 };
                    let remaining = packet.streams.length;
                    function finishStream() {
                        if (--remaining > 0) return;
                        owner.latestTime = Math.max(owner.latestTime, packet.serverTime);
                        owners.put(owner);
                        done(inserted);
                    }
                    for (const stream of packet.streams) {
                        const previous = owner.heads[stream.field];
                        const validToken = typeof stream.token === 'string' && stream.token.length > 0;
                        if (validToken && previous?.tokens.includes(stream.token)) { finishStream(); continue; }
                        const incremental = validToken && previous && stream.prepend && previous.token === stream.prepend.base &&
                            Number.isSafeInteger(stream.prepend.length) && stream.prepend.length > 0;
                        const groups = new Map();
                        const battleIds = new Set();
                        for (const row of stream.entries) {
                            if (row.time < cutoff || personalLogHidden(owner, row.type, row.time)) continue;
                            if (row.eventId) {
                                row.id = JSON.stringify([row.characterId, row.type, row.eventId]);
                                if (battleIds.has(row.id)) continue;
                                battleIds.add(row.id);
                                const get = records.get(row.id);
                                get.onsuccess = protect(() => { if (!get.result) { records.put(row); inserted.count++; } });
                                continue;
                            }
                            const fingerprint = JSON.stringify([row.characterId, row.type, row.time,
                                row.text ?? null, row.mobName ?? null, row.xp ?? null, row.sourceId ?? null]);
                            if (groups.has(fingerprint)) groups.get(fingerprint).count++;
                            else groups.set(fingerprint, { row, count: 1 });
                        }
                        for (const [fingerprint, group] of groups) {
                            const get = counts.get(fingerprint);
                            get.onsuccess = protect(() => {
                                const old = get.result?.count || 0;
                                const target = incremental ? old + group.count : Math.max(old, group.count);
                                for (let ordinal = old + 1; ordinal <= target; ordinal++) {
                                    records.put({ ...group.row, id: JSON.stringify([fingerprint, ordinal]) });
                                    inserted.count++;
                                }
                                counts.put({ id: fingerprint, characterId: packet.id, type: group.row.type,
                                    time: group.row.time, count: target });
                            });
                        }
                        if (validToken && packet.serverTime >= cutoff && (!previous || packet.serverTime >= previous.serverTime)) {
                            owner.heads[stream.field] = { token: stream.token, serverTime: packet.serverTime,
                                tokens: [...(previous?.tokens || []), stream.token].slice(-64) };
                        }
                        finishStream();
                    }
                });
            });
            const added = tally.count;
            personalLogStatus = `已保存本次 ${added} 筆日誌` + (packet.skipped ? `；略過 ${packet.skipped} 筆無效或歸屬未確認事件` : '');
            personalLogRevision++;

            personalLogChannel?.postMessage({ changed: true });
            return added;
        });
    }

    async function personalLogOwners() {
        await cleanupPersonalLogs();
        const db = await openPersonalLogDatabase();
        return personalLogTransaction(db, ['owners'], 'readonly', (tx, done, protect) => {
            const owners = [];
            const request = tx.objectStore('owners').openCursor();
            request.onsuccess = protect(() => {
                const cursor = request.result;
                if (!cursor) { done(owners); return; }
                owners.push({ id: cursor.value.id, name: cursor.value.name, latestTime: cursor.value.latestTime });
                cursor.continue();
            });
        });
    }

    async function queryPersonalLogs(options) {
        const filter = personalLogFilter(options);
        await cleanupPersonalLogs();
        filter.from = Math.max(filter.from, personalLogCutoff());
        if (filter.from > filter.to || (filter.before && filter.before.at(-2) < filter.from)) return { rows: [], next: null };
        const db = await openPersonalLogDatabase();
        return personalLogTransaction(db, ['records'], 'readonly', (tx, done, protect) => {
            const rows = [];
            let next = null;
            let lastKey = null;
            const request = tx.objectStore('records').index(filter.type ? 'ownerTypeTime' : 'ownerTime')
                .openCursor(personalLogRange(filter), 'prev');
            request.onsuccess = protect(() => {
                const cursor = request.result;
                if (!cursor || rows.length === filter.limit) {
                    if (cursor) next = lastKey;
                    done({ rows, next });
                    return;
                }
                rows.push(cursor.value);
                lastKey = cursor.key;
                cursor.continue();
            });
        });
    }

    function clearPersonalLogs(options) {
        const filter = personalLogFilter({ ...options, to: options.to ?? Date.now(), before: null });
        return enqueuePersonalLogOperation(async () => {
            const db = await openPersonalLogDatabase();
            await ensurePersonalLogRetention(db);
            filter.from = Math.max(filter.from, personalLogCutoff());
            if (filter.from > filter.to) return 0;
            const removed = await personalLogTransaction(db, ['records', 'counts', 'owners'], 'readwrite', (tx, done, protect) => {
                let removed = 0;
                for (const name of ['records', 'counts']) {
                    const request = tx.objectStore(name).index(filter.type ? 'ownerTypeTime' : 'ownerTime')
                        .openCursor(personalLogRange(filter));
                    request.onsuccess = protect(() => {
                        const cursor = request.result;
                        if (!cursor) { done(removed); return; }
                        cursor.delete();
                        if (name === 'records') removed++;
                        cursor.continue();
                    });
                }
                const request = tx.objectStore('owners').get(filter.characterId);
                request.onsuccess = protect(() => {
                    const owner = request.result;
                    if (!owner) return;
                    const ranges = [...owner.cleared, ...(filter.type ? [filter.type] : PERSONAL_LOG_TYPES)
                        .map(type => ({ type, from: filter.from, to: filter.to }))]
                        .sort((a, b) => a.type.localeCompare(b.type) || a.from - b.from);
                    owner.cleared = [];
                    for (const range of ranges) {
                        const previous = owner.cleared.at(-1);
                        if (previous?.type === range.type && range.from <= previous.to + 1) previous.to = Math.max(previous.to, range.to);
                        else owner.cleared.push(range);
                    }
                    tx.objectStore('owners').put(owner);
                });
            });
            personalLogStatus = `已手動清理 ${removed} 筆日誌`;
            personalLogRevision++;

            personalLogChannel?.postMessage({ changed: true });
            return removed;
        });
    }

    async function exportPersonalLogs(options, format = 'json') {
        const filter = personalLogFilter({ ...options, before: null, limit: 200 });
        if (!['json', 'csv'].includes(format)) throw Error('不支援的日誌匯出格式');
        const records = [];
        let page;
        do {
            page = await queryPersonalLogs({ ...filter, before: page?.next || null });
            records.push(...page.rows);
        } while (page.next);
        const columns = ['characterId', 'type', 'time', 'text', 'mobName', 'xp', 'sourceId', 'eventId', 'order'];
        const cell = value => {
            let text = String(value ?? '');
            if (/^[\s]*[=+@-]/.test(text) || /^[\t\r\n]/.test(text)) text = "'" + text;
            return '"' + text.replace(/"/g, '""') + '"';
        };
        const text = format === 'json' ? JSON.stringify({ schemaVersion: 1, characterId: filter.characterId,
            exportedAt: Date.now(), filter: { type: filter.type, from: filter.from, to: filter.to }, records }, null, 2)
            : '\uFEFF' + columns.join(',') + '\r\n' + records.map(row => columns.map(key => cell(row[key])).join(',')).join('\r\n');
        const url = URL.createObjectURL(new Blob([text], { type: format === 'json' ? 'application/json' : 'text/csv;charset=utf-8' }));
        const link = element('a');
        link.href = url;
        link.download = `maple-personal-logs-${new Date().toISOString().slice(0, 10)}.${format}`;
        document.body.append(link);
        link.click();
        link.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
        return records.length;
    }

    function personalLogSelection() {
        return personalLogFilter({ characterId: personalLogUI.owner.value, type: personalLogUI.type.value });
    }

    function personalLogOwnerName(owner) {
        return owner?.name && owner.name !== owner.id ? owner.name : '未命名角色';
    }

    function personalLogUIBusy(busy) {
        const ui = personalLogUI;
        ui.busy = busy;
        for (const button of ui.actions) button.disabled = busy || (button.requiresOwner && !ui.owner.value);
        ui.owner.disabled = busy;
        ui.type.disabled = busy;
        ui.previous.disabled = busy || ui.back.length === 0;
        ui.nextButton.disabled = busy || !ui.next;
    }

    function mountPersonalLogs(parent) {
        if (personalLogUI) return;
        const ui = { back: [], before: null, next: null, request: 0, owners: [], actions: [], busy: false,
            revision: -1, refreshedAt: 0 };
        personalLogUI = ui;
        element('p', '只保存在此瀏覽器，保留最近 24 小時；開啟時及每分鐘自動清理過期日誌。關閉期間無法清理，重新開啟後補清理。需要長期保存請匯出備份。', parent);
        element('p', '目前確認單人地圖的戰鬥與掉寶，以及來源為本角色的經驗。組隊／歸屬未確認事件不收錄；經驗與掉寶缺少唯一 ID，斷線時同毫秒的相同事件可能無法完整區分。', parent);
        const controls = element('div', null, parent);
        controls.className = 'toolbar';
        function input(tag, label, type) {
            const wrapper = element('label', label + ' ', controls);
            const node = element(tag, null, wrapper);
            node.setAttribute('aria-label', label);
            if (type) node.type = type;
            return node;
        }
        ui.owner = input('select', '日誌角色');
        ui.type = input('select', '日誌類型');
        for (const [value, label] of [['', '全部'], ['battle', '戰鬥'], ['experience', '經驗'], ['loot', '掉寶']]) {
            const option = element('option', label, ui.type);
            option.value = value;
        }
        function button(label, callback, requiresOwner = true) {
            const node = element('button', label, controls);
            node.type = 'button';
            node.onclick = callback;
            node.requiresOwner = requiresOwner;
            ui.actions.push(node);
            return node;
        }
        const apply = () => refreshPersonalLogs();
        ui.owner.onchange = apply;
        ui.type.onchange = apply;
        button('重新整理日誌', apply, false);
        for (const [format, label] of [['json', '匯出日誌 JSON'], ['csv', '匯出日誌 CSV']]) {
            button(label, () => personalLogUIAction(format));
        }
        button('清理所選日誌', () => personalLogUIAction('clear'));
        ui.previous = button('上一頁', () => {
            if (ui.busy || !ui.back.length) return;
            ui.before = ui.back.pop();
            return refreshPersonalLogs(false);
        });
        ui.nextButton = button('下一頁', () => {
            if (ui.busy || !ui.next) return;
            ui.back.push(ui.before);
            ui.before = ui.next;
            return refreshPersonalLogs(false);
        });
        ui.status = element('p', '開啟個人日誌後載入', parent);
        ui.status.setAttribute('aria-label', '日誌狀態');
        ui.status.setAttribute('role', 'status');
        const wrapper = element('div', null, parent);
        wrapper.className = 'table-wrap';
        const table = element('table', null, wrapper);
        const heading = element('tr', null, element('thead', null, table));
        for (const label of ['時間', '類型', '內容']) element('th', label, heading);
        ui.body = element('tbody', null, table);
        ui.body.setAttribute('aria-label', '個人日誌內容');
        personalLogUIBusy(false);
    }

    async function refreshPersonalLogs(reset = true) {
        const ui = personalLogUI;
        if (!ui) return;
        const request = ++ui.request;
        personalLogUIBusy(true);
        if (reset) { ui.before = null; ui.back = []; }
        try {
            const owners = await personalLogOwners();
            if (request !== ui.request) return;
            const selected = ui.owner.value || activeCharacterId;
            ui.owners = owners;
            ui.owner.replaceChildren();
            for (const owner of owners) {
                const option = element('option', personalLogOwnerName(owner), ui.owner);
                option.value = owner.id;
            }
            ui.owner.value = owners.some(owner => owner.id === selected) ? selected : (owners[0]?.id || '');
            if (!ui.owner.value) {
                ui.body.replaceChildren();
                ui.next = null;
                ui.status.textContent = personalLogStatus + '；等待正常遊戲回應確認角色';
                return;
            }
            const filter = personalLogSelection();
            if (ui.before && ui.before.at(-2) < personalLogCutoff()) { ui.before = null; ui.back = []; }
            const page = await queryPersonalLogs({ ...filter, before: ui.before });
            if (request !== ui.request) return;
            ui.body.replaceChildren();
            const labels = { battle: '戰鬥', experience: '經驗', loot: '掉寶' };
            for (const row of page.rows) {
                const tr = element('tr', null, ui.body);
                element('td', new Date(row.time).toLocaleString('zh-TW'), tr);
                element('td', labels[row.type], tr);
                element('td', row.type === 'experience' ? `${row.mobName}：+${fmt(row.xp)} EXP` : row.text, tr);
            }
            ui.next = page.next;
            ui.status.textContent = `${personalLogStatus}；第 ${ui.back.length + 1} 頁，本頁 ${page.rows.length} 筆`;
            ui.revision = personalLogRevision;
            ui.refreshedAt = Date.now();
        } catch (error) {
            if (request === ui.request) {
                ui.next = null;
                ui.body.replaceChildren();
                ui.status.textContent = '日誌讀取失敗：' + (error?.message || 'Unknown error');
            }
        } finally {
            if (request === ui.request) {
                ui.revision = personalLogRevision;
                ui.refreshedAt = Date.now();
                personalLogUIBusy(false);
            }
        }
    }

    function refreshPersonalLogsIfNeeded() {
        const ui = personalLogUI;
        if (bossOpen && featureView === 'logs' && ui && !ui.busy &&
            (ui.revision < 0 || (ui.revision !== personalLogRevision && Date.now() - ui.refreshedAt >= 5000))) {
            return refreshPersonalLogs(false);
        }
    }

    async function personalLogUIAction(action) {
        const ui = personalLogUI;
        if (ui.busy || !ui.owner.value) return;
        let filter;
        try { filter = personalLogSelection(); }
        catch (error) { ui.status.textContent = error.message; return; }
        if (action === 'clear') {
            const owner = ui.owners.find(owner => owner.id === filter.characterId);
            filter.to = Math.max(Date.now(), owner?.latestTime || 0);
            const type = { battle: '戰鬥', experience: '經驗', loot: '掉寶', '': '全部' }[filter.type];
            if (!confirm(`確定清理 ${personalLogOwnerName(owner)} 目前已保存的${type}日誌？\n` +
                '此操作無法復原，建議先匯出備份。')) return;
        }
        personalLogUIBusy(true);
        try {
            if (action === 'clear') {
                await clearPersonalLogs(filter);
                await refreshPersonalLogs();
            } else {
                const count = await exportPersonalLogs(filter, action);
                ui.status.textContent = `已匯出所選角色 ${count} 筆日誌`;
            }
        } catch (error) { ui.status.textContent = '日誌操作失敗：' + (error?.message || 'Unknown error'); }
        finally { personalLogUIBusy(false); }
    }

    function taipeiDay(time) {
        return Math.floor((time + 8 * HOUR_MS) / (24 * HOUR_MS));
    }

    function observeKnowledge(data, sequence) {
        const id = characterId(data?.character) ?? characterId({ id: data?.characterId });
        if (!activeCharacterId || id !== activeCharacterId || !Number.isSafeInteger(sequence) ||
            sequence < acceptedSequence || !positive(data?.serverTime) ||
            (knowledgeSnapshot && (sequence <= knowledgeSnapshot.sequence ||
                data.serverTime < knowledgeSnapshot.serverTime))) return;
        const clock = syncClocks.get(id);
        if (finite(clock) && data.serverTime < clock) return;
        const k = data.knowledge;
        if (!k || k.ready !== true || k.resetTimezone !== 'Asia/Taipei' ||
            !Number.isInteger(k.remaining) || k.remaining < 0 || k.remaining > 1) return;
        const r = k.round;
        const completed = k.remaining === 0 && r?.done === true && r.index === 5;
        const unfinished = r?.done === false && Number.isInteger(r.index) && r.index >= 0 && r.index < 5;
        if (k.remaining === 0 && !completed && !unfinished) return;
        knowledgeSnapshot = { sequence, serverTime: data.serverTime, receivedAt: Date.now(), completed };
        renderKnowledgeReminder();
    }

    function knowledgeReminderState() {
        if (!knowledgeSnapshot || !activeCharacterId) return null;
        const time = knowledgeSnapshot.serverTime + Math.max(0, Date.now() - knowledgeSnapshot.receivedAt);
        const hour = Math.floor(((time + 8 * HOUR_MS) % (24 * HOUR_MS)) / HOUR_MS);
        return { pending: !knowledgeSnapshot.completed || taipeiDay(time) > taipeiDay(knowledgeSnapshot.serverTime),
            cycle: hour >= 23 ? '3s' : hour >= 22 ? '6s' : '24s',
            scale: hour >= 23 ? 3 : hour >= 22 ? 2.2 : 1 };
    }

    function restoreKnowledgeButton() {
        if (!knowledgeButton) return;
        knowledgeButton.classList.remove('mta-knowledge-reminder');
        knowledgeButton.classList.remove('mta-knowledge-urgent');
        knowledgeButton.classList.remove('mta-knowledge-enlarged');
        knowledgeButton.style.removeProperty('--mta-knowledge-cycle');
        knowledgeButton.style.removeProperty('--mta-knowledge-scale');
        if (knowledgeButton.title === '今日知識王尚未完成，請完成五題') knowledgeButton.title = knowledgeOriginalTitle;
        knowledgeButton = null;
    }

    function renderKnowledgeReminder() {
        const state = knowledgeReminderState();
        const button = document.getElementById?.('socialQuick');
        if (knowledgeButton && (button !== knowledgeButton || !state?.pending)) restoreKnowledgeButton();
        if (!button || !state?.pending) return;
        if (!knowledgeStyle && document.head) {
            knowledgeStyle = document.createElement('style');
            knowledgeStyle.id = 'mta-knowledge-style';
            knowledgeStyle.textContent = `
                #socialQuick.mta-knowledge-reminder {
                    color: #fff !important;
                    animation: mta-knowledge-colors var(--mta-knowledge-cycle, 24s) linear infinite !important;
                }
                #socialQuick.mta-knowledge-urgent {
                    animation: mta-knowledge-urgent 3s steps(1, end) infinite !important;
                }
                #socialQuick.mta-knowledge-enlarged {
                    zoom: var(--mta-knowledge-scale) !important;
                    grid-row: 2 !important;
                    grid-column: 1 / -1 !important;
                    justify-self: start !important;
                    box-sizing: border-box !important;
                    min-inline-size: 0 !important;
                    max-inline-size: 100% !important;
                    white-space: normal !important;
                    overflow-wrap: anywhere !important;
                }
                @keyframes mta-knowledge-urgent {
                    0%, 100% { background-color: #b95700; border-color: #ffba59; box-shadow: 0 0 0 2px #ffba59, 0 0 20px #ffad42; }
                    16.67% { background-color: #482600; border-color: #98602d; box-shadow: 0 0 2px #98602d; }
                    33.33% { background-color: #bd3155; border-color: #ff8eae; box-shadow: 0 0 0 2px #ff8eae, 0 0 20px #ff7096; }
                    50% { background-color: #491525; border-color: #91465e; box-shadow: 0 0 2px #91465e; }
                    66.67% { background-color: #8050b7; border-color: #cca4ff; box-shadow: 0 0 0 2px #cca4ff, 0 0 20px #bc8aff; }
                    83.33% { background-color: #2d1b45; border-color: #745290; box-shadow: 0 0 2px #745290; }
                }
                @keyframes mta-knowledge-colors {
                    0%, 100% { background-color: #984500; box-shadow: 0 0 3px #ffad42; }
                    16.67% { background-color: #b95700; box-shadow: 0 0 12px #ffad42; }
                    33.33% { background-color: #a12b48; box-shadow: 0 0 3px #ff7096; }
                    50% { background-color: #bd3155; box-shadow: 0 0 12px #ff7096; }
                    66.67% { background-color: #663b9c; box-shadow: 0 0 3px #bc8aff; }
                    83.33% { background-color: #8050b7; box-shadow: 0 0 12px #bc8aff; }
                }
                @media (prefers-reduced-motion: reduce) {
                    #socialQuick.mta-knowledge-reminder {
                        animation: none !important; background-color: #984500 !important;
                        box-shadow: 0 0 0 3px #ffad42 !important;
                    }
                }`;
            document.head.append(knowledgeStyle);
        }
        if (knowledgeButton !== button) {
            knowledgeButton = button;
            knowledgeOriginalTitle = button.title;
        }
        button.title = '今日知識王尚未完成，請完成五題';
        button.style.setProperty('--mta-knowledge-cycle', state.cycle);
        button.classList.add('mta-knowledge-reminder');
        if (state.scale > 1) {
            button.style.setProperty('--mta-knowledge-scale', String(state.scale));
            button.classList.add('mta-knowledge-enlarged');
        } else {
            button.classList.remove('mta-knowledge-enlarged');
            button.style.removeProperty('--mta-knowledge-scale');
        }
        if (state.cycle === '3s') button.classList.add('mta-knowledge-urgent');
        else button.classList.remove('mta-knowledge-urgent');
    }

    const ITEM_CORE_FIELDS = ['inventory', 'inventoryStacks', 'equipmentBag', 'cashBag',
        'warehouse', 'warehouseGear', 'warehouseCash'];
    const ITEM_FIELDS = [...ITEM_CORE_FIELDS, 'gear', 'cashEquipped', 'cashOwned', 'cashOwnedLocks'];
    const itemSnapshots = new Map();
    const itemSequences = new Map();
    const itemDirty = new Set();
    const itemSessionChecks = new Map();
    let itemDatabasePromise = null;
    let itemSnapshotQueue = Promise.resolve();

    const itemCopy = value => JSON.parse(JSON.stringify(value));
    const itemObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
    const itemOwn = (value, key) => Object.prototype.hasOwnProperty.call(value, key);

    function validItemTree(value, depth = 0) {
        if (depth > 30) return false;
        if (value === null || typeof value === 'string' || typeof value === 'boolean') return true;
        if (typeof value === 'number') return finite(value);
        if (typeof value !== 'object') return false;
        return Object.entries(value).every(([key, child]) =>
            !['__proto__', 'constructor', 'prototype'].includes(key) && validItemTree(child, depth + 1));
    }

    function validItemField(key, value) {
        if (!validItemTree(value)) return false;
        const quantity = n => Number.isSafeInteger(n) && n >= 0;
        const identity = id => (typeof id === 'string' && id.length > 0) ||
            (Number.isSafeInteger(id) && id >= 0);
        const gear = g => itemObject(g) && typeof g.uid === 'string' && !!g.uid &&
            Number.isSafeInteger(g.itemId) && g.itemId > 0 && itemObject(g.stats) &&
            Object.values(g.stats).every(finite);
        if (['inventory', 'warehouse'].includes(key)) {
            return itemObject(value) && Object.values(value).every(quantity);
        }
        if (['equipmentBag', 'warehouseGear', 'inventoryStacks', 'cashBag', 'warehouseCash'].includes(key)) {
            if (!Array.isArray(value)) return false;
            const uids = new Set();
            return value.every(row => {
                if (!itemObject(row) || typeof row.uid !== 'string' || !row.uid || uids.has(row.uid)) return false;
                uids.add(row.uid);
                if (['equipmentBag', 'warehouseGear'].includes(key)) return gear(row);
                if (typeof row.key !== 'string' || !row.key) return false;
                return key !== 'inventoryStacks' || (quantity(row.qty) && row.qty > 0);
            });
        }
        if (key === 'gear') return itemObject(value) && Object.values(value).every(g => g === null || gear(g));
        if (key === 'cashOwned') return Array.isArray(value) && value.every(identity);
        if (key === 'cashOwnedLocks') return itemObject(value) && Object.values(value).every(v => typeof v === 'boolean');
        return key === 'cashEquipped' && itemObject(value) && Object.values(value).every(v => v === null || identity(v));
    }

    function emptyItemSnapshot(id) {
        return { schemaVersion: 1, characterId: id,
            fields: Object.fromEntries(ITEM_FIELDS.map(key => [key, { status: 'unknown', observedServerTime: -1 }])),
            persistence: { state: 'memory' } };
    }

    function itemPacketIdentity(data, sequence) {
        const c = data?.character;
        if (!itemObject(c) || !['string', 'number'].includes(typeof c.id) ||
            (typeof c.id === 'number' && !Number.isSafeInteger(c.id)) || characterId(c) === null ||
            !Number.isSafeInteger(data.serverTime) || data.serverTime < 0 ||
            !Number.isSafeInteger(sequence) || sequence < 0) return null;
        const id = characterId(c);
        if (data.viewDelta?.characterId != null && String(data.viewDelta.characterId) !== id) return null;
        return id;
    }

    function mergeItemPacket(snapshot, data) {
        const next = itemCopy(snapshot);
        const time = data.serverTime;
        const supported = data.viewDelta?.version === 1;
        const omitted = Array.isArray(data.viewDelta?.omitted) ? data.viewDelta.omitted : [];
        for (const key of ITEM_FIELDS) {
            const old = next.fields[key];
            if (time < old.observedServerTime) continue;
            const source = ['cashOwned', 'cashOwnedLocks'].includes(key) ? data : data.character;
            const present = itemOwn(source, key);
            const token = supported && typeof data.viewDelta?.parts?.[key] === 'string' &&
                data.viewDelta.parts[key] ? data.viewDelta.parts[key] : null;
            const field = { ...old, observedServerTime: time };
            if (present && (omitted.includes(key) || !validItemField(key, source[key]))) {
                field.status = 'invalid';
            } else if (present) {
                const value = source[key];
                const conflict = time === old.observedServerTime && itemOwn(old, 'value') &&
                    (JSON.stringify(old.value) !== JSON.stringify(value) ||
                        (token && old.token && token !== old.token));
                if (conflict || (time === old.observedServerTime && ['invalid', 'stale'].includes(old.status))) {
                    field.status = 'stale';
                } else {
                    const unchanged = itemOwn(old, 'value') && token === old.token &&
                        JSON.stringify(old.value) === JSON.stringify(value);
                    Object.assign(field, { value: itemCopy(value), token,
                        valueServerTime: unchanged ? old.valueServerTime : time,
                        verifiedServerTime: time, status: 'confirmed' });
                }
            } else if (itemOwn(old, 'value')) {
                const matches = omitted.includes(key) && token && token === old.token;
                field.status = matches && !(time === old.observedServerTime && old.status !== 'confirmed') ?
                    'confirmed' : 'stale';
                if (field.status === 'confirmed') field.verifiedServerTime = time;
            }
            next.fields[key] = field;
        }
        return next;
    }

    function openItemDatabase() {
        if (itemDatabasePromise) return itemDatabasePromise;
        itemDatabasePromise = new Promise((resolve, reject) => {
            let failed = false;
            const request = indexedDB.open('maple-item-snapshots', 1);
            request.onupgradeneeded = () => {
                for (const name of ['snapshots', 'checks']) {
                    if (!request.result.objectStoreNames.contains(name)) {
                        request.result.createObjectStore(name, { keyPath: 'characterId' });
                    }
                }
            };
            request.onsuccess = () => {
                const db = request.result;
                if (failed) { db.close(); return; }
                db.onversionchange = () => { db.close(); itemDatabasePromise = null; };
                resolve(db);
            };
            request.onerror = () => reject(request.error || Error('Item storage unavailable'));
            request.onblocked = () => { failed = true; reject(Error('Item storage blocked')); };
        }).catch(error => { itemDatabasePromise = null; throw error; });
        return itemDatabasePromise;
    }

    function itemStoredParts(snapshot) {
        const contents = { schemaVersion: 1, characterId: snapshot.characterId, fields: {} };
        const checks = { characterId: snapshot.characterId, fields: {} };
        for (const key of ITEM_FIELDS) {
            const { observedServerTime, verifiedServerTime, ...field } = snapshot.fields[key];
            contents.fields[key] = field;
            checks.fields[key] = { observedServerTime, ...(verifiedServerTime == null ? {} : { verifiedServerTime }) };
        }
        return { contents, checks };
    }

    function itemRestore(id, contents, checks) {
        const result = emptyItemSnapshot(id);
        if (contents?.schemaVersion !== 1 || contents.characterId !== id || !itemObject(contents.fields)) return result;
        for (const key of ITEM_FIELDS) {
            const field = contents.fields[key], clock = checks?.characterId === id ? checks.fields?.[key] : null;
            if (!itemObject(field)) continue;
            if (itemOwn(field, 'value') && (!validItemField(key, field.value) ||
                !Number.isSafeInteger(field.valueServerTime) || field.valueServerTime < 0)) continue;
            result.fields[key] = { ...itemCopy(field), observedServerTime:
                Number.isSafeInteger(clock?.observedServerTime) ? clock.observedServerTime : field.valueServerTime ?? -1 };
            if (Number.isSafeInteger(clock?.verifiedServerTime)) result.fields[key].verifiedServerTime = clock.verifiedServerTime;
        }
        result.persistence = { state: 'saved' };
        return result;
    }

    function itemStorageTransaction(db, id, mode, transform) {
        return new Promise((resolve, reject) => {
            const tx = db.transaction(['snapshots', 'checks'], mode);
            let contents, checks, completed = 0, result, failure;
            tx.oncomplete = () => resolve(result);
            tx.onabort = () => reject(failure || tx.error || Error('Item save interrupted'));
            tx.onerror = () => { failure ||= tx.error; };
            const loaded = () => {
                if (++completed !== 2) return;
                try {
                    const old = itemRestore(id, contents, checks);
                    result = transform ? transform(old) : old;
                    if (mode === 'readwrite') {
                        const parts = itemStoredParts(result);
                        if (JSON.stringify(parts.contents) !== JSON.stringify(contents)) tx.objectStore('snapshots').put(parts.contents);
                        if (JSON.stringify(parts.checks) !== JSON.stringify(checks)) tx.objectStore('checks').put(parts.checks);
                    }
                } catch (error) { failure = error; tx.abort(); }
            };
            const a = tx.objectStore('snapshots').get(id);
            const b = tx.objectStore('checks').get(id);
            a.onsuccess = () => { contents = a.result; loaded(); };
            b.onsuccess = () => { checks = b.result; loaded(); };
        });
    }

    function mergeUnsavedItems(disk, memory) {
        if (!memory) return disk;
        const result = itemCopy(disk);
        for (const key of ITEM_FIELDS) {
            const a = result.fields[key], b = memory.fields[key];
            if (b.observedServerTime > a.observedServerTime) {
                if (itemOwn(a, 'value') && (!itemOwn(b, 'value') || b.valueServerTime < a.valueServerTime)) {
                    result.fields[key] = { ...a, observedServerTime: b.observedServerTime,
                        status: b.status === 'invalid' ? 'invalid' : 'stale' };
                } else result.fields[key] = itemCopy(b);
            }
            else if (b.observedServerTime === a.observedServerTime && itemOwn(b, 'value')) {
                if (!itemOwn(a, 'value')) result.fields[key] = itemCopy(b);
                else if (JSON.stringify(a.value) !== JSON.stringify(b.value) || a.token !== b.token) a.status = 'stale';
                else if (b.status !== 'confirmed') a.status = b.status;
            }
        }
        return result;
    }

    function confirmItemSession(id, snapshot, packet) {
        const checks = itemSessionChecks.get(id) || new Map();
        for (const key of ITEM_FIELDS) {
            const field = snapshot.fields[key];
            if (field.status === 'confirmed' && field.verifiedServerTime === packet.serverTime) {
                checks.set(key, { time: field.verifiedServerTime, valueTime: field.valueServerTime, token: field.token });
            }
        }
        itemSessionChecks.set(id, checks);
    }

    function observeItemSnapshot(data, sequence) {
        const id = itemPacketIdentity(data, sequence);
        if (!id || sequence <= (itemSequences.get(id) ?? -1)) return Promise.resolve();
        itemSequences.set(id, sequence);
        const packet = { serverTime: data.serverTime, character: { id },
            viewDelta: data.viewDelta ? itemCopy(data.viewDelta) : undefined };
        // Keep only item data, validating before cloning can normalize invalid numbers.
        for (const key of ITEM_FIELDS) {
            const source = ['cashOwned', 'cashOwnedLocks'].includes(key) ? data : data.character;
            if (itemOwn(source, key)) {
                (['cashOwned', 'cashOwnedLocks'].includes(key) ? packet : packet.character)[key] =
                    validItemField(key, source[key]) ? itemCopy(source[key]) : null;
            }
        }
        const work = async () => {
            let next;
            try {
                const db = await openItemDatabase();
                next = await itemStorageTransaction(db, id, 'readwrite', disk => {
                    const baseline = itemDirty.has(id) ? mergeUnsavedItems(disk, itemSnapshots.get(id)) : disk;
                    next = mergeItemPacket(baseline, packet);
                    return next;
                });
                next.persistence = { state: 'saved' };
                itemDirty.delete(id);
            } catch {
                next ||= mergeItemPacket(itemSnapshots.get(id) || emptyItemSnapshot(id), packet);
                next.persistence = { state: 'error', error: 'Item data is only available in this tab' };
                itemDirty.add(id);
            }
            confirmItemSession(id, next, packet);
            itemSnapshots.set(id, next);
            publishItemOwnershipView(id, next);
        };
        itemSnapshotQueue = itemSnapshotQueue.then(work);
        return itemSnapshotQueue;
    }

    function readItemSnapshot(id) {
        const work = async () => {
            if (typeof id !== 'string' || !id) return null;
            if (!itemDirty.has(id)) {
                try {
                    const db = await openItemDatabase();
                    const loaded = await itemStorageTransaction(db, id, 'readonly');
                    itemSnapshots.set(id, loaded);
                } catch {
                    const memory = itemSnapshots.get(id) || emptyItemSnapshot(id);
                    memory.persistence = { state: 'error', error: 'Item storage unavailable' };
                    itemSnapshots.set(id, memory);
                }
            }
            return itemSnapshotView(itemSnapshots.get(id) || emptyItemSnapshot(id));
        };
        const result = itemSnapshotQueue.then(work);
        itemSnapshotQueue = result.then(() => {});
        return result;
    }

    function invalidateItemSession(id, sequence) {
        itemSnapshotQueue = itemSnapshotQueue.then(() => {
            for (const owner of id ? [id] : itemSessionChecks.keys()) {
                if (sequence >= (itemSequences.get(owner) ?? -1)) {
                    itemSessionChecks.delete(owner);
                    publishItemOwnershipView(owner, itemSnapshots.get(owner));
                }
            }
        });
    }

    function itemSnapshotView(snapshot) {
        const result = itemCopy(snapshot);
        const checks = itemSessionChecks.get(result.characterId);
        for (const key of ITEM_FIELDS) {
            const field = result.fields[key], check = checks?.get(key);
            if (field.status === 'confirmed' && (!check || check.time < field.verifiedServerTime ||
                check.valueTime !== field.valueServerTime || check.token !== field.token)) field.status = 'stale';
        }
        result.complete = ITEM_CORE_FIELDS.every(key => result.fields[key].status === 'confirmed');
        return result;
    }

    function itemOwnershipCounts(snapshot, target) {
        const known = target && ((target.kind === 'gear' && Number.isSafeInteger(target.itemId) && target.itemId > 0) ||
            (['item', 'cash'].includes(target.kind) && typeof target.key === 'string' && !!target.key));
        const unknown = () => ({ qty: null, status: 'unknown' });
        if (!known) return { bag: unknown(), warehouse: unknown(), symbol: '？', text: '無法確認物品' };
        const names = target.kind === 'item' ? ['inventory', 'warehouse'] :
            target.kind === 'gear' ? ['equipmentBag', 'warehouseGear'] : ['cashBag', 'warehouseCash'];
        const side = key => {
            const field = snapshot?.fields?.[key];
            if (!field || !itemOwn(field, 'value')) return { qty: null, status: field?.status || 'unknown' };
            const qty = target.kind === 'item' ? (field.value[target.key] ?? 0) :
                field.value.filter(row => target.kind === 'gear' ? row.itemId === target.itemId : row.key === target.key).length;
            return { qty, status: field.status };
        };
        const bag = side(names[0]), warehouse = side(names[1]);
        const legacyCash = target.kind === 'cash' && (snapshot?.fields?.cashOwned?.status !== 'confirmed' ||
            snapshot.fields.cashOwned.value?.length !== 0);
        if (legacyCash && bag.status === 'confirmed') bag.status = 'stale';
        const label = (name, value) => value.qty === null ? `${name}：${value.status === 'invalid' ? '資料異常' : '待同步'}` :
            `${name} ×${value.qty}${value.status === 'confirmed' ? '' :
                value.status === 'invalid' ? '（資料異常／待確認）' : '（待確認）'}`;
        const unsaved = snapshot?.persistence?.state !== 'saved';
        const symbol = warehouse.status === 'confirmed' && warehouse.qty !== null && !unsaved ?
            (warehouse.qty > 0 ? '倉' : '－') : '？';
        const text = `${label('背包', bag)}｜${label('倉庫', warehouse)}` +
            (target.kind === 'gear' ? '｜同型裝備，不區分能力' : '') +
            (legacyCash ? '｜點裝資料待確認' : '') + (unsaved ? '｜尚未保存' : '');
        return { bag, warehouse, symbol, text };
    }

    const ITEM_OWNERSHIP_SETTING_KEY = 'maple-item-ownership-enabled-v1';

    function itemOwnershipEnabled() {
        try { return JSON.parse(localStorage.getItem(ITEM_OWNERSHIP_SETTING_KEY) || 'true') !== false; }
        catch { return true; }
    }

    function setItemOwnershipEnabled(enabled) {
        if (typeof enabled !== 'boolean') throw Error('倉庫標記設定必須為開啟或關閉。');
        try { localStorage.setItem(ITEM_OWNERSHIP_SETTING_KEY, JSON.stringify(enabled)); }
        catch { throw Error('無法保存倉庫標記設定，請確認瀏覽器允許本機儲存後重試。'); }
        mountItemOwnershipLabels();
    }

    const itemOwnershipCss = `
        #bagGrid .bag-slot { position: relative; }
        [data-maple-ownership] { position: absolute; inset: 0; pointer-events: none; }
        [data-maple-ownership][hidden] { display: none !important; }
        [data-maple-ownership-badge] { position: absolute; left: 2px; bottom: 2px;
            width: 14px; height: 14px; box-sizing: border-box; display: grid; place-items: center;
            border: 1px solid #548575; border-radius: 4px; background: #edf8ee; color: #175238;
            font: 700 11px/1 sans-serif; text-shadow: none; z-index: 2; pointer-events: none; }
        .mta-ownership-description { position: absolute; width: 1px; height: 1px; overflow: hidden;
            clip-path: inset(50%); white-space: nowrap; pointer-events: none; }
        #bagGrid .bag-slot:hover .mta-ownership-description,
        #bagGrid .bag-slot:focus-visible .mta-ownership-description { width: max-content; max-width: 260px;
            height: auto; clip-path: none; white-space: normal; left: 0; top: 100%; padding: 5px 7px;
            border-radius: 4px; background: #25332f; color: #fff; font: 12px/1.4 sans-serif; z-index: 20; }
    `;
    const itemOwnershipSlots = new Map();
    let itemOwnershipOwner = null;
    let itemOwnershipView = null;
    let itemOwnershipRevision = 0;
    let itemOwnershipLoadingFor = null;
    let itemOwnershipLoad = Promise.resolve();
    let itemOwnershipLabelId = 0;

    function resetItemOwnershipView() {
        itemOwnershipOwner = activeCharacterId;
        itemOwnershipView = null;
        itemOwnershipLoadingFor = null;
        itemOwnershipRevision++;
        try { mountItemOwnershipLabels(); } catch {}
    }

    function publishItemOwnershipView(id, snapshot) {
        if (id !== activeCharacterId || !snapshot) return;
        itemOwnershipRevision++;
        itemOwnershipOwner = id;
        itemOwnershipView = itemSnapshotView(snapshot);
        try { mountItemOwnershipLabels(); } catch {}
    }

    function loadItemOwnershipView() {
        const id = activeCharacterId, revision = itemOwnershipRevision;
        if (!id || itemOwnershipView || itemOwnershipLoadingFor === revision) return;
        itemOwnershipLoadingFor = revision;
        itemOwnershipLoad = readItemSnapshot(id).then(snapshot => {
            if (activeCharacterId !== id || itemOwnershipRevision !== revision) return;
            itemOwnershipView = snapshot;
            mountItemOwnershipLabels();
        }).catch(() => {});
    }

    function identifyOwnershipTarget(slot, snapshot) {
        const attr = name => slot.getAttribute?.(name);
        const uid = attr('data-bag-uid');
        const itemKey = attr('data-bag-item');
        if (itemKey) return { kind: 'item', key: itemKey };
        if (attr('data-bag-gear')) {
            const gear = snapshot?.fields?.equipmentBag?.value?.find(row => row.uid === uid);
            return gear ? { kind: 'gear', itemId: gear.itemId } : null;
        }
        if (attr('data-bag-cash')) {
            const cash = snapshot?.fields?.cashBag?.value?.find(row => row.uid === uid);
            return cash ? { kind: 'cash', key: cash.key } : null;
        }
        return null;
    }

    const ITEM_FILTER_PREFIX = 'maple-item-filter-v1:';
    const ITEM_FILTER_MAX_BYTES = 1048576;
    const itemFilterSlots = new Map();
    let itemFilterPanelRevision = 0;

    function normalizeItemFilterNames(names) {
        if (!Array.isArray(names) || names.length > 1000 || names.some(name =>
            typeof name !== 'string' || !name.trim() || name.trim().length > 200 || /[\u0000-\u001f\u007f]/.test(name))) {
            throw Error('清單格式無效：最多 1000 個名稱，每個名稱限 200 字且不可包含控制字元。');
        }
        return [...new Set(names.map(name => name.trim()))];
    }

    function itemFilterNames() {
        if (!activeCharacterId) return [];
        try {
            const raw = localStorage.getItem(ITEM_FILTER_PREFIX + activeCharacterId);
            if (raw && raw.length > ITEM_FILTER_MAX_BYTES) throw Error('Invalid list');
            return normalizeItemFilterNames(raw === null ? [] : JSON.parse(raw));
        } catch { throw Error('無法讀取此角色的篩選清單，請確認本機儲存或以有效備份取代。'); }
    }

    function requireItemFilterOwner(expectedCharacterId) {
        if (!activeCharacterId || expectedCharacterId !== activeCharacterId) throw Error('角色已變更，請重新開啟物品篩選清單。');
    }

    function saveItemFilterNames(names, expectedCharacterId) {
        requireItemFilterOwner(expectedCharacterId);
        const normalized = normalizeItemFilterNames(names);
        try { localStorage.setItem(ITEM_FILTER_PREFIX + activeCharacterId, JSON.stringify(normalized)); }
        catch { throw Error('無法保存篩選清單，請確認瀏覽器允許本機儲存後重試。'); }
        mountItemFilterLabels();
    }

    function addItemFilterName(name, expectedCharacterId) {
        requireItemFilterOwner(expectedCharacterId);
        const normalized = normalizeItemFilterNames([name])[0], names = itemFilterNames();
        if (names.includes(normalized)) return false;
        saveItemFilterNames([...names, normalized], expectedCharacterId);
        return true;
    }

    function removeItemFilterName(name, expectedCharacterId) {
        requireItemFilterOwner(expectedCharacterId);
        const names = itemFilterNames();
        if (!names.includes(name)) return false;
        saveItemFilterNames(names.filter(value => value !== name), expectedCharacterId);
        return true;
    }

    function parseItemFilter(text) {
        if (typeof text !== 'string' || text.length > ITEM_FILTER_MAX_BYTES) throw Error('匯入檔案不可超過 1 MiB。');
        let value;
        try { value = JSON.parse(text); } catch { throw Error('無法解析 JSON 檔案。'); }
        if (!value || value.format !== 'maple-item-filter' || value.version !== 1) throw Error('不支援此清單格式或版本。');
        return normalizeItemFilterNames(value.names);
    }

    function importItemFilter(text, mode, expectedCharacterId) {
        requireItemFilterOwner(expectedCharacterId);
        if (!['merge', 'replace'].includes(mode)) throw Error('請選擇合併或取代。');
        const names = parseItemFilter(text);
        saveItemFilterNames(mode === 'merge' ? [...new Set([...itemFilterNames(), ...names])] : names, expectedCharacterId);
    }

    function exportItemFilter(expectedCharacterId) {
        requireItemFilterOwner(expectedCharacterId);
        const content = { format: 'maple-item-filter', version: 1, names: itemFilterNames() };
        const url = URL.createObjectURL(new Blob([JSON.stringify(content, null, 2)], { type: 'application/json' }));
        const link = element('a', null, document.body);
        link.href = url; link.download = 'maple-item-filter.json';
        try { link.click(); } finally { link.remove(); URL.revokeObjectURL(url); }
    }

    const itemFilterPanelCss = `
        .panel[data-view="filter"] .heading { gap: 6px; flex-wrap: wrap; }
        .filter-panel { display: flex; flex-direction: column; gap: 10px;
            height: min(520px, calc(100dvh - 88px)); overflow: hidden; }
        .filter-panel p { margin: 0; }
        .filter-panel .filter-hint { color: #b9c9dc; font-size: 12px; }
        .filter-panel .filter-status:empty { display: none; }
        .filter-top { display: grid; gap: 8px; flex: 0 0 auto; }
        .filter-add { display: flex; gap: 8px; align-items: end; }
        .filter-add label { flex: 1; display: grid; gap: 4px; }
        .filter-add button { flex: 0 0 auto; }
        .filter-panel input { width: 100%; min-width: 0; }
        .filter-count { color: #b9c9dc; font-size: 12px; }
        .filter-list { flex: 1 1 260px; min-height: 64px; max-height: 280px; overflow: auto;
            overscroll-behavior: contain; scrollbar-gutter: stable; border: 1px solid #344d63;
            border-radius: 7px; background: #131f2c; }
        .filter-row { display: flex; align-items: center; gap: 10px; padding: 7px 9px;
            border-bottom: 1px solid #2b3d4e; }
        .filter-row:last-child { border-bottom: 0; }
        .filter-name { flex: 1; min-width: 0; overflow-wrap: anywhere; }
        .filter-row button { flex: 0 0 auto; font-size: 12px; }
        .filter-empty { padding: 18px 10px; color: #b9c9dc; text-align: center; }
        .filter-transfer { display: flex; flex-direction: column; flex: 0 1 auto; min-height: 38px;
            overflow: hidden; margin-top: auto;
            border-top: 1px solid #344d63; padding-top: 10px; }
        .filter-transfer-actions { display: flex; gap: 8px; flex: 0 0 auto; }
        .filter-transfer-actions button { flex: 1; min-width: 0; }
        .filter-import { display: grid; flex: 0 1 auto; min-height: 0; gap: 8px; padding-top: 10px; overflow: auto;
            max-height: min(30dvh, 190px); overscroll-behavior: contain; }
        .filter-import label { display: grid; gap: 4px; }
        .filter-import p { color: #b9c9dc; font-size: 12px; overflow-wrap: anywhere; }
        .filter-import-actions { display: flex; flex-wrap: wrap; gap: 8px; }
        @media (max-height: 600px) {
            .filter-panel { gap: 6px; padding: 10px; }
            .filter-top { gap: 5px; }
            .filter-hint { display: none; }
            .filter-panel input, .filter-panel button { padding: 4px; }
            .filter-transfer { padding-top: 6px; }
        }
    `;

    function mountItemFilterPanel(container) {
        const owner = activeCharacterId, revision = ++itemFilterPanelRevision;
        container.className = 'logs filter-panel';
        container.replaceChildren();
        const top = element('div', null, container); top.className = 'filter-top';
        const hint = element('p', '完全同名的物品顯示 ★，清單按角色保存。', top); hint.className = 'filter-hint';
        const status = element('p', null, top); status.className = 'filter-status'; status.setAttribute('role', 'status');
        const addRow = element('div', null, top); addRow.className = 'filter-add';
        const label = element('label', '新增物品名稱', addRow);
        const input = element('input', null, label); input.type = 'text'; input.setAttribute('type', 'text'); input.maxLength = 200;
        input.placeholder = '輸入完整名稱';
        input.title = '區分大小寫，忽略前後空白；裝備請輸入格子提示的完整名稱（含強化字樣）。';
        const add = element('button', '新增名稱', addRow); add.type = 'button';
        const search = element('input', null, top); search.type = 'search'; search.setAttribute('type', 'search');
        search.setAttribute('aria-label', '搜尋清單名稱'); search.placeholder = '搜尋清單名稱…'; search.maxLength = 200;
        const count = element('p', null, top); count.className = 'filter-count';
        count.setAttribute('aria-label', '清單筆數'); count.setAttribute('role', 'status');
        const list = element('div', null, container); list.className = 'filter-list';
        list.setAttribute('role', 'list'); list.setAttribute('aria-label', '物品篩選名稱'); list.setAttribute('tabindex', '0');
        const transfer = element('div', null, container); transfer.className = 'filter-transfer';
        const transferActions = element('div', null, transfer); transferActions.className = 'filter-transfer-actions';
        const download = element('button', '匯出清單 JSON', transferActions); download.type = 'button';
        const toggle = element('button', '匯入清單 JSON', transferActions); toggle.type = 'button';
        const imports = element('div', null, transfer); imports.className = 'filter-import'; imports.hidden = true;
        imports.id = `maple-item-filter-import-${revision}`;
        toggle.setAttribute('aria-controls', imports.id); toggle.setAttribute('aria-expanded', 'false');
        const fileLabel = element('label', '選擇 JSON 檔案（最多 1 MiB）', imports);
        const file = element('input', null, fileLabel); file.type = 'file'; file.setAttribute('type', 'file'); file.accept = '.json,application/json';
        const preview = element('p', '選取檔案後，先預覽再選擇合併或取代。', imports);
        const importActions = element('div', null, imports); importActions.className = 'filter-import-actions';
        const merge = element('button', '合併匯入', importActions), replace = element('button', '取代清單', importActions);
        merge.type = replace.type = 'button'; merge.disabled = replace.disabled = true;
        let staged = null, fileRevision = 0;
        const current = () => { requireItemFilterOwner(owner); if (revision !== itemFilterPanelRevision) throw Error('請重新開啟清單。'); };
        const run = action => {
            try { current(); action(); status.textContent = '已保存。'; render(); }
            catch (error) { status.textContent = error.message; }
        };
        const render = () => {
            list.replaceChildren();
            try {
                current();
                const names = itemFilterNames();
                const query = (search.value || '').trim().toLocaleLowerCase('zh-TW');
                const shown = names.filter(name => name.toLocaleLowerCase('zh-TW').includes(query));
                count.textContent = query ? `顯示 ${shown.length} / 共 ${names.length} 個名稱` : `共 ${names.length} 個名稱`;
                if (!shown.length) {
                    element('p', names.length ? '沒有符合的名稱，請調整搜尋。' : '尚未加入名稱，可在上方新增或匯入清單。', list).className = 'filter-empty';
                }
                for (const name of shown) {
                    const row = element('div', null, list); row.className = 'filter-row'; row.setAttribute('role', 'listitem');
                    element('span', name, row).className = 'filter-name';
                    const remove = element('button', '刪除', row); remove.type = 'button';
                    remove.setAttribute('aria-label', `刪除 ${name}`);
                    remove.onclick = () => run(() => removeItemFilterName(name, owner));
                }
            } catch (error) { count.textContent = ''; status.textContent = error.message; }
        };
        search.oninput = search.onsearch = () => { list.scrollTop = 0; render(); };
        toggle.onclick = () => {
            try {
                current(); imports.hidden = !imports.hidden;
                toggle.setAttribute('aria-expanded', String(!imports.hidden));
                layoutBossPopup();
            } catch (error) { status.textContent = error.message; }
        };
        add.onclick = () => run(() => {
            if (!addItemFilterName(input.value, owner)) throw Error('清單已有相同名稱。');
            input.value = '';
        });
        download.onclick = () => run(() => exportItemFilter(owner));
        file.onchange = async () => {
            const selected = file.files?.[0], request = ++fileRevision;
            staged = null; merge.disabled = replace.disabled = true; preview.textContent = '';
            try {
                current();
                if (!selected) return;
                if (selected.size > ITEM_FILTER_MAX_BYTES) throw Error('匯入檔案不可超過 1 MiB。');
                const text = await selected.text();
                current();
                if (request !== fileRevision) return;
                const names = parseItemFilter(text);
                staged = text;
                preview.textContent = `檔案包含 ${names.length} 個名稱：${names.slice(0, 10).join('、')}${names.length > 10 ? '…' : ''}。合併會保留現有名稱；取代會覆寫目前角色的整份清單。`;
                merge.disabled = replace.disabled = false;
                status.textContent = '';
            } catch (error) { if (request === fileRevision) status.textContent = error.message; }
        };
        for (const [button, mode] of [[merge, 'merge'], [replace, 'replace']]) {
            button.onclick = () => run(() => {
                if (staged === null) throw Error('請先選取有效的清單檔案。');
                importItemFilter(staged, mode, owner);
                staged = null; merge.disabled = replace.disabled = true; file.value = ''; preview.textContent = '';
            });
        }
        add.disabled = download.disabled = file.disabled = toggle.disabled = search.disabled = !owner;
        render();
    }

    function mountItemFilterLabels() {
        if (typeof document.querySelectorAll !== 'function') return;
        let names;
        try { names = new Set(itemFilterNames()); } catch { names = new Set(); }
        const slots = [...document.querySelectorAll('#bagGrid .bag-slot[data-bag-uid], #warehouseGrid .bag-slot[data-warehouse-uid]')]
            .filter(slot => activeCharacterId &&
                (slot.getAttribute?.('data-bag-uid') || slot.getAttribute?.('data-warehouse-uid')) &&
                !slot.classList?.contains('empty') && !slot.classList?.contains('worn') &&
                names.has((slot.getAttribute('title') || '').trim()));
        for (const [slot, record] of itemFilterSlots) {
            if (slots.includes(slot) && slot.isConnected && record.holder.parentElement === slot) continue;
            record.holder.remove();
            const ids = (slot.getAttribute('aria-describedby') || '').split(/\s+/).filter(id => id && id !== record.description.id).join(' ');
            if (ids) slot.setAttribute('aria-describedby', ids); else slot.removeAttribute('aria-describedby');
            itemFilterSlots.delete(slot);
        }
        if (!slots.length) return;
        if (document.head && !document.getElementById('maple-item-filter-style')) {
            const style = element('style', `
                #bagGrid .bag-slot, #warehouseGrid .bag-slot { position: relative; }
                [data-maple-filter] { position: absolute; inset: 0; pointer-events: none; }
                [data-maple-filter][hidden] { display: none !important; }
                [data-maple-filter-badge] { position: absolute; left: 2px; top: 2px; width: 14px; height: 14px;
                    display: grid; place-items: center; box-sizing: border-box; border: 1px solid #9a782d;
                    border-radius: 4px; background: #fff3c4; color: #775000; font: 700 11px/1 sans-serif;
                    text-shadow: none; z-index: 2; pointer-events: none; }
                .mta-filter-description { position: absolute; width: 1px; height: 1px; overflow: hidden;
                    clip-path: inset(50%); white-space: nowrap; pointer-events: none; }
            `); style.id = 'maple-item-filter-style'; document.head.append(style);
        }
        for (const slot of slots) {
            let record = itemFilterSlots.get(slot);
            if (!record) {
                const holder = element('span'); holder.dataset.mapleFilter = 'true';
                const badge = element('span', '★', holder); badge.dataset.mapleFilterBadge = 'true'; badge.setAttribute('aria-hidden', 'true');
                const description = element('span', '★ 已列入物品篩選清單', holder);
                description.id = `maple-filter-${++itemOwnershipLabelId}`; description.className = 'mta-filter-description';
                slot.append(holder);
                slot.setAttribute('aria-describedby', [slot.getAttribute('aria-describedby'), description.id].filter(Boolean).join(' '));
                record = { holder, badge, description }; itemFilterSlots.set(slot, record);
            }
            positionOwnershipBadge(slot, record, true);
        }
    }

    function positionOwnershipBadge(slot, record, filter = false) {
        if (slot.querySelector('.bag-check')) { record.holder.hidden = true; return; }
        record.holder.hidden = false;
        if (typeof slot.getBoundingClientRect !== 'function') return;
        const box = slot.getBoundingClientRect(), badgeBox = record.badge.getBoundingClientRect();
        if (!box.width || !box.height || !badgeBox.width) return;
        const marks = [...slot.querySelectorAll('.bag-count, .bag-plus, .bag-mark, [data-maple-ownership-badge], [data-maple-filter-badge]')]
            .filter(n => n !== record.badge && !n.parentElement?.hidden)
            .map(n => n.getBoundingClientRect()).filter(r => r.width && r.height);
        const scale = slot.offsetWidth ? box.width / slot.offsetWidth : 1;
        const w = badgeBox.width, h = badgeBox.height, inset = 2 * scale;
        const candidates = [
            { left: inset, top: box.height - h - inset },
            { left: box.width - w - inset, top: inset },
            { left: inset, top: inset },
            { left: box.width - w - inset, top: box.height - h - inset }
        ];
        if (filter) candidates.unshift(candidates.splice(2, 1)[0]);
        const free = candidates.find(p => !marks.some(r => box.left + p.left < r.right && box.left + p.left + w > r.left &&
            box.top + p.top < r.bottom && box.top + p.top + h > r.top));
        record.holder.hidden = !free;
        if (free) {
            const left = `${free.left / scale}px`, top = `${free.top / scale}px`;
            if (record.badge.style.left !== left) record.badge.style.left = left;
            if (record.badge.style.top !== top) record.badge.style.top = top;
            if (record.badge.style.bottom !== 'auto') record.badge.style.bottom = 'auto';
        }
    }

    function mountItemOwnershipLabels() {
        mountItemFilterLabels();
        if (typeof document.querySelectorAll !== 'function') return;
        const enabled = itemOwnershipEnabled();
        const slots = [...document.querySelectorAll('#bagGrid .bag-slot[data-bag-uid]')]
            .filter(n => enabled && n.getAttribute?.('data-bag-uid') && !n.classList?.contains('worn') && !n.classList?.contains('empty'));
        for (const [slot, record] of itemOwnershipSlots) {
            if (activeCharacterId && slots.includes(slot) && slot.isConnected && record.holder.parentElement === slot) continue;
            record.holder.remove();
            const ids = (slot.getAttribute('aria-describedby') || '').split(/\s+/).filter(id => id && id !== record.description.id).join(' ');
            if (ids) slot.setAttribute('aria-describedby', ids); else slot.removeAttribute('aria-describedby');
            itemOwnershipSlots.delete(slot);
        }
        if (!activeCharacterId || !slots.length) return;
        if (itemOwnershipOwner !== activeCharacterId) {
            itemOwnershipOwner = activeCharacterId; itemOwnershipView = null; itemOwnershipLoadingFor = null; itemOwnershipRevision++;
        }
        if (document.head && !document.getElementById?.('maple-item-ownership-style')) {
            const style = document.createElement('style'); style.id = 'maple-item-ownership-style';
            style.textContent = itemOwnershipCss; document.head.append(style);
        }
        const snapshot = itemOwnershipView;
        for (const slot of slots) {
            let record = itemOwnershipSlots.get(slot);
            if (!record) {
                const holder = document.createElement('span'); holder.dataset.mapleOwnership = 'true';
                const badge = document.createElement('span'); badge.dataset.mapleOwnershipBadge = 'true'; badge.setAttribute('aria-hidden', 'true');
                const description = document.createElement('span'); description.id = `maple-ownership-${++itemOwnershipLabelId}`;
                description.className = 'mta-ownership-description'; holder.append(badge, description); slot.append(holder);
                slot.setAttribute('aria-describedby', [slot.getAttribute('aria-describedby'), description.id].filter(Boolean).join(' '));
                record = { holder, badge, description }; itemOwnershipSlots.set(slot, record);
            }
            const counts = itemOwnershipCounts(snapshot, identifyOwnershipTarget(slot, snapshot));
            const symbol = counts.symbol === '倉' ? '倉' : '';
            if (record.badge.textContent !== symbol) record.badge.textContent = symbol;
            if (record.description.textContent !== counts.text) record.description.textContent = counts.text;
            if (symbol) positionOwnershipBadge(slot, record);
            else record.holder.hidden = true;
        }
        loadItemOwnershipView();
    }

    function ingest(data, sequence) {
        void observePersonalLogs(data).catch(() => {});
        observeListings(data, sequence);
        const c = data?.character;
        if (!c) observeKnowledge(data, sequence);
        if (!c || typeof c !== 'object' || Array.isArray(c) ||
            !['string', 'number'].includes(typeof c.id) || characterId(c) === null ||
            (typeof c.id === 'number' && !finite(c.id)) ||
            !Number.isSafeInteger(sequence) || sequence <= acceptedSequence) return;
        const id = characterId(c);
        const clock = syncClocks.get(id);
        if (finite(data.serverTime) && data.serverTime >= 0) {
            if (finite(clock) && data.serverTime < clock) return;
            syncClocks.set(id, data.serverTime);
        }
        acceptedSequence = sequence;
        switchCharacter(c);
        character = c;
        void observeItemSnapshot(data, sequence).catch(() => {});
        observeBossState(data, sequence);
        observeKnowledge(data, sequence);
    }

    function isGameRequest(url) {
        try {
            const target = new URL(
                url,
                location.href
            );

            return (
                target.origin === location.origin &&
                target.pathname === '/api/game'
            );
        } catch {
            return false;
        }
    }

    const LISTING_STORAGE_PREFIX = 'maple-listing-history-v1:';
    const LISTING_GROUP_STATS = ['incSTR', 'incDEX', 'incINT', 'incLUK', 'incMAD', 'incPAD', 'incACC'];
    const LISTING_PRICE_COLORS = [
        [1000000000, '#ff8c8c'], [500000000, '#ffb366'], [100000000, '#f5d76e'],
        [50000000, '#c6a0ff'], [10000000, '#85b8ff'], [5000000, '#67dce5'],
        [1000000, '#7ee2a8'], [0, '#b8c1cc']
    ];
    const listingSequences = new Map();
    const listingMemory = new Map();
    const listingStorageErrors = new Set();
    const listingInventories = new Map();

    function listingRecords(id) {
        if (!id) return [];
        try {
            const saved = JSON.parse(localStorage.getItem(LISTING_STORAGE_PREFIX + id) || '[]');
            if (Array.isArray(saved) && !listingStorageErrors.has(id)) return mergeListingRecords(saved);
        } catch {}
        return mergeListingRecords(listingMemory.get(id) || []);
    }

    function mergeListingRecords(records) {
        const groups = new Map();
        for (const row of records) {
            if (!row || !Array.isArray(row.prices) || !finite(row.observedAt) || row.observedAt < 0) continue;
            const prices = [...new Set(row.prices.filter(value => Number.isSafeInteger(value) && value > 0))]
                .sort((a, b) => a - b);
            if (!prices.length || typeof row.itemKey !== 'string') continue;
            const match = /^gear:([1-9]\d*)$/.exec(row.itemKey);
            const kind = match ? 'gear' : row.itemKey.split(':')[0];
            const normalized = normalizeListing({ kind, name: row.name, price: prices[0], qty: 1,
                key: row.itemKey.slice(kind.length + 1),
                gear: match ? { itemId: Number(match[1]), stats: row.stats } : undefined });
            if (!normalized) continue;
            const previous = groups.get(normalized.key);
            if (!previous || row.observedAt > previous.observedAt) {
                groups.set(normalized.key, { ...normalized, prices, observedAt: row.observedAt });
            } else if (row.observedAt === previous.observedAt) {
                previous.prices = [...new Set([...previous.prices, ...prices])].sort((a, b) => a - b);
            }
        }
        return [...groups.values()];
    }

    function normalizeListing(listing) {
        if (!listing || typeof listing.name !== 'string' || !listing.name.trim() ||
            !Number.isSafeInteger(listing.price) || listing.price <= 0 ||
            !Number.isSafeInteger(listing.qty) || listing.qty <= 0) return null;
        const gear = listing.kind === 'gear' ? listing.gear : null;
        let itemKey;
        let stats = {};
        if (gear) {
            if (!Number.isSafeInteger(gear.itemId) || gear.itemId <= 0 ||
                !gear.stats || typeof gear.stats !== 'object' || Array.isArray(gear.stats)) return null;
            for (const key of LISTING_GROUP_STATS) {
                const value = Object.prototype.hasOwnProperty.call(gear.stats, key) ? gear.stats[key] : 0;
                if (!Number.isFinite(value)) return null;
                stats[key] = value;
            }
            itemKey = `gear:${gear.itemId}`;
        } else {
            if (!['item', 'cash'].includes(listing.kind) || typeof listing.key !== 'string' || !listing.key) return null;
            itemKey = `${listing.kind}:${listing.key}`;
        }
        return { key: JSON.stringify([itemKey, stats]), itemKey, name: listing.name, stats };
    }

    async function observeListings(data, sequence) {
        const id = data?.characterId;
        const market = data?.market;
        if (typeof id !== 'string' || !id || market?.characterId !== id || !Number.isSafeInteger(sequence)) return;
        const previousInventory = listingInventories.get(id);
        if (market.sellInventory && sequence > (previousInventory?.sequence ?? -1)) {
            const targets = new Map(previousInventory?.targets || []);
            if (Array.isArray(market.sellInventory.equipmentBag)) {
                for (const token of targets.keys()) if (token.startsWith('gear:')) targets.delete(token);
                for (const gear of market.sellInventory.equipmentBag) {
                    if (typeof gear?.uid !== 'string' || !gear.uid) continue;
                    targets.set(`gear:${gear.uid}`, { kind: 'gear', gear, name: gear.name, price: 1, qty: 1 });
                }
            }
            const inventory = market.sellInventory.inventory;
            if (inventory && typeof inventory === 'object' && !Array.isArray(inventory)) {
                for (const token of targets.keys()) if (token.startsWith('item:')) targets.delete(token);
                for (const [key, qty] of Object.entries(inventory)) {
                    const name = catalog?.items?.[key]?.name;
                    if (typeof name === 'string' && positive(qty)) {
                        targets.set(`item:${key}`, { kind: 'item', key, name, price: 1, qty: 1 });
                    }
                }
            }
            listingInventories.set(id, { sequence, targets });
            mountListingHistory();
        }
        if (!Array.isArray(market.mine?.listings)) return;
        if (sequence <= (listingSequences.get(id) ?? -1)) return;
        const observedAt = Date.now();
        const groups = new Map();
        for (const listing of market.mine.listings) {
            const normalized = normalizeListing(listing);
            if (!normalized) continue;
            let group = groups.get(normalized.key);
            if (!group) {
                group = { ...normalized, prices: [], observedAt };
                groups.set(group.key, group);
            }
            if (!group.prices.includes(listing.price)) group.prices.push(listing.price);
        }
        const save = () => {
            if (sequence <= (listingSequences.get(id) ?? -1)) return;
            listingSequences.set(id, sequence);
            const merged = new Map(listingRecords(id).filter(row => row && typeof row.key === 'string')
                .map(row => [row.key, row]));
            for (const group of groups.values()) {
                group.prices.sort((a, b) => a - b);
                merged.set(group.key, group);
            }
            const rows = [...merged.values()];
            listingMemory.set(id, rows);
            try {
                localStorage.setItem(LISTING_STORAGE_PREFIX + id, JSON.stringify(rows));
                listingStorageErrors.delete(id);
            } catch { listingStorageErrors.add(id); }
            mountListingHistory();
        };
        try {
            if (navigator.locks?.request) await navigator.locks.request(LISTING_STORAGE_PREFIX + id, save);
            else save();
        } catch { listingStorageErrors.add(id); }
    }

    function mountListingHistory() {
        if (!document.querySelectorAll) return;
        const inventory = listingInventories.get(activeCharacterId);
        const records = new Map(listingRecords(activeCharacterId).map(row => [row.key, row]));
        for (const row of document.querySelectorAll('#marketBatchOptions [data-batch-option]')) {
            const heading = row.querySelector?.('b');
            const token = row.getAttribute?.('data-batch-option');
            if (!heading || !token) continue;
            let note = row.querySelector('[data-maple-listing-history]');
            if (!note) {
                note = document.createElement('small');
                note.dataset.mapleListingHistory = 'true';
                note.style.cssText = 'margin-left:8px;font-size:12px;font-weight:normal;white-space:normal;color:inherit;opacity:.85';
                heading.after(note);
            }
            const target = inventory?.targets.get(token);
            const normalized = target?.name === heading.textContent.trim() ? normalizeListing(target) : null;
            const saved = normalized ? records.get(normalized.key) : null;
            const text = !normalized ? '｜歷史上架：請先前往自由市場更新物品資料' :
                !saved ? '｜尚無歷史上架資訊' : '｜歷史上架：';
            const storageError = listingStorageErrors.has(activeCharacterId);
            const id = activeCharacterId;
            const renderKey = JSON.stringify([id, token, normalized?.key, text, saved?.prices || [], storageError]);
            if (note.dataset.mapleListingRender === renderKey) continue;
            note.replaceChildren();
            element('span', text, note);
            if (saved) {
                saved.prices.forEach((price, index) => {
                    if (index) element('span', ' / ', note);
                    const amount = element('span', fmt(price), note);
                    amount.dataset.mapleListingPrice = 'true';
                    amount.style.color = LISTING_PRICE_COLORS.find(([minimum]) => price >= minimum)[1];
                    amount.style.fontWeight = '600';
                    const copy = element('button', '複製', note);
                    copy.type = 'button';
                    copy.dataset.mapleListingCopy = 'true';
                    copy.style.cssText = 'margin-left:5px;padding:1px 5px;font:inherit;line-height:1.4;cursor:pointer';
                    copy.setAttribute('aria-label', `複製歷史上架價格 ${fmt(price)}`);
                    copy.setAttribute('aria-live', 'polite');
                    const isCurrent = () => activeCharacterId === id &&
                        row.getAttribute('data-batch-option') === token &&
                        heading.textContent.trim() === target.name &&
                        note.dataset.mapleListingRender === renderKey && note.isConnected !== false;
                    const stop = event => event.stopPropagation();
                    copy.onpointerdown = stop;
                    copy.onkeydown = stop;
                    copy.onkeyup = stop;
                    copy.onclick = async event => {
                        event.preventDefault();
                        event.stopPropagation();
                        if (copy.disabled || !isCurrent()) return;
                        copy.disabled = true;
                        copy.textContent = '複製中…';
                        let message = '已複製';
                        try {
                            if (typeof navigator.clipboard?.writeText !== 'function') throw Error('Clipboard unavailable');
                            await navigator.clipboard.writeText(String(price));
                        } catch { message = '複製失敗'; }
                        if (!isCurrent()) return;
                        copy.textContent = message;
                        copy.setAttribute('aria-label', `${message}：${fmt(price)}`);
                        copy.title = message === '已複製' ? '已複製不含逗號的純數字' : '無法寫入剪貼簿，請確認瀏覽器權限後再試';
                        copy.disabled = false;
                    };
                });
                if (saved.prices.length > 1) element('span', '（多個掛單）', note);
            }
            if (storageError) element('span', '｜儲存失敗，新資訊僅暫存本分頁', note);
            note.dataset.mapleListingRender = renderKey;
        }
    }

    const MARKET_CACHE_KEY = 'maple-market-cache-v1';
    const MARKET_RATE_KEY = 'maple-market-rate-v1';
    const MARKET_QUERY_COOLDOWN_MS = 10000;
    const marketSyncState = new Map();
    let marketSyncSequence = 0;
    const MARKET_SYNC_FIELDS = ['combatCursor', 'viewCache', 'acceptViewDelta',
        'viewAlbum', 'viewTrade', 'viewGacha', 'viewLeanEnemies'];
    const marketPending = new Map();
    const marketTooltipState = new WeakMap();
    let marketObserver = null;
    let marketCache = {};
    try { marketCache = JSON.parse(localStorage.getItem(MARKET_CACHE_KEY) || '{}'); } catch {}
    if (!marketCache || typeof marketCache !== 'object' || Array.isArray(marketCache)) marketCache = {};

    function marketSummary(products, itemId) {
        const seen = new Set();
        const prices = [];
        for (const product of products) {
            const matches = typeof itemId === 'string'
                ? product?.kind === 'item' && product.key === itemId
                : product?.gear?.itemId === itemId;
            if (!product?.id || seen.has(product.id) ||
                !matches || !positive(product.price)) continue;
            seen.add(product.id);
            prices.push(product.price);
        }
        prices.sort((a, b) => a - b);
        const middle = Math.floor(prices.length / 2);
        return { count: prices.length, minimum: prices[0] ?? null,
            median: prices.length ? (prices[middle] + prices[Math.floor((prices.length - 1) / 2)]) / 2 : null };
    }

    function captureMarketRequest(body, sequence = ++marketSyncSequence) {
        try {
            const value = typeof body === 'string' ? JSON.parse(body) : null;
            if (value?.type !== 'sync' || typeof value.characterId !== 'string' || !value.characterId) return;
            const previous = marketSyncState.get(value.characterId);
            if (previous && sequence <= previous.sequence) return;
            const current = { ...previous, sequence };
            for (const key of MARKET_SYNC_FIELDS) {
                if (Object.prototype.hasOwnProperty.call(value, key)) current[key] = value[key];
            }
            marketSyncState.set(value.characterId, current);
        } catch {}
    }

    function marketRequestBody(id, name, page) {
        if (typeof name !== 'string' || !name.trim() || !Number.isInteger(page) || page < 0 || page >= 3) {
            throw new Error('查價條件無效，請重新開啟物品視窗。');
        }
        const state = marketSyncState.get(id);
        const cursor = state?.combatCursor;
        const cache = state?.viewCache;
        const isRecord = value => value && typeof value === 'object' && !Array.isArray(value);
        if (!cursor || typeof cursor.instanceId !== 'string' || !cursor.instanceId ||
            typeof cursor.epoch !== 'string' || !cursor.epoch ||
            !Number.isSafeInteger(cursor.order) || cursor.order < 0 ||
            cache?.characterId !== id || !isRecord(cache.parts) || !isRecord(cache.logs)) {
            throw new Error('尚未取得目前角色完整的同步資料，請等待遊戲正常同步後再試。');
        }
        const dynamic = { combatCursor: cursor, viewCache: cache };
        for (const key of MARKET_SYNC_FIELDS.slice(2)) {
            if (state[key] !== undefined && state[key] !== 0 && state[key] !== 1) {
                throw new Error('同步資料格式不符，請等待遊戲正常同步後再試。');
            }
            dynamic[key] = state[key] ?? 1;
        }
        return { ...JSON.parse(JSON.stringify(dynamic)), type: 'sync', characterId: id,
            marketOnly: true, marketStallOnly: false, tradeOnly: false, includeMarket: true,
            includeSocial: false, pokerOnly: false, marketLight: true,
            includeBossRespawns: false, includeLeisure: false, marketQuery: name,
            marketPage: page, marketStall: '', marketCategory: 'all', marketFilters: null, marketMode: 'search' };
    }

    function marketCacheRead(key) {
        const entry = marketCache[key];
        if (!entry || !finite(entry.time) || !entry.value || !finite(entry.value.count)) return null;
        const age = Date.now() - entry.time;
        return { ...entry, fresh: age >= 0 && age < (entry.value.count ? 300000 : 60000) };
    }

    function marketCacheWrite(key, value) {
        marketCache[key] = { time: Date.now(), value };
        const keys = Object.keys(marketCache).sort((a, b) => marketCache[b].time - marketCache[a].time);
        for (const old of keys.slice(200)) delete marketCache[old];
        try { localStorage.setItem(MARKET_CACHE_KEY, JSON.stringify(marketCache)); } catch {}
    }

    function marketRateDelay(state, now, includeQueryCooldown = true) {
        const times = (Array.isArray(state.times) ? state.times : [])
            .filter(time => finite(time) && time > now - 60000).sort((a, b) => a - b);
        return Math.max(0, (state.blockedUntil || 0) - now,
            includeQueryCooldown ? (state.queryReadyAt || 0) - now : 0,
            times.length >= 20 ? times[times.length - 20] + 60000 - now : 0);
    }

    function readMarketRate() {
        return JSON.parse(localStorage.getItem(MARKET_RATE_KEY) || '{"times":[]}');
    }

    async function queryMarket(id, itemId, name) {
        if (typeof originalFetch !== 'function') throw new Error('此瀏覽器無法發送市場查詢。');
        if (!navigator.locks?.request) throw new Error('此瀏覽器不支援跨分頁查詢鎖。');
        const key = `${id}:${itemId}:all`;
        const cached = marketCacheRead(key);
        if (cached?.fresh) return cached;
        marketRequestBody(id, name, 0);
        if (marketPending.has(key)) return marketPending.get(key);
        const promise = navigator.locks.request('maple-market-query-v1', async () => {
            try {
                const stored = JSON.parse(localStorage.getItem(MARKET_CACHE_KEY) || '{}');
                if (stored?.[key]) marketCache[key] = stored[key];
            } catch {}
            const shared = marketCacheRead(key);
            if (shared?.fresh) return shared;
            const products = [];
            let partial = false;
            let sent = false;
            try {
                for (let page = 0; page < 3; page++) {
                    if (activeCharacterId !== id) throw new Error('角色已切換，請重新查詢。');
                    const state = readMarketRate();
                    const delay = marketRateDelay(state, Date.now(), page === 0);
                    if (delay) {
                        if (!products.length) throw new Error(`查詢冷卻中，請於 ${Math.ceil(delay / 1000)} 秒後再試。`);
                        await new Promise(resolve => setTimeout(resolve, delay));
                    }
                    if (activeCharacterId !== id) throw new Error('角色已切換，請重新查詢。');
                    const now = Date.now();
                    state.times = (state.times || []).filter(time => finite(time) && time > now - 60000);
                    state.times.push(now);
                    localStorage.setItem(MARKET_RATE_KEY, JSON.stringify(state));
                    mountMarketButtons();
                    const controller = new AbortController();
                    const timer = setTimeout(() => controller.abort(), 10000);
                    try {
                        sent = true;
                        const response = await Reflect.apply(originalFetch, window, ['/api/game', {
                            method: 'POST', credentials: 'same-origin',
                            headers: { 'Content-Type': 'application/json' },
                            body: JSON.stringify(marketRequestBody(id, name, page)), signal: controller.signal
                        }]);
                        if (!response.ok) {
                            if (response.status === 401 || response.status === 403) marketSyncState.delete(id);
                            const retry = response.headers?.get('Retry-After');
                            const seconds = retry && /^\d+$/.test(retry) ? Number(retry) : 0;
                            const until = seconds ? Date.now() + seconds * 1000 : Date.parse(retry || '');
                            state.blockedUntil = Math.max(Date.now() + 60000, finite(until) ? until : 0);
                            localStorage.setItem(MARKET_RATE_KEY, JSON.stringify(state));
                            throw new Error(`市場查詢失敗（${response.status}），已暫停額外查詢。`);
                        }
                        const data = await response.json();
                        if (data.characterId !== id || data.market?.characterId !== id ||
                            data.market.query !== name || data.market.page !== page ||
                            !Array.isArray(data.market.products)) throw new Error('市場回應不符合查詢，請稍後再試。');
                        products.push(...data.market.products);
                        partial = data.market.hasMore === true || data.market.productsHasMore === true;
                        if (!partial) break;
                    } catch (error) {
                        state.blockedUntil = Math.max(state.blockedUntil || 0, Date.now() + 60000);
                        localStorage.setItem(MARKET_RATE_KEY, JSON.stringify(state));
                        throw error;
                    } finally { clearTimeout(timer); }
                }
                marketCacheWrite(key, { ...marketSummary(products, itemId), partial });
                return marketCacheRead(key);
            } finally {
                if (sent) {
                    const state = readMarketRate();
                    state.queryReadyAt = Math.max(state.queryReadyAt || 0, Date.now() + MARKET_QUERY_COOLDOWN_MS);
                    localStorage.setItem(MARKET_RATE_KEY, JSON.stringify(state));
                    mountMarketButtons();
                }
            }
        });
        marketPending.set(key, promise);
        try { return await promise; } finally {
            marketPending.delete(key);
            mountMarketButtons();
        }
    }

    function marketIconsMatch(image, catalogIcon) {
        if (typeof image !== 'string' || !image || typeof catalogIcon !== 'string' || !catalogIcon) return false;
        if (image === catalogIcon) return true;
        try {
            const actual = new URL(image, location.href);
            const expected = new URL(catalogIcon, location.href);
            return ['http:', 'https:'].includes(actual.protocol) &&
                actual.origin === expected.origin && actual.pathname === expected.pathname;
        } catch { return false; }
    }

    function identifyMarketTarget(tooltip) {
        const gearHeading = tooltip.querySelector('.compact-gear-heading');
        const itemHeading = tooltip.querySelector('.bag-detail-head');
        let name;
        let itemId;
        let uid;
        let definition;
        if (gearHeading) {
            name = gearHeading.querySelector('.gear-name')?.textContent.trim();
            const image = gearHeading.querySelector('img')?.getAttribute('src') || '';
            const matches = Object.values(catalog?.equipment || {}).filter(entry =>
                entry?.name === name && Number.isSafeInteger(entry.id) && entry.id > 0 &&
                marketIconsMatch(image, entry.icon));
            if (matches.length === 1) {
                definition = matches[0];
                itemId = definition.id;
            }
            uid = tooltip.querySelector('[data-details-key]')?.getAttribute('data-details-key');
        } else if (itemHeading) {
            name = itemHeading.querySelector('h2')?.textContent.trim();
            itemId = tooltip.querySelector('[data-scroll]')?.getAttribute('data-scroll');
            if (!itemId) {
                const matches = Object.entries(catalog?.items || {}).filter(([, item]) => item?.name === name);
                if (matches.length === 1) itemId = matches[0][0];
            }
            uid = tooltip.querySelector('[data-inventory-single-lock]')?.getAttribute('data-inventory-single-lock');
            if (/^i\d+$/.test(itemId || '')) definition = catalog?.items?.[itemId];
        }
        return { name, itemId, definition,
            token: `${activeCharacterId}:${uid}:${itemId}:${name}` };
    }

    function refreshMarketButton(tooltip) {
        const state = marketTooltipState.get(tooltip);
        if (!state) return;
        const item = identifyMarketTarget(tooltip);
        if (state.token !== item.token) {
            if (state.output.textContent) state.output.textContent = '';
            state.busyToken = null;
            state.token = item.token;
        }
        let disabled = false;
        let label = '查詢市價';
        const key = `${activeCharacterId}:${item.itemId}:all`;
        if (marketCacheRead(key)?.fresh) {
            label = '查詢市價（快取）';
        } else if (state.busyToken === item.token || marketPending.size > 0) {
            disabled = true;
            label = '查詢中';
        } else {
            try {
                const delay = marketRateDelay(readMarketRate(), Date.now());
                if (delay > 0) {
                    disabled = true;
                    label = `查詢市價（剩餘 ${Math.ceil(delay / 1000)} 秒）`;
                }
            } catch {
                disabled = true;
                label = '查詢市價（暫時無法查詢）';
            }
        }
        state.button.disabled = disabled;
        if (state.button.textContent !== label) state.button.textContent = label;
    }

    function mountMarketButtons() {
        mountItemOwnershipLabels();
        mountListingHistory();
        if (!document.querySelectorAll) return;
        for (const tooltip of document.querySelectorAll('.classic-gear-tooltip.compact-gear, #dialogBody .bag-detail')) {
            const actions = tooltip.querySelector('.bag-actions');
            if (!actions) continue;
            const token = identifyMarketTarget(tooltip).token;
            if (actions.querySelector('[data-maple-market-button]')) {
                refreshMarketButton(tooltip);
                continue;
            }
            const button = document.createElement('button');
            button.type = 'button';
            button.dataset.mapleMarketButton = 'true';
            button.textContent = '查詢市價';
            const output = document.createElement('p');
            output.setAttribute('aria-live', 'polite');
            const uiState = { token, output, button, busyToken: null };
            marketTooltipState.set(tooltip, uiState);
            const identify = () => identifyMarketTarget(tooltip);
            button.addEventListener('click', async event => {
                event.preventDefault();
                event.stopPropagation();
                refreshMarketButton(tooltip);
                if (button.disabled) return;
                const item = identify();
                const id = activeCharacterId;
                const definition = item.definition;
                if (!id || !item.name || !definition || definition.name !== item.name) {
                    output.textContent = '無法確認物品資料，請稍後重新開啟提示框。';
                    return;
                }
                uiState.busyToken = item.token;
                refreshMarketButton(tooltip);
                const cached = marketCacheRead(`${id}:${item.itemId}:all`);
                const display = entry => {
                    const value = entry.value;
                    const time = `${new Date(entry.time).toLocaleString('zh-TW')}${entry.fresh ? '' : '（已過期）'}`;
                    const priceLabel = typeof item.itemId === 'string' ? '最低單價' : '最低';
                    return value.count ? `${value.partial ? '部分掛單' : '同款掛單'}：${priceLabel} ${fmt(value.minimum)}｜中位數 ${fmt(value.median)} 楓幣（${value.count} 筆）｜${time}` : `目前查無掛單｜${time}`;
                };
                output.textContent = cached ? display(cached) + (cached.fresh ? '' : '｜更新中') : '查詢中…';
                try {
                    const entry = await queryMarket(id, item.itemId, item.name);
                    if (tooltip.isConnected && identify().token === item.token) output.textContent = display(entry);
                } catch (error) {
                    if (tooltip.isConnected && identify().token === item.token) {
                        output.textContent = (cached ? display(cached) + '｜' : '') + error.message;
                    }
                } finally {
                    if (uiState.busyToken === item.token) uiState.busyToken = null;
                    refreshMarketButton(tooltip);
                }
            });
            (tooltip.querySelector('.compact-gear-footer') || actions).before(output);
            actions.append(button);
            refreshMarketButton(tooltip);
        }
    }

    function favoriteMapDefinition(id) {
        return typeof id === 'string' ? (catalog?.maps || []).find(map => map.id === id && !map.isTrial) : null;
    }

    function favoriteMapIds(fallback = []) {
        if (!activeCharacterId) return [];
        try {
            const saved = JSON.parse(localStorage.getItem(FAVORITE_STORAGE_PREFIX + activeCharacterId) || '[]');
            return Array.isArray(saved) ? [...new Set(saved.filter(id => typeof id === 'string'))] : [];
        } catch { return fallback; }
    }

    function favoriteMaps() {
        return favoriteMapIds().map(favoriteMapDefinition).filter(Boolean);
    }

    function saveFavoriteMaps(ids) {
        try {
            localStorage.setItem(FAVORITE_STORAGE_PREFIX + activeCharacterId, JSON.stringify(ids));
            favoriteNotice = '';
            syncFavoriteTravelBridges();
            return true;
        } catch {
            favoriteNotice = '無法保存收藏，請確認瀏覽器允許本機儲存後重試。';
            return false;
        }
    }

    function addFavoriteMap(map, expectedCharacterId) {
        if (!activeCharacterId || expectedCharacterId !== activeCharacterId || !favoriteMapDefinition(map)) return false;
        const ids = favoriteMapIds(null);
        if (!ids) {
            favoriteNotice = '無法保存收藏，請確認瀏覽器允許本機儲存後重試。';
            return false;
        }
        return !ids.includes(map) && saveFavoriteMaps([...ids, map]);
    }

    function removeFavoriteMap(map, expectedCharacterId) {
        if (!activeCharacterId || expectedCharacterId !== activeCharacterId) return false;
        const ids = favoriteMapIds(null);
        if (!ids) {
            favoriteNotice = '無法保存收藏，請確認瀏覽器允許本機儲存後重試。';
            return false;
        }
        return ids.includes(map) && saveFavoriteMaps(ids.filter(id => id !== map));
    }

    function nativeFavoriteMap(button) {
        try {
            const action = JSON.parse(button.dataset.action);
            return action?.type === 'map' && Object.keys(action).length === 2 && favoriteMapDefinition(action.map)
                ? action.map : null;
        } catch { return null; }
    }

    function clearFavoriteTravelBridges() {
        for (const { button } of favoriteBridgeButtons.values()) button.remove();
        favoriteBridgeButtons.clear();
    }

    function syncFavoriteTravelBridges() {
        if (!document.body || typeof document.body.attachShadow !== 'function') return;
        const maps = new Set(favoriteMaps().map(map => map.id));
        for (const [map, entry] of favoriteBridgeButtons) {
            if (entry.characterId === activeCharacterId && maps.has(map) &&
                entry.button.isConnected && nativeFavoriteMap(entry.button) === map) continue;
            entry.button.remove();
            favoriteBridgeButtons.delete(map);
            if (favoriteNativeButtons.get(map)?.button === entry.button) favoriteNativeButtons.delete(map);
        }
        if (!activeCharacterId || document.getElementById?.('switching')) return;
        for (const map of maps) {
            if (favoriteBridgeButtons.has(map)) continue;
            const button = document.createElement('button');
            button.type = 'button';
            button.hidden = true;
            button.disabled = true;
            button.dataset.action = JSON.stringify({ type: 'map', map });
            button.dataset.mapleFavoriteBridge = activeCharacterId;
            favoriteNativeOwners.set(button, activeCharacterId);
            // The game's normal bind()/buttons() pass owns the handler and busy state.
            document.body.append(button);
            favoriteBridgeButtons.set(map, { button, characterId: activeCharacterId });
        }
    }

    function captureFavoriteTravelButtons() {
        if (!activeCharacterId || document.getElementById?.('switching')) return;
        for (const button of document.querySelectorAll?.('button[data-action]') || []) {
            const map = nativeFavoriteMap(button);
            if (!map || button.isConnected === false) continue;
            if (!favoriteNativeOwners.has(button)) favoriteNativeOwners.set(button, activeCharacterId);
            if (favoriteNativeOwners.get(button) !== activeCharacterId) continue;
            if (favoriteBridgeButtons.get(map)?.button === button && typeof button.onclick !== 'function') continue;
            if (typeof button.onclick !== 'function' && typeof button.click !== 'function') continue;
            favoriteNativeButtons.set(map, { button, handler: button.onclick, characterId: activeCharacterId });
        }
    }

    function canTravelToFavorite(map) {
        const native = favoriteNativeButtons.get(map);
        const bridge = favoriteBridgeButtons.get(map)?.button === native?.button;
        const levelLimit = favoriteMapDefinition(map)?.levelLimit || 0;
        return Boolean(activeCharacterId && character?.map !== map && favoriteMapDefinition(map) &&
            (!levelLimit || (finite(character?.lv) && character.lv >= levelLimit)) &&
            !document.getElementById?.('switching') && native?.characterId === activeCharacterId &&
            nativeFavoriteMap(native.button) === map && native.button.onclick === native.handler &&
            (!bridge || (native.button.isConnected === true && typeof native.handler === 'function')) &&
            (native.button.isConnected === false
                ? typeof native.handler === 'function'
                : !native.button.disabled && (typeof native.handler === 'function' || typeof native.button.click === 'function')));
    }

    function travelToFavorite(map, expectedCharacterId, event) {
        event?.preventDefault();
        event?.stopPropagation();
        if (!event?.isTrusted || expectedCharacterId !== activeCharacterId ||
            !favoriteMapIds().includes(map) || !canTravelToFavorite(map)) return false;
        const native = favoriteNativeButtons.get(map);
        try {
            if (typeof native.handler === 'function') native.handler.call(native.button);
            else native.button.click();
            favoriteNotice = '已交由遊戲處理前往，請依遊戲提示確認。';
            return true;
        } catch {
            favoriteNotice = '遊戲前往入口執行失敗，請等待遊戲下一次正常更新後重試。';
            return false;
        }
    }

    function setFavoriteOpen(open) {
        favoriteOpen = open;
        favoriteUI.panel.hidden = !open;
        favoriteUI.launcher.setAttribute('aria-expanded', String(open));
        renderFavoriteMaps();
    }

    function renderFavoriteMaps() {
        syncFavoriteTravelBridges();
        captureFavoriteTravelButtons();
        if (!document.body || typeof document.body.attachShadow !== 'function' || !activeCharacterId) {
            if (favoriteUI) favoriteUI.root.host.hidden = true;
            return;
        }
        if (!favoriteUI) {
            const host = element('div', null, document.body);
            host.id = 'maple-assistant-favorites';
            host.style.cssText = 'position:fixed;right:12px;bottom:64px;z-index:2147483646;max-width:calc(100vw - 16px)';
            const shadow = host.attachShadow({ mode: 'closed' });
            element('style', `
                :host { all:initial; font:14px/1.5 system-ui,sans-serif; color:#e6edf5; }
                * { box-sizing:border-box; }
                button { font:inherit; color:inherit; background:#294760; border:1px solid #6f8fab;
                    border-radius:8px; padding:7px 10px; cursor:pointer; }
                .launcher { border-radius:18px; font-weight:700; box-shadow:0 3px 12px #0005; }
                section { position:absolute; bottom:44px; right:0; width:340px; max-width:calc(100vw - 16px);
                    max-height:calc(100vh - 120px); overflow:auto; background:#182331; border:1px solid #506176;
                    border-radius:12px; padding:12px; box-shadow:0 8px 28px #0006; }
                header, article { display:flex; align-items:center; gap:8px; margin-bottom:10px; }
                header b, article .travel { flex:1; min-width:0; overflow-wrap:anywhere; text-align:left; }
                p { color:#b9c9dc; font-size:12px; margin:8px 0; }
                button:disabled { opacity:.5; cursor:default; }
                button:focus-visible { outline:2px solid #ffd48c; outline-offset:2px; }
                [hidden] { display:none !important; }
            `, shadow);
            const launcher = element('button', '我的最愛', shadow);
            launcher.type = 'button';
            launcher.className = 'launcher';
            launcher.setAttribute('aria-controls', 'assistant-favorite-maps');
            const panel = element('section', null, shadow);
            panel.id = 'assistant-favorite-maps';
            panel.setAttribute('aria-label', '我的最愛地圖');
            const heading = element('header', null, panel);
            element('b', '我的最愛地圖', heading);
            const close = element('button', '關閉', heading);
            close.type = 'button';
            const add = element('button', '加入目前地圖', panel);
            add.type = 'button';
            const notice = element('p', null, panel);
            notice.setAttribute('role', 'status');
            const list = element('div', null, panel);
            favoriteUI = { root: shadow, launcher, panel, add, notice, list };
            launcher.onclick = event => {
                event.stopPropagation();
                setFavoriteOpen(!favoriteOpen);
                if (favoriteOpen) close.focus();
            };
            const hide = () => { setFavoriteOpen(false); launcher.focus(); };
            close.onclick = hide;
            shadow.addEventListener('keydown', event => {
                if (event.key === 'Escape' && favoriteOpen) {
                    event.preventDefault(); event.stopPropagation(); hide();
                }
            });
        }
        favoriteUI.root.host.hidden = false;
        if (favoriteOwner !== activeCharacterId) {
            favoriteOwner = activeCharacterId;
            favoriteOpen = false;
            favoriteNotice = '';
        }
        const id = activeCharacterId;
        const currentMap = character?.map;
        const maps = favoriteMaps();
        favoriteUI.panel.hidden = !favoriteOpen;
        favoriteUI.launcher.setAttribute('aria-expanded', String(favoriteOpen));
        favoriteUI.add.disabled = !favoriteMapDefinition(currentMap) || maps.some(map => map.id === currentMap) ||
            Boolean(document.getElementById?.('switching'));
        favoriteUI.add.onclick = event => {
            event.stopPropagation();
            if (id === activeCharacterId && currentMap === character?.map && !document.getElementById?.('switching')) {
                addFavoriteMap(currentMap, id);
                renderFavoriteMaps();
            }
        };
        favoriteUI.notice.textContent = favoriteNotice ||
            (maps.length ? '點擊地圖名稱前往，不必開啟地圖頁。剛載入時請等待遊戲正常更新完成入口綁定。' : '尚未收藏地圖，可先加入目前地圖。');
        const key = JSON.stringify([id, currentMap, character?.lv,
            maps.map(map => [map.id, map.name, map.levelLimit, canTravelToFavorite(map.id)])]);
        if (key === favoriteRenderKey) return;
        favoriteRenderKey = key;
        favoriteUI.list.replaceChildren();
        for (const map of maps) {
            const row = element('article', null, favoriteUI.list);
            const travel = element('button', map.name || map.id, row);
            travel.type = 'button';
            travel.className = 'travel';
            travel.disabled = !canTravelToFavorite(map.id);
            travel.title = map.id === currentMap ? '目前所在地' : travel.disabled
                ? map.levelLimit && character.lv < map.levelLimit ? `需要 Lv.${map.levelLimit}`
                    : '等待遊戲正常更新或目前操作完成後啟用' : '前往此地圖';
            travel.onclick = event => { travelToFavorite(map.id, id, event); renderFavoriteMaps(); };
            const remove = element('button', '移除', row);
            remove.type = 'button';
            remove.setAttribute('aria-label', `移除收藏：${map.name || map.id}`);
            remove.onclick = event => {
                event.stopPropagation();
                removeFavoriteMap(map.id, id);
                renderFavoriteMaps();
                favoriteUI.add.focus();
            };
        }
    }

    function bossMaps() {
        return (catalog?.maps || []).filter(map => !map.isTrial && map.bossSpawns?.length);
    }

    function observeBossState(data, sequence) {
        if (characterId(data?.character) !== activeCharacterId || sequence <= bossSequence) return;
        bossSequence = sequence;
        if (bossTravel?.status === 'pending' && data.character.map === bossTravel.map) {
            bossTravel.status = 'arrived';
        }
        if (!finite(data.serverTime) || data.serverTime < 0) return;
        const hasTimers = data.bossTimers && typeof data.bossTimers === 'object' && !Array.isArray(data.bossTimers);
        const options = Array.isArray(data.bossRespawns) ? data.bossRespawns : [];
        for (const map of bossMaps()) {
            for (const spawn of map.bossSpawns) {
                const option = options.find(row => row?.mob === spawn.mobId && row.map === map.id);
                if (!option && !hasTimers) continue;
                const timer = hasTimers && Object.prototype.hasOwnProperty.call(data.bossTimers, spawn.mobId)
                    ? data.bossTimers[spawn.mobId] : 0;
                const deadline = option && option.deadline !== 0 ? option.deadline : timer;
                bossDeadlines.set(`${map.id}:${spawn.mobId}`, {
                    deadline: finite(deadline) && deadline >= 0 ? deadline : null,
                    spawned: option?.spawned === true,
                    serverTime: data.serverTime,
                    receivedAt: performance.now()
                });
            }
        }
    }

    function nativeBossMap(button) {
        try {
            const action = JSON.parse(button.dataset.action);
            return action?.type === 'map' && Object.keys(action).length === 2 &&
                typeof action.map === 'string' && bossMaps().some(map => map.id === action.map)
                ? action.map : null;
        } catch { return null; }
    }

    function captureBossTravelButtons() {
        if (!activeCharacterId || typeof document.querySelectorAll !== 'function') return;
        for (const button of document.querySelectorAll('.boss-destination button[data-action]')) {
            const map = nativeBossMap(button);
            if (map && typeof button.onclick === 'function') {
                bossNativeButtons.set(map, { button, handler: button.onclick, characterId: activeCharacterId });
            }
        }
    }

    function bossAlerts() {
        const now = performance.now();
        if (bossTravel?.status === 'pending' && now - bossTravel.startedAt >= 10000) {
            bossTravel.status = 'unconfirmed';
        }
        return bossMaps().flatMap(map => map.bossSpawns.map(spawn => {
            const state = bossDeadlines.get(`${map.id}:${spawn.mobId}`);
            const age = state ? Math.max(0, now - state.receivedAt) : 0;
            const remainingSeconds = state && state.deadline !== null
                ? Math.max(0, Math.ceil((state.deadline - state.serverTime - age) / 1000)) : null;
            const validFor = state && !state.spawned ? Math.max(0, state.deadline - state.serverTime) + 120000 : 120000;
            const status = !state || state.deadline === null ? 'unknown' : age > validFor ? 'stale'
                : state.spawned ? 'spawned' : remainingSeconds > 0 ? 'waiting' : 'ready';
            const native = bossNativeButtons.get(map.id);
            return {
                map: map.id, mob: spawn.mobId, mapName: map.name,
                name: monsterIndex.get(String(spawn.mobId))?.name || spawn.mobId,
                status, remainingSeconds,
                estimatedReady: status === 'ready' && state.deadline > state.serverTime,
                canTravel: (status === 'ready' || status === 'spawned') && character?.map !== map.id &&
                    !document.getElementById?.('switching') &&
                    native?.characterId === activeCharacterId &&
                    (native.button.isConnected === false || !native.button.disabled) &&
                    native.button.onclick === native.handler &&
                    nativeBossMap(native.button) === map.id
            };
        }));
    }

    function travelToBoss(map, expectedCharacterId, event) {
        event?.preventDefault();
        event?.stopPropagation();
        if (!event?.isTrusted || expectedCharacterId !== activeCharacterId ||
            !bossAlerts().some(row => row.map === map && row.canTravel)) return false;
        const native = bossNativeButtons.get(map);
        bossTravel = { map, status: 'pending', startedAt: performance.now() };
        try {
            native.handler.call(native.button);
            return true;
        } catch {
            bossTravel.status = 'failed';
            return false;
        }
    }

    function bossViewport() {
        return { width: positive(window.innerWidth) ? window.innerWidth : 1024,
            height: positive(window.innerHeight) ? window.innerHeight : 768 };
    }

    function featurePopupWidth(view = featureView) {
        return view === 'logs' ? 760 : view === 'filter' ? 440 : 340;
    }

    function layoutBossPopup() {
        if (!bossOpen) return;
        const viewport = bossViewport();
        const width = Math.min(featurePopupWidth(), Math.max(0, viewport.width - 16));
        const height = Math.min(bossPopup.getBoundingClientRect().height, Math.max(0, viewport.height - 16));
        const below = bossPosition.y + 44;
        const top = below + height <= viewport.height - 8 ? below :
            clamp(bossPosition.y - height - 8, 8, Math.max(8, viewport.height - height - 8));
        bossPopup.style.left = `${clamp(bossPosition.x, 8, Math.max(8, viewport.width - width - 8)) - bossPosition.x}px`;
        bossPopup.style.top = `${top - bossPosition.y}px`;
    }

    function positionBossLauncher(position, persist = false) {
        const viewport = bossViewport();
        bossPosition = {
            x: clamp(position.x, 8, Math.max(8, viewport.width - 84 - 8)),
            y: clamp(position.y, 8, Math.max(8, viewport.height - 36 - 8))
        };
        bossRoot.host.style.left = `${bossPosition.x}px`;
        bossRoot.host.style.top = `${bossPosition.y}px`;
        layoutBossPopup();
        if (persist) {
            try { localStorage.setItem(BOSS_POSITION_KEY, JSON.stringify(bossPosition)); } catch {}
        }
    }

    function setBossOpen(open) {
        bossOpen = open;
        bossSummary.setAttribute('aria-expanded', String(open));
        bossPopup.hidden = !open;
        setFeatureView('menu');
    }

    function setFeatureView(view) {
        featureView = view;
        featureMenu.hidden = !bossOpen || view !== 'menu';
        bossList.hidden = bossNotice.hidden = !bossOpen || view !== 'boss';
        featureLogPanel.hidden = !bossOpen || view !== 'logs';
        featureFilterPanel.hidden = !bossOpen || view !== 'filter';
        featureBack.hidden = !bossOpen || view === 'menu';
        featureHeading.textContent = { boss: 'BOSS 紀錄', logs: '個人日誌', filter: '物品篩選清單' }[view] || '功能列表';
        bossPopup.setAttribute('aria-label', featureHeading.textContent);
        bossPopup.dataset.view = view;
        bossRoot.host.style.zIndex = bossOpen && view === 'filter' ? '2147483647' : '2147483646';
        bossPopup.style.width = `${featurePopupWidth(view)}px`;
        if (bossOpen && view === 'logs') {
            mountPersonalLogs(featureLogPanel);
            void refreshPersonalLogs();
        }
        if (bossOpen && view === 'filter') mountItemFilterPanel(featureFilterPanel);
        layoutBossPopup();
    }

    function bindBossLauncher() {
        bossSummary.onclick = event => {
            const suppressed = bossSuppressClick && event.detail !== 0;
            bossSuppressClick = false;
            if (!suppressed) setBossOpen(!bossOpen);
        };
        bossSummary.onpointerdown = event => {
            if (event.button !== 0 || event.isPrimary === false ||
                !finite(event.clientX) || !finite(event.clientY)) return;
            bossSuppressClick = false;
            bossDrag = { id: event.pointerId, x: event.clientX, y: event.clientY,
                start: { ...bossPosition }, moved: false };
            bossSummary.setPointerCapture(event.pointerId);
        };
        bossSummary.onpointermove = event => {
            if (!bossDrag || event.pointerId !== bossDrag.id ||
                !finite(event.clientX) || !finite(event.clientY)) return;
            const dx = event.clientX - bossDrag.x;
            const dy = event.clientY - bossDrag.y;
            if (!bossDrag.moved && Math.hypot(dx, dy) < 5) return;
            bossDrag.moved = true;
            event.preventDefault();
            positionBossLauncher({ x: bossDrag.start.x + dx, y: bossDrag.start.y + dy });
        };
        const finish = (event, cancelled) => {
            if (!bossDrag || event.pointerId !== bossDrag.id) return;
            const drag = bossDrag;
            bossDrag = null;
            bossSuppressClick = drag.moved;
            if (drag.moved) positionBossLauncher(cancelled ? drag.start : bossPosition, !cancelled);
            if (!cancelled) bossSummary.releasePointerCapture(event.pointerId);
        };
        bossSummary.onpointerup = event => finish(event, false);
        bossSummary.onpointercancel = event => finish(event, true);
        bossSummary.onlostpointercapture = event => finish(event, true);
        bossRoot.host.onkeydown = event => {
            if (event.key !== 'Escape' || !bossOpen) return;
            event.preventDefault();
            event.stopPropagation();
            setBossOpen(false);
            bossSummary.focus();
        };
        window.addEventListener('resize', () => {
            if (bossDrag) finish({ pointerId: bossDrag.id }, true);
            positionBossLauncher(bossPosition, true);
        });
    }

    function renderBossAlerts() {
        captureBossTravelButtons();
        if (!document.body || typeof document.body.attachShadow !== 'function' || !activeCharacterId) {
            if (bossRoot) bossRoot.host.hidden = true;
            return;
        }
        if (!bossRoot) {
            const host = element('div', null, document.body);
            host.id = 'maple-assistant-features';
            host.style.cssText = 'position:fixed;z-index:2147483646;max-width:calc(100vw - 16px)';
            bossRoot = host.attachShadow({ mode: 'closed' });
            element('style', `
                :host { all:initial; font:14px/1.5 system-ui,sans-serif; color:#e6edf5; }
                * { box-sizing:border-box; }
                .panel { position:absolute; display:flex; flex-direction:column; width:340px;
                    max-width:calc(100vw - 16px); max-height:calc(100vh - 16px); background:#182331;
                    border:1px solid #506176; border-radius:12px; box-shadow:0 8px 28px #0006; overflow:hidden; }
                button { font:inherit; cursor:pointer; color:inherit; }
                .launcher { display:flex; align-items:center; justify-content:center; width:84px; height:36px;
                    max-width:calc(100vw - 16px); border:1px solid #6f8fab; border-radius:18px; background:#223347;
                    font-weight:700; box-shadow:0 3px 12px #0005; touch-action:none; user-select:none; cursor:grab; }
                .launcher:active { cursor:grabbing; }
                .heading { display:flex; align-items:center; justify-content:space-between;
                    padding:10px 14px; background:#223347; }
                .close { border:1px solid #6f8fab; border-radius:6px; background:transparent; padding:2px 8px; }
                .heading, .notice { flex-shrink:0; }
                .notice { margin:0; padding:10px 14px; color:#b9c9dc; font-size:12px; max-height:35vh; overflow:auto; }
                .list { min-height:0; max-height:min(50vh,400px); overflow:auto; }
                .features { display:flex; flex-direction:column; gap:10px; padding:14px; overflow:auto; }
                .features button { text-align:left; padding:12px; border:1px solid #6f8fab;
                    border-radius:8px; background:#294760; }
                .logs { min-height:0; overflow:auto; padding:14px; }
                .logs p { margin:0 0 10px; }
                .logs .toolbar { display:flex; flex-wrap:wrap; gap:8px; align-items:center; }
                .logs button, .logs input, .logs select { font:inherit; color:inherit; background:#223347;
                    border:1px solid #6f8fab; border-radius:6px; padding:5px; max-width:100%; }
                .logs label { min-width:0; max-width:100%; }
                .logs .table-wrap { overflow:auto; }
                .logs table { width:100%; border-collapse:collapse; }
                .logs th, .logs td { text-align:left; vertical-align:top; padding:6px;
                    border-bottom:1px solid #344357; overflow-wrap:anywhere; }
                ${itemFilterPanelCss}
                article { padding:10px 14px; border-top:1px solid #344357; display:flex; align-items:center; gap:12px; }
                article div { flex:1; min-width:0; }
                strong, small { display:block; }
                small { color:#b9c9dc; }
                .ready strong, .spawned strong { color:#99e7b5; }
                .waiting strong { color:#ffd48c; }
                article button { border:1px solid #6f8fab; border-radius:7px; background:#294760; padding:6px 10px; }
                button:disabled { opacity:.5; cursor:default; }
                button:focus-visible { outline:2px solid #ffd48c; outline-offset:-3px; }
                [hidden] { display:none !important; }
            `, bossRoot);
            bossSummary = element('button', '功能', bossRoot);
            bossSummary.className = 'launcher';
            bossSummary.type = 'button';
            bossSummary.title = '點擊開啟功能列表，拖曳調整位置';
            bossSummary.setAttribute('aria-expanded', String(bossOpen));
            bossSummary.setAttribute('aria-controls', 'assistant-feature-list');
            const panel = element('section', null, bossRoot);
            bossPopup = panel;
            panel.id = 'assistant-feature-list';
            panel.className = 'panel';
            panel.setAttribute('aria-label', '功能列表');
            const heading = element('div', null, panel);
            heading.className = 'heading';
            featureHeading = element('b', '功能列表', heading);
            const close = element('button', '關閉', heading);
            close.type = 'button';
            close.className = 'close';
            close.setAttribute('aria-label', '關閉功能列表');
            close.onclick = () => { setBossOpen(false); bossSummary.focus(); };
            featureBack = element('button', '返回功能列表', heading);
            featureBack.type = 'button';
            featureBack.className = 'close';
            featureBack.onclick = () => {
                const entry = featureView === 'logs' ? featureLogButton : featureView === 'filter' ? featureFilterButton : featureBossButton;
                setFeatureView('menu');
                entry.focus();
            };
            bossNotice = element('p', null, panel);
            bossNotice.className = 'notice';
            bossNotice.setAttribute('role', 'status');
            bossList = element('div', null, panel);
            bossList.className = 'list';
            featureMenu = element('div', null, panel);
            featureMenu.className = 'features';
            featureBossButton = element('button', 'BOSS 紀錄', featureMenu);
            featureBossButton.type = 'button';
            featureBossButton.onclick = () => { setFeatureView('boss'); featureBack.focus(); };
            featureLogButton = element('button', '個人日誌', featureMenu);
            featureLogButton.type = 'button';
            featureLogButton.onclick = () => { setFeatureView('logs'); featureBack.focus(); };
            featureFilterButton = element('button', '物品篩選清單', featureMenu);
            featureFilterButton.type = 'button';
            featureFilterButton.onclick = () => { setFeatureView('filter'); featureBack.focus(); };
            const ownershipLabel = element('label', '顯示倉庫標記 ', featureMenu);
            ownershipLabel.title = '預設開啟；此瀏覽器共用設定，只控制「倉」顯示，不影響篩選 ★ 或資料保存。';
            ownershipToggle = element('input', null, ownershipLabel); ownershipToggle.type = 'checkbox';
            ownershipToggle.setAttribute('aria-label', '顯示倉庫標記');
            const ownershipStatus = element('p', null, featureMenu);
            ownershipStatus.setAttribute('role', 'status'); ownershipStatus.setAttribute('aria-label', '倉庫標記設定狀態');
            ownershipToggle.onchange = () => {
                try { setItemOwnershipEnabled(ownershipToggle.checked); ownershipStatus.textContent = '倉庫標記設定已保存。'; }
                catch (error) { ownershipStatus.textContent = error.message; }
                ownershipToggle.checked = itemOwnershipEnabled();
            };
            updateNotice = element('p', null, featureMenu);
            updateNotice.setAttribute('role', 'status');
            updateLink = element('a', '前往更新（安裝後重新整理遊戲）', featureMenu);
            updateLink.href = UPDATE_URL;
            updateLink.target = '_blank';
            updateLink.rel = 'noopener noreferrer';
            updateLink.style.color = '#99e7b5';
            updateButton = element('button', '檢查更新（每小時一次）', featureMenu);
            updateButton.type = 'button';
            updateButton.onclick = () => { void checkForUpdates(); };
            featureLogPanel = element('div', null, panel);
            featureLogPanel.className = 'logs';
            featureFilterPanel = element('div', null, panel);
            featureFilterPanel.className = 'logs';
            const viewport = bossViewport();
            let saved = null;
            try { saved = JSON.parse(localStorage.getItem(BOSS_POSITION_KEY) || 'null'); } catch {}
            positionBossLauncher(saved && finite(saved.x) && finite(saved.y)
                ? saved : { x: viewport.width - 96, y: 76 });
            setBossOpen(false);
            bindBossLauncher();
        }
        bossRoot.host.hidden = false;
        ownershipToggle.checked = itemOwnershipEnabled();
        const rows = bossAlerts();
        const ready = rows.filter(row => row.status === 'ready' || row.status === 'spawned').length;
        const title = ready ? `功能 · ${ready}` : '功能';
        if (bossSummary.textContent !== title) bossSummary.textContent = title;
        bossSummary.setAttribute('aria-label', `功能列表，BOSS ${ready} 隻可前往`);
        renderUpdateNotice();
        const bossLabel = ready ? `BOSS 紀錄（${ready} 隻可前往）` : 'BOSS 紀錄';
        if (featureBossButton.textContent !== bossLabel) featureBossButton.textContent = bossLabel;
        const notices = {
            pending: '已交給遊戲處理，請留意進圖確認視窗。',
            arrived: '已抵達。是否開始掛機由你自行決定。',
            unconfirmed: '尚未確認抵達，請查看遊戲提示；不會自動重試。',
            failed: '前往未完成，請查看遊戲狀態後再試。'
        };
        const notice = notices[bossTravel?.status] || (!bossNativeButtons.size
            ? '請先開啟一次遊戲地圖頁以啟用前往。倒數結束僅提醒。'
            : '倒數結束僅提醒；手動按前往才會切圖。');
        if (bossNotice.textContent !== notice) bossNotice.textContent = notice;
        const key = JSON.stringify([activeCharacterId, rows]);
        if (key === bossRenderKey) return;
        bossRenderKey = key;
        // Keep focused travel controls stable while only the countdown changes.
        const keys = `${activeCharacterId}|${rows.map(row => `${row.map}:${row.mob}`).join('|')}`;
        if (bossList.dataset.keys !== keys) {
            bossList.replaceChildren();
            bossList.dataset.keys = keys;
            for (const row of rows) {
                const article = element('article', null, bossList);
                const content = element('div', null, article);
                element('b', row.name, content);
                element('small', row.mapName, content);
                element('strong', null, content);
                const button = element('button', '前往', article);
                button.type = 'button';
                const id = activeCharacterId;
                button.onclick = event => { travelToBoss(row.map, id, event); renderBossAlerts(); };
            }
        }
        rows.forEach((row, index) => {
            const article = bossList.children[index];
            article.className = row.status;
            const labels = { unknown: '等待遊戲同步首領時間', stale: '時間資料已過期，請開啟地圖頁更新',
                ready: '可挑戰', spawned: '首領已重生' };
            const label = row.estimatedReady ? '倒數已到，請前往確認' : labels[row.status] ||
                `剩餘 ${Math.floor(row.remainingSeconds / 60)} 分 ${row.remainingSeconds % 60} 秒`;
            const status = article.querySelector('strong');
            if (status.textContent !== label) status.textContent = label;
            const button = article.querySelector('button');
            button.disabled = !row.canTravel;
            button.title = row.canTravel ? `前往${row.mapName}` : '等待首領時間、原遊戲按鈕或前往結果';
        });
        layoutBossPopup();
    }

    const originalFetch = window.fetch;

    if (typeof originalFetch === 'function') {
        window.fetch = function (...args) {
            const requestUrl = typeof args[0] === 'string' || args[0] instanceof URL ? args[0] : args[0]?.url;
            if (isGameRequest(requestUrl)) {
                const sequence = ++marketSyncSequence;
                if (typeof args[1]?.body === 'string') captureMarketRequest(args[1].body, sequence);
                else if (typeof args[0]?.clone === 'function') {
                    try { args[0].clone().text().then(body => captureMarketRequest(body, sequence)).catch(() => {}); } catch {}
                }
            }
            const sequence = ++requestSequence;
            const itemOwner = activeCharacterId;
            const result = Reflect.apply(
                originalFetch,
                this,
                args
            );

            const url =
                typeof args[0] === 'string' ||
                args[0] instanceof URL
                    ? args[0]
                    : args[0]?.url;

            if (isGameRequest(url)) {
                result.then(response => {
                    try {
                        if (!response.ok) {
                            invalidateItemSession(itemOwner, sequence);
                            return;
                        }

                        response
                            .clone()
                            .json()
                            .then(data => ingest(data, sequence))
                            .catch(() => invalidateItemSession(itemOwner, sequence));
                    } catch { invalidateItemSession(itemOwner, sequence); }
                }, () => invalidateItemSession(itemOwner, sequence));
            }

            return result;
        };
    }

    const originalOpen =
        XMLHttpRequest.prototype.open;

    const originalSend =
        XMLHttpRequest.prototype.send;

    const trackedRequests = new WeakMap();

    XMLHttpRequest.prototype.open = function (...args) {
        const result = Reflect.apply(
            originalOpen,
            this,
            args
        );

        trackedRequests.set(
            this,
            isGameRequest(args[1])
        );

        return result;
    };

    XMLHttpRequest.prototype.send = function (...args) {
        if (trackedRequests.get(this)) {
            captureMarketRequest(args[0]);
            const sequence = ++requestSequence;
            const itemOwner = activeCharacterId;
            for (const type of ['error', 'abort', 'timeout']) {
                this.addEventListener(type, () => invalidateItemSession(itemOwner, sequence), { once: true });
            }
            this.addEventListener(
                'load',
                () => {
                    try {
                        if (
                            this.status < 200 ||
                            this.status >= 300
                        ) {
                            invalidateItemSession(itemOwner, sequence);
                            return;
                        }

                        const data =
                            this.responseType === 'json'
                                ? this.response
                                : JSON.parse(this.responseText);

                        ingest(data, sequence);
                    } catch { invalidateItemSession(itemOwner, sequence); }
                },
                { once: true }
            );
        }

        return Reflect.apply(
            originalSend,
            this,
            args
        );
    };

    function element(tag, text, parent) {
        const node = document.createElement(tag);

        if (text != null) {
            node.textContent = String(text);
        }

        if (parent) {
            parent.append(node);
        }

        return node;
    }

    function tick() {
        try {
            renderNextLevelEstimate();
            renderKnowledgeReminder();
            renderBossAlerts();
            renderFavoriteMaps();
            mountMarketButtons();
            if (!marketObserver && typeof MutationObserver === 'function' && document.body) {
                marketObserver = new MutationObserver(mountMarketButtons);
                marketObserver.observe(document.body, { childList: true, subtree: true, characterData: true });
            }
            void refreshPersonalLogsIfNeeded();

            if (
                Date.now() - lastCatalogRead >
                15000
            ) {
                lastCatalogRead = Date.now();
                refreshCatalog();
            }
        } catch (error) {
            console.error(
                '[Maple Training] Render failed',
                error
            );
        }
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', () => { void checkForUpdates(); }, { once: true });
        document.addEventListener(
            'DOMContentLoaded',
            tick,
            { once: true }
        );
    } else {
        tick();
        void checkForUpdates();
    }

    window.addEventListener('storage', event => {
        if (event.key !== null && event.key !== MARKET_RATE_KEY && event.key !== MARKET_CACHE_KEY) return;
        if (event.key === null || event.key === MARKET_CACHE_KEY) {
            try {
                const stored = JSON.parse(localStorage.getItem(MARKET_CACHE_KEY) || '{}');
                marketCache = stored && typeof stored === 'object' && !Array.isArray(stored) ? stored : {};
            } catch { marketCache = {}; }
        }
        mountMarketButtons();
    });
    setInterval(tick, 2000);
    setInterval(mountMarketButtons, 1000);
    setInterval(renderBossAlerts, 1000);
    setInterval(renderFavoriteMaps, 1000);
    setInterval(() => { void cleanupPersonalLogs().catch(() => {}); }, PERSONAL_LOG_CLEANUP_INTERVAL_MS);
    void cleanupPersonalLogs().catch(() => {});

    console.info(
        `[Maple Training] V${VERSION} initialized`
    );
})();
