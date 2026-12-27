// ==UserScript==
// @name         楓葉練功分析助手
// @namespace    local.maple.training
// @version      1.14.0
// @description  Adaptive training recommendation and persistent combat analytics
// @match        https://play.szg08.com/game/*
// @run-at       document-start
// @grant        none
// @sandbox      raw
// @updateURL    https://raw.githubusercontent.com/harriesshen/maple-training-assistant-releases/release/maple-training-assistant.user.js
// @downloadURL  https://raw.githubusercontent.com/harriesshen/maple-training-assistant-releases/release/maple-training-assistant.user.js
// ==/UserScript==

(function () {
    'use strict';

    const VERSION = '1.14.0';
    const SAMPLE_MS = 60000;
    const HOUR_MS = 3600000;
    const DB_NAME = 'maple-training-history';
    const STORE = 'samples';
    const SETTINGS_KEY = 'maple-training-settings-v14';

    const DEFAULT_SETTINGS = {
        autoCalibration: true,
        minHitRate: 90,
        levelGap: 5,
        minMeasuredMinutes: 5,
        damage: 1000,
        targets: 3,
        uptime: 100,
        expMultiplier: 1,
        attackType: 0,
        int: 0,
        luk: 0,
        hitOverride: -1,
        remainingXp: 0
    };

    let activeCharacterId = null;
    let settings = { ...DEFAULT_SETTINGS };
    let lockState = 'Waiting';
    let lockRelease = null;
    let lockGeneration = 0;
    let requestSequence = 0;
    let acceptedSequence = 0;
    let latestIngestSequence = 0;
    const syncClocks = new Map();
    let panelOpen = false;
    const channel = typeof BroadcastChannel === 'function'
        ? new BroadcastChannel('maple-training-history-v141') : null;
    let character = null;
    let catalog = null;
    let catalogRaw = null;
    let catalogIndex = new Map();
    let monsterIndex = new Map();

    let history = [];
    let historyRevision = 0;
    let storageStatus = 'Initializing';
    let writeQueue = Promise.resolve();

    let root = null;
    let dirty = true;
    let activeTab = 'smart';
    let observed = 0;
    let lastCatalogRead = 0;

    let first = null;
    let last = null;
    let sampleStart = null;
    let samplePrevious = null;
    let sampleDiagnostics = null;

    let analysisCache = null;
    let analysisCacheKey = null;

    const fields = {};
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

    function recordCharacterId(record) {
        const id = record.characterId ?? parseSignature(record)?.id;
        return id == null ? null : String(id);
    }

    function characterRecords(id = activeCharacterId, records = history) {
        return id === null ? [] : records.filter(r =>
            recordCharacterId(r) === id && validRecord(r));
    }

    function defaultSettings(c) {
        const job = String(c?.job ?? '').toLowerCase();
        const magicJob = /mage|magician|wizard|cleric|priest|bishop|sorcerer|法師|僧侶|祭司|主教/.test(job) ||
            job === 'ice' || positive(c?.skills?.mage_attack);
        return { ...DEFAULT_SETTINGS, attackType: magicJob ? 1 : 0 };
    }

    function settingsKey(id) {
        return SETTINGS_KEY + ':character:' + encodeURIComponent(id);
    }

    function loadSettings(c) {
        try {
            const saved = JSON.parse(
                localStorage.getItem(settingsKey(characterId(c))) || '{}'
            );

            const result = defaultSettings(c);

            for (const key of Object.keys(result)) {
                if (typeof result[key] === 'boolean') {
                    if (typeof saved[key] === 'boolean') {
                        result[key] = saved[key];
                    }
                } else if (finite(saved[key])) {
                    result[key] = saved[key];
                }
            }

            result.minHitRate = clamp(
                result.minHitRate, 0, 100
            );

            result.levelGap = clamp(
                result.levelGap, 0, 999
            );

            result.minMeasuredMinutes = clamp(
                result.minMeasuredMinutes, 1, 60
            );

            result.damage = Math.max(1, result.damage);
            result.targets = clamp(result.targets, 1, 100);
            result.uptime = clamp(result.uptime, 1, 100);

            result.expMultiplier = clamp(
                result.expMultiplier, 0.01, 100
            );

            result.attackType =
                result.attackType === 1 ? 1 : 0;

            result.hitOverride = clamp(
                result.hitOverride, -1, 100
            );

            result.remainingXp = Math.max(
                0, result.remainingXp
            );

            return result;
        } catch {
            return defaultSettings(c);
        }
    }

    function saveSettings() {
        if (!activeCharacterId) return;
        try {
            localStorage.setItem(
                settingsKey(activeCharacterId),
                JSON.stringify(settings)
            );
        } catch {}
    }

    function durationText(ms) {
        if (!finite(ms) || ms < 0) {
            return '—';
        }

        const seconds = Math.floor(ms / 1000);

        return [
            Math.floor(seconds / 3600),
            Math.floor(seconds % 3600 / 60),
            seconds % 60
        ].map(
            n => String(n).padStart(2, '0')
        ).join(':');
    }

    function etaText(xp, rate) {
        if (!positive(xp) || !positive(rate)) {
            return '—';
        }

        const minutes = Math.ceil(xp / rate * 60);

        const hours = Math.floor(minutes / 60);
        const rest = minutes % 60;

        return hours > 0
            ? `${hours} 小時 ${rest} 分`
            : `${rest} 分鐘`;
    }

    function stableValue(value) {
        if (Array.isArray(value)) {
            return value.map(stableValue);
        }

        if (value && typeof value === 'object') {
            return Object.fromEntries(
                Object.keys(value)
                    .sort()
                    .map(key => [
                        key,
                        stableValue(value[key])
                    ])
            );
        }

        return value;
    }

    function characterSignature(c) {
        const abilities = c.abilities || {};

        return JSON.stringify(stableValue({
            id: c.id ?? c.name ?? null,
            job: c.job ?? null,
            level: c.lv ?? null,
            attackMin: abilities.attackMin ?? null,
            attackMax: abilities.attackMax ?? null,
            accuracy: abilities.accuracy ?? null,
            magicAttack: settings.attackType === 1 || defaultSettings(c).attackType === 1
                ? magicAttack(c) : abilities.magicAttack ?? null,
            attackInterval: c.attackInterval ?? null,
            stats: c.stats ?? null,
            attackSkill: c.attackSkill ?? null,
            skills: c.skills ?? null,
            ...(c.equipment != null ? { equipment: c.equipment } : {})
        }));
    }

    function energyConfiguration(value) {
        const { attackMin, attackMax, accuracy, ...configuration } = value;
        return JSON.stringify(stableValue(configuration));
    }

    const TRACKED_BUFFS = ['物攻藥水', '衝鋒', '極速指虎', '蓄能激發'];

    function readBuffPanel() {
        if (document.hidden || typeof document.querySelector !== 'function') return null;
        const panel = document.querySelector('#activeBuffs');
        if (!panel || panel.isConnected === false || panel.hidden ||
            panel.getAttribute('aria-hidden') === 'true') return null;
        const list = panel.querySelector('.active-buff-list');
        if (!list) return null;
        const buffs = {};
        const otherBuffs = [];
        for (const item of list.querySelectorAll(':scope > .active-buff')) {
            const labels = Array.from(item.children).filter(child => child.tagName === 'SPAN' &&
                !child.classList.contains('active-buff-time'));
            if (labels.length !== 1) return null;
            const name = labels[0].textContent?.trim();
            if (!name) return null;
            const description = (item.getAttribute('title') || name).replace(/ · 剩餘 .*$/, '').trim();
            if (TRACKED_BUFFS.includes(name)) {
                if (Object.prototype.hasOwnProperty.call(buffs, name)) return null;
                buffs[name] = description;
            } else otherBuffs.push([name, description]);
        }
        return { buffs: stableValue(buffs), otherBuffs: JSON.stringify(otherBuffs.sort()), source: 'activeBuffs-names' };
    }

    function plainRecord(value) {
        return value !== null && typeof value === 'object' && !Array.isArray(value);
    }

    function syncEquipment(data) {
        const c = data.character;
        if (Object.prototype.hasOwnProperty.call(data, 'viewDelta')) {
            const delta = data.viewDelta;
            if (typeof c.id !== 'string' || !c.id.trim() || !delta || delta.version !== 1 || delta.characterId !== c.id ||
                typeof delta.parts?.gear !== 'string' || !delta.parts.gear.trim()) return null;
            return { source: 'viewDelta.parts.gear', version: 1, token: delta.parts.gear };
        }
        return plainRecord(c.equipment) ? c.equipment : null;
    }

    function readSyncBuffs(data) {
        const c = data.character;
        const owns = (object, key) => Object.prototype.hasOwnProperty.call(object, key);
        if (!owns(data, 'serverTime') && !['energyUntil', 'buffs', 'buffLevels', 'itemBuffs']
            .some(key => owns(c, key))) return undefined;
        const clock = data.serverTime;
        if (typeof c.id !== 'string' || !c.id.trim() || !positive(clock) || !['skills', 'buffs', 'buffLevels', 'buffMeta', 'itemBuffs', 'receivedBuffs', 'diseases']
            .every(key => plainRecord(c[key])) || Object.keys(c.receivedBuffs).length) return null;
        if (owns(data, 'viewDelta') && !syncEquipment(data)) return null;
        const expires = value => finite(value) && value >= 0;
        const level = c.skills.ms5110001 ?? 0;
        if (!Number.isInteger(level) || level < 0 || !expires(c.energyUntil) ||
            (!level && c.energyUntil > clock)) return null;
        const buffs = {};
        const other = [];
        const untilByName = Object.fromEntries(TRACKED_BUFFS.map(name => [name, 0]));
        untilByName['蓄能激發'] = c.energyUntil;
        if (level > 0 && c.energyUntil > clock) buffs['蓄能激發'] = JSON.stringify({ skillId: 'ms5110001', level });
        const skillNames = { ms5001005: '衝鋒', ms5101006: '極速指虎' };
        for (const [id, until] of Object.entries(c.buffs)) {
            if (!expires(until)) return null;
            const name = Object.prototype.hasOwnProperty.call(skillNames, id) ? skillNames[id] : null;
            if (name) untilByName[name] = until;
            if (until <= clock) continue;
            const buffLevel = c.buffLevels[id];
            const meta = c.buffMeta[id];
            if (!Number.isInteger(buffLevel) || buffLevel <= 0 || !plainRecord(meta) ||
                meta.skillId !== id || meta.until !== until || meta.target !== c.id ||
                typeof meta.source !== 'string') return null;
            const description = JSON.stringify(stableValue({ skillId: id, level: buffLevel,
                effectClass: meta.effectClass ?? null, exclusiveGroup: meta.exclusiveGroup ?? null,
                source: meta.source, target: meta.target, participationEffective: meta.participationEffective ?? null }));
            if (name) buffs[name] = description;
            else other.push(['skill:' + id, description]);
        }
        for (const [id, item] of Object.entries(c.itemBuffs)) {
            if (!plainRecord(item) || !expires(item.until)) return null;
            if (id === 'i2002004') untilByName['物攻藥水'] = item.until;
            if (item.until <= clock) continue;
            if (!plainRecord(item.effects) || !Object.values(item.effects).every(finite)) return null;
            const description = JSON.stringify(stableValue({ itemId: id, effects: item.effects }));
            if (id === 'i2002004') buffs['物攻藥水'] = description;
            else other.push(['item:' + id, description]);
        }
        for (const [id, disease] of Object.entries(c.diseases)) {
            if (!plainRecord(disease) || !expires(disease.until)) return null;
            if (disease.until > clock) other.push(['disease:' + id,
                JSON.stringify(stableValue({ value: disease.value ?? null, map: disease.map ?? null }))]);
        }
        const equipment = syncEquipment(data);
        return {
            observation: { buffs: stableValue(buffs), otherBuffs: JSON.stringify(other.sort()), source: 'game-sync-buffs' },
            evidence: { serverTime: clock, characterId: c.id, energyLevel: level, untilByName,
                gearToken: equipment?.source === 'viewDelta.parts.gear' ? equipment.token : null }
        };
    }

    function validSyncEvidence(segment, signature) {
        if (segment.observation.source !== 'game-sync-buffs') return true;
        const evidence = segment.syncEvidence;
        if (!evidence || !positive(evidence.serverTime) || evidence.characterId !== signature.id ||
            !Number.isInteger(evidence.energyLevel) || evidence.energyLevel < 0 ||
            evidence.energyLevel !== (signature.skills?.ms5110001 ?? 0) || !plainRecord(evidence.untilByName)) return false;
        const equipment = signature.equipment;
        const summarized = equipment?.source === 'viewDelta.parts.gear';
        if (summarized && (equipment.version !== 1 || typeof equipment.token !== 'string' || !equipment.token.trim())) return false;
        const token = summarized ? equipment.token : null;
        if (evidence.gearToken !== token) return false;
        return TRACKED_BUFFS.every(name => {
            const until = evidence.untilByName[name];
            if (!finite(until) || until < 0) return false;
            const active = until > evidence.serverTime && (name !== '蓄能激發' || evidence.energyLevel > 0);
            return active === Object.prototype.hasOwnProperty.call(segment.observation.buffs, name);
        });
    }

    function confirmedEnergyPair(a, b, left, right) {
        if (settings.attackType !== 0 || !a || !b ||
            !['marauder', 'buccaneer'].includes(a.job) ||
            !Number.isInteger(a.skills?.ms5110001) || a.skills.ms5110001 <= 0 ||
            !a.equipment || typeof a.equipment !== 'object' ||
            energyConfiguration(a) !== energyConfiguration(b)) return false;
        if (!left || !right || left.source !== 'activeBuffs-name' || right.source !== left.source ||
            typeof left.active !== 'boolean' || typeof right.active !== 'boolean' ||
            left.active === right.active || typeof left.otherBuffs !== 'string' ||
            left.otherBuffs !== right.otherBuffs) return false;
        return [a, b].every(state => positive(state.attackMin) && positive(state.attackMax) &&
            state.attackMax >= state.attackMin && positive(state.accuracy));
    }

    function energyRecordMatches(record, current) {
        const old = parseSignature(record);
        if (!old || !Array.isArray(record.energyStates) || record.energyStates.length !== 2 ||
            !Array.isArray(record.energyEvidence) || record.energyEvidence.length !== 2) return false;
        const states = record.energyStates.map(signature => parseSignature({ signature }));
        const [a, b] = states;
        const [left, right] = record.energyEvidence;
        if (left?.signature !== record.energyStates[0] || right?.signature !== record.energyStates[1] ||
            !confirmedEnergyPair(a, b, left, right) ||
            energyConfiguration(old) !== energyConfiguration(a)) return false;
        const fields = ['attackMin', 'attackMax', 'accuracy'];
        const axis = fields.find(key => a[key] !== b[key]);
        if (!axis) return false;
        const weight = (old[axis] - a[axis]) / (b[axis] - a[axis]);
        if (!finite(weight) || weight < 0 || weight > 1 || fields.some(key => !finite(old[key]) ||
            Math.abs(old[key] - (a[key] + weight * (b[key] - a[key]))) > 1e-6)) return false;
        const key = JSON.stringify(stableValue(current));
        return states.some(state => JSON.stringify(stableValue(state)) === key);
    }

    function buffConfiguration(value) {
        const { attackMin, attackMax, accuracy, attackInterval, ...configuration } = value;
        return JSON.stringify(stableValue(configuration));
    }

    function validBuffObservation(observation) {
        if (!observation || !['activeBuffs-names', 'game-sync-buffs'].includes(observation.source) || !observation.buffs ||
            typeof observation.buffs !== 'object' || Array.isArray(observation.buffs) ||
            Object.entries(observation.buffs).some(([name, description]) => !TRACKED_BUFFS.includes(name) ||
                typeof description !== 'string' || !description.trim())) return false;
        try {
            const other = JSON.parse(observation.otherBuffs);
            return Array.isArray(other) && other.every(item => Array.isArray(item) && item.length === 2 &&
                item.every(value => typeof value === 'string' && value.length));
        } catch { return false; }
    }

    function validBuffSignature(value) {
        return value && positive(value.attackInterval) && finite(value.accuracy) && value.accuracy >= 0 &&
            ((positive(value.attackMin) && positive(value.attackMax) && value.attackMax >= value.attackMin) ||
                positive(value.magicAttack));
    }

    function confirmedBuffPair(a, b, left, right) {
        if (!validBuffSignature(a) || !validBuffSignature(b) || !validBuffObservation(left) ||
            !validBuffObservation(right) || !a.equipment || typeof a.equipment !== 'object' ||
            buffConfiguration(a) !== buffConfiguration(b) || left.source !== right.source ||
            left.otherBuffs !== right.otherBuffs) return false;
        const changed = TRACKED_BUFFS.filter(name => left.buffs[name] !== right.buffs[name]);
        if (!changed.length) return false;
        if (changed.includes('蓄能激發') && (!Number.isInteger(a.skills?.ms5110001) || a.skills.ms5110001 <= 0)) return false;
        if (a.attackInterval !== b.attackInterval && !changed.includes('極速指虎')) return false;
        if (['attackMin', 'attackMax', 'accuracy'].some(key => a[key] !== b[key]) &&
            !changed.some(name => ['物攻藥水', '衝鋒', '蓄能激發'].includes(name))) return false;
        return true;
    }

    function sameSamplingState(a, b) {
        const left = a.buffObservation;
        const right = b.buffObservation;
        if (a.key === b.key && JSON.stringify(left) === JSON.stringify(right)) return true;
        return a.attackType === b.attackType && a.map === b.map &&
            a.sessionStartedAt === b.sessionStartedAt &&
            confirmedBuffPair(parseSignature(a), parseSignature(b), left, right);
    }

    function validatedBuffSegments(record) {
        const segments = record?.buffSegments;
        if (!Array.isArray(segments) || !segments.length || segments.length > 256 ||
            !positive(record.durationMs) || segments[0]?.signature !== record.signature) return null;
        let total = 0;
        let previous = null;
        const seen = new Map();
        for (let index = 0; index < segments.length; index++) {
            const segment = segments[index];
            const state = parseSignature(segment);
            if (!segment || !validBuffSignature(state) || !validBuffObservation(segment.observation) ||
                !validSyncEvidence(segment, state) ||
                !finite(segment.startActiveMs) || segment.startActiveMs < 0 || !finite(segment.endActiveMs) ||
                !finite(segment.durationMs) || segment.durationMs < 0 ||
                segment.endActiveMs - segment.startActiveMs !== segment.durationMs) return null;
            const observation = JSON.stringify(stableValue(segment.observation));
            if (seen.has(observation) && seen.get(observation) !== segment.signature) return null;
            seen.set(observation, segment.signature);
            if (previous && (previous.endActiveMs !== segment.startActiveMs ||
                !confirmedBuffPair(parseSignature(previous), state, previous.observation, segment.observation))) return null;
            previous = segment;
            total += segment.durationMs;
        }
        if (Math.abs(total - record.durationMs) > 1e-6 ||
            (finite(record.counters?.startActiveMs) && record.counters.startActiveMs !== segments[0].startActiveMs) ||
            (finite(record.counters?.endActiveMs) && record.counters.endActiveMs !== segments.at(-1).endActiveMs)) return null;
        return segments;
    }

    function buffRecordMatches(record, current) {
        const segments = validatedBuffSegments(record);
        const key = JSON.stringify(stableValue(current));
        return !!segments && segments.some(segment => segment.signature === key);
    }

    function historyBucketKey(record) {
        return JSON.stringify([record.signature, record.map,
            record.buffSegments?.map(segment => [segment.signature, segment.durationMs])]);
    }

    function combatParts(record, current) {
        if (!record || typeof record !== 'object') return [];
        const segmented = Object.prototype.hasOwnProperty.call(record, 'buffSegments');
        const segments = segmented ? validatedBuffSegments(record) : [record];
        if (!segments) return [];
        const parts = [];
        for (const segment of segments) {
            if (segment.durationMs === 0) continue;
            const old = historicalCharacter(segment, current || {});
            const map = catalogIndex.get(String(record.map));
            const descriptor = old && map && describeMap(map, old, false);
            if (!descriptor) return [];
            parts.push({ character: old, descriptor, durationMs: segment.durationMs });
        }
        return parts;
    }

    function predictCombatParts(parts, damageFactor, effectiveTargets) {
        if (!parts.length) return null;
        const predictions = parts.map(part => ({ ...part, prediction: predictMap(part.descriptor,
            part.character, { damage: averageAttack(part.character) * damageFactor, effectiveTargets }) }));
        if (predictions.some(part => !part.prediction || !positive(part.prediction.expPerHour))) return null;
        if (predictions.length === 1) return predictions[0].prediction;
        const duration = parts.reduce((sum, part) => sum + part.durationMs, 0);
        return Object.fromEntries(['expPerHour', 'killsPerHour', 'respawnCap'].map(key => [key,
            predictions.reduce((sum, part) => sum + part.prediction[key] * part.durationMs, 0) / duration]));
    }

    function combineSegmentForecasts(segments) {
        const timed = segments.filter(segment => segment.durationMs > 0);
        const duration = timed.reduce((sum, segment) => sum + segment.durationMs, 0);
        if (!duration) return null;
        const forecast = { forecastScope: 'observed-segments' };
        for (const key of ['estimatedExpPerHour', 'estimatedKillsPerHour', 'correctedExpPerHour',
            'correctedKillsPerHour', 'respawnCapExpPerHour']) {
            forecast[key] = timed.every(segment => finite(segment.prediction?.[key]) && segment.prediction[key] >= 0)
                ? timed.reduce((sum, segment) => sum + segment.prediction[key] * segment.durationMs, 0) / duration : null;
        }
        forecast.correctedXpPerKill = positive(forecast.correctedKillsPerHour) && finite(forecast.correctedExpPerHour)
            ? forecast.correctedExpPerHour / forecast.correctedKillsPerHour : null;
        return forecast;
    }

    function forecastSegments(record) {
        const segments = validatedBuffSegments(record);
        if (!segments) return null;
        return combineSegmentForecasts(segments.map(segment => ({ durationMs: segment.durationMs,
            prediction: segment.durationMs > 0
                ? predictionSnapshot({ ...historicalCharacter(segment, {}), map: record.map }) : null })));
    }

    function makeBuffSegment(snapshot, prediction) {
        return { signature: snapshot.signature, observation: snapshot.buffObservation,
            startActiveMs: snapshot.activeMs, endActiveMs: snapshot.activeMs, durationMs: 0, prediction,
            ...(snapshot.syncEvidence ? { syncEvidence: snapshot.syncEvidence } : {}) };
    }

    function parseSignature(record) {
        try {
            return JSON.parse(record.signature);
        } catch {
            return null;
        }
    }

    function mapName(id) {
        return catalogIndex.get(String(id))?.name ||
            history.find(
                r => String(r.map) === String(id)
            )?.mapName ||
            String(id ?? '—');
    }

    function magicAttack(c) {
        const value = c?.abilities?.magic ?? c?.abilities?.magicAttack;
        return positive(value) ? value : null;
    }

    function averageAttack(c) {
        if (settings.attackType === 1) {
            return magicAttack(c);
        }

        const min = c?.abilities?.attackMin;
        const max = c?.abilities?.attackMax;

        if (finite(min) && finite(max)) {
            return Math.max(1, (min + max) / 2);
        }

        return positive(max) ? max : 1;
    }

    function invalidateAnalysis() {
        analysisCache = null;
        analysisCacheKey = null;
        dirty = true;
    }

    const database = new Promise((resolve, reject) => {
        try {
            const request = indexedDB.open(DB_NAME, 1);

            request.onupgradeneeded = () => {
                const db = request.result;

                if (!db.objectStoreNames.contains(STORE)) {
                    const store = db.createObjectStore(
                        STORE,
                        {
                            keyPath: 'id',
                            autoIncrement: true
                        }
                    );

                    store.createIndex('map', 'map');
                    store.createIndex('signature', 'signature');
                    store.createIndex('createdAt', 'createdAt');
                }
            };

            request.onsuccess = () => {
                const db = request.result;

                db.onversionchange = () => {
                    db.close();
                    storageStatus = 'Version changed';
                    dirty = true;
                };

                resolve(db);
            };

            request.onerror = () => {
                reject(request.error);
            };

            request.onblocked = () => {
                storageStatus = 'Blocked';
                dirty = true;
            };
        } catch (error) {
            reject(error);
        }
    });

    async function loadHistory() {
        const db = await database;

        return new Promise((resolve, reject) => {
            const tx = db.transaction(STORE, 'readonly');

            const request = tx
                .objectStore(STORE)
                .getAll();

            request.onsuccess = () => {
                resolve(request.result);
            };

            request.onerror = () => {
                reject(request.error);
            };

            tx.onabort = () => {
                reject(tx.error);
            };
        });
    }

    async function saveSample(sample) {
        const db = await database;

        return new Promise((resolve, reject) => {
            const tx = db.transaction(STORE, 'readwrite');

            const request = tx
                .objectStore(STORE)
                .add(sample);

            tx.oncomplete = () => {
                resolve({
                    ...sample,
                    id: request.result
                });
            };

            tx.onerror = () => {
                reject(tx.error);
            };

            tx.onabort = () => {
                reject(tx.error);
            };
        });
    }

    const historyReady = loadHistory()
        .then(records => {
            history = records;
            historyRevision++;
            storageStatus = 'Ready';
            invalidateAnalysis();
        })
        .catch(error => {
            storageStatus = 'Unavailable';
            dirty = true;

            console.error(
                '[Maple Training] Database initialization failed',
                error
            );
        });

    function queueSample(sample) {
        writeQueue = writeQueue
            .then(() => historyReady)
            .then(async () => {
                const saved = await saveSample(sample);

                history.push(saved);
                channel?.postMessage({ type: "sample" });
                historyRevision++;

                storageStatus = 'Ready';
                invalidateAnalysis();
            })
            .catch(error => {
                storageStatus = 'Write failed';
                dirty = true;

                console.error(
                    '[Maple Training] Sample save failed',
                    error
                );
            });
    }

    async function syncHistory() {
        try {
            await writeQueue;
            const records = await loadHistory();
            const merged = new Map(history.map(r => [r.id, r]));
            for (const r of records) merged.set(r.id, r);
            history = [...merged.values()];
            historyRevision++;
            invalidateAnalysis();
        } catch (error) { console.warn('[Maple Training] History sync failed', error); }
    }
    if (channel) channel.onmessage = () => { void syncHistory(); };

    function releaseLock() {
        lockGeneration++;
        lockRelease?.();
        lockRelease = null;
        lockState = 'Waiting';
        resetSampling();
    }

    function acquireLock(id) {
        releaseLock();
        if (!id) return;
        if (!navigator.locks?.request) {
            lockState = 'Unsupported';
            dirty = true;
            return;
        }
        const generation = lockGeneration;
        lockState = 'Acquiring';
        navigator.locks.request('maple-training-sampling:' + id,
            { mode: 'exclusive', ifAvailable: true }, async lock => {
                if (generation !== lockGeneration || activeCharacterId !== id) return;
                if (!lock) { lockState = 'Busy'; dirty = true; return; }
                lockState = 'Active';
                resetSampling();
                dirty = true;
                void syncHistory();
                await new Promise(resolve => { lockRelease = resolve; });
            }).catch(error => {
                if (generation !== lockGeneration) return;
                lockState = 'Failed'; dirty = true;
                console.warn('[Maple Training] Lock failed', error);
            });
    }

    function switchCharacter(c) {
        const id = characterId(c);
        if (id === activeCharacterId) return id !== null;
        releaseLock();
        activeCharacterId = id;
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
        character = null;
        first = last = null;
        settings = id ? loadSettings(c) : { ...DEFAULT_SETTINGS };
        if (root) {
            root.host.remove(); root = null;
            for (const key of Object.keys(fields)) delete fields[key];
        }
        invalidateAnalysis();
        if (id) acquireLock(id);
        return id !== null;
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

            catalogIndex = new Map(
                data.maps.map(map => [
                    String(map.id),
                    map
                ])
            );

            monsterIndex = new Map(
                data.mobs.map(mob => [
                    String(mob.id),
                    mob
                ])
            );

            invalidateAnalysis();
        } catch (error) {
            console.warn(
                '[Maple Training] Catalog parsing failed',
                error
            );
        }
    }

    function hitModel(c, monster) {
        if (settings.hitOverride >= 0) {
            return settings.hitOverride / 100;
        }

        const evasion = monster.meta?.evasion;

        if (
            !finite(evasion) ||
            evasion < 0 ||
            !finite(monster.lv)
        ) {
            return null;
        }

        const difference = Math.max(
            0,
            monster.lv - Number(c.lv)
        );

        if (settings.attackType === 1) {
            const int = finite(c.stats?.int)
                ? c.stats.int
                : settings.int;

            const luk = finite(c.stats?.luk)
                ? c.stats.luk
                : settings.luk;

            const magicAccuracy =
                Math.floor(int / 10) +
                Math.floor(luk / 10);

            const required = Math.floor(
                (evasion + 1) *
                (1 + 0.04 * difference)
            );

            const minimum = Math.round(
                0.41 * required
            );

            const ratio = clamp(
                (magicAccuracy - minimum + 1) /
                (required - minimum + 1),
                0,
                1
            );

            return clamp(
                -0.7011618132 * ratio * ratio +
                1.702139835 * ratio,
                0,
                1
            );
        }

        const accuracy = c.abilities?.accuracy;

        if (!finite(accuracy)) {
            return null;
        }

        const required =
            (55.2 + 2.15 * difference) *
            evasion / 15;

        if (required === 0) {
            return 1;
        }

        return clamp(
            2 * accuracy / required - 1,
            0,
            1
        );
    }

    function describeMap(map, c, applyFilters = true) {
        const counts = map.spawns?.counts;

        const respawnMs = Number(
            map.spawns?.normalRespawnMs
        );

        if (!counts || !positive(respawnMs)) {
            return null;
        }

        if (
            applyFilters &&
            Number(map.minLevel) > Number(c.lv)
        ) {
            return null;
        }

        let totalXp = 0;
        let totalCount = 0;
        let totalHp = 0;
        let maxLevel = 0;
        let minHitRate = 1;

        const monsters = [];

        for (const [id, rawCount] of Object.entries(counts)) {
            const count = Number(rawCount);

            if (!positive(count)) {
                continue;
            }

            const monster = monsterIndex.get(String(id));

            if (!monster) {
                return null;
            }

            if (monster.isBoss) {
                continue;
            }

            if (
                !positive(monster.hp) ||
                !finite(monster.xp) ||
                monster.xp < 0 ||
                !finite(monster.lv)
            ) {
                return null;
            }

            const hitRate = hitModel(c, monster);

            if (
                hitRate === null ||
                hitRate <= 0
            ) {
                return null;
            }

            if (applyFilters) {
                if (
                    monster.lv >
                    Number(c.lv) + settings.levelGap
                ) {
                    return null;
                }

                if (
                    hitRate <
                    settings.minHitRate / 100
                ) {
                    return null;
                }
            }

            monsters.push({
                id: monster.id,
                name: monster.name,
                level: monster.lv,
                hp: monster.hp,
                xp: monster.xp,
                count,
                hitRate
            });

            totalXp += monster.xp * count;
            totalCount += count;
            totalHp += monster.hp * count;

            maxLevel = Math.max(
                maxLevel,
                monster.lv
            );

            minHitRate = Math.min(
                minHitRate,
                hitRate
            );
        }

        if (!totalCount || !totalXp) {
            return null;
        }

        return {
            id: map.id,
            name: map.name,
            monsters,
            totalXp,
            totalCount,
            totalHp,
            maxLevel,
            minHitRate,
            averageHp: totalHp / totalCount,
            averageXp: totalXp / totalCount,
            respawnMs,
            respawnCap:
                HOUR_MS / respawnMs *
                totalXp *
                settings.expMultiplier
        };
    }

    function predictMap(descriptor, c, model) {
        if (
            !descriptor ||
            !positive(c.attackInterval) ||
            !positive(model.damage) ||
            !positive(model.effectiveTargets)
        ) {
            return null;
        }

        let attempts = 0;

        for (const monster of descriptor.monsters) {
            const hits = Math.ceil(
                monster.hp / model.damage
            );

            attempts +=
                monster.count *
                hits /
                monster.hitRate;
        }

        if (!positive(attempts)) {
            return null;
        }

        const attackBudget =
            HOUR_MS /
            c.attackInterval *
            model.effectiveTargets;

        const attackCapacity =
            attackBudget / attempts;

        const respawnCapacity =
            HOUR_MS / descriptor.respawnMs;

        const cycles = Math.min(
            attackCapacity,
            respawnCapacity
        );

        return {
            expPerHour:
                cycles *
                descriptor.totalXp *
                settings.expMultiplier,

            killsPerHour:
                cycles *
                descriptor.totalCount,

            respawnCap:
                descriptor.respawnCap,

            bottleneck:
                attackCapacity < respawnCapacity
                    ? '攻擊'
                    : '重生',

            attempts,
            attackCapacity,
            respawnCapacity
        };
    }

    function validRecord(record) {
        return (
            record &&
            positive(record.durationMs) &&
            finite(record.xp) &&
            record.xp >= 0 &&
            record.map != null
        );
    }

    function sampleQuality(record) {
        if (!validRecord(record)) return {status:'excluded', reason:'invalid-record'};
        const c = record.counters;
        if (c && ((finite(c.startActiveMs) && finite(c.endActiveMs) && Math.abs(c.endActiveMs-c.startActiveMs-record.durationMs)>1) || (finite(c.startXp) && finite(c.endXp) && Math.abs(c.endXp-c.startXp-record.xp)>1))) return {status:'excluded', reason:'counter-mismatch'};
        const wall = record.diagnostics?.wallClockDurationMs;
        if (!positive(wall)) return {status:'legacy', reason:'missing-wall-clock'};
        if (record.durationMs > wall * 3 && record.durationMs-wall > 30000) return {status:'excluded', reason:'suspected-batch'};
        return {status:'accepted', reason:'ok'};
    }

    function usableRecord(record) { return sampleQuality(record).status !== 'excluded'; }

    function accuracySummary(records) {
        const errors = [];
        for (const r of records) {
            if (!usableRecord(r) || !positive(r.xp) || !positive(r.prediction?.correctedExpPerHour)) continue;
            const actual = r.xp * HOUR_MS / r.durationMs;
            errors.push(Math.abs(r.prediction.correctedExpPerHour / actual - 1));
        }
        return {count:errors.length, mape:errors.length ? errors.reduce((a,b)=>a+b,0)/errors.length : null, within10:errors.length ? errors.filter(e=>e<=0.1).length/errors.length : null};
    }

    function aggregateHistory(records) {
        const groups = new Map();

        for (const record of records) {
            if (!usableRecord(record)) {
                continue;
            }

            const key = String(record.map);

            if (!groups.has(key)) {
                groups.set(key, {
                    map: record.map,
                    mapName: record.mapName,
                    durationMs: 0,
                    xp: 0,
                    kills: 0,
                    killsDurationMs: 0,
                    pairedXp: 0,
                    count: 0,
                    latestAt: 0
                });
            }

            const group = groups.get(key);

            group.durationMs += record.durationMs;
            group.xp += record.xp;
            group.count++;

            if (
                finite(record.kills) &&
                record.kills >= 0
            ) {
                group.kills += record.kills;
                group.pairedXp += record.xp;

                group.killsDurationMs +=
                    record.durationMs;
            }

            group.latestAt = Math.max(
                group.latestAt,
                Number(record.createdAt) || 0
            );
        }

        return Array.from(groups.values())
            .map(group => ({
                ...group,
                expPerKill: group.kills > 0 ? group.pairedXp / group.kills : null,

                expPerHour:
                    group.xp *
                    HOUR_MS /
                    group.durationMs,

                killsPerHour:
                    group.killsDurationMs > 0
                        ? group.kills *
                          HOUR_MS /
                          group.killsDurationMs
                        : null
            }))
            .sort(
                (a, b) => b.expPerHour - a.expPerHour
            );
    }

    function recordAttackType(record) {
        if (record.attackType === 0 || record.attackType === 1) return record.attackType;
        const mode = record.prediction?.modelParams?.attackType;
        if (mode === 0 || mode === 1) return mode;
        return defaultSettings(parseSignature(record)).attackType;
    }

    function currentHistory(c) {
        if (!c) return [];
        const signature = characterSignature(c);
        const currentSignature = JSON.parse(signature);
        const legacySignature = { ...currentSignature };
        legacySignature.magicAttack = null;
        const legacyKey = JSON.stringify(stableValue(legacySignature));
        return characterRecords(characterId(c)).filter(record => {
            if (!usableRecord(record) || recordAttackType(record) !== settings.attackType) return false;
            if (Object.prototype.hasOwnProperty.call(record, 'buffSegments')) return buffRecordMatches(record, currentSignature);
            if (record.signature === signature || energyRecordMatches(record, currentSignature)) return true;
            const old = parseSignature(record);
            // Legacy measurements remain visible, but unknown magic cannot train the model.
            return settings.attackType === 1 && old && old.magicAttack == null &&
                JSON.stringify(stableValue(old)) === legacyKey;
        });
    }

    function comparableHistory(c) {
        const currentSignature = c ? JSON.parse(characterSignature(c)) : null;
        const exact = currentHistory(c);

        const exactDuration = exact.reduce(
            (sum, record) =>
                sum + record.durationMs,
            0
        );

        const related = characterRecords(characterId(c)).filter(record => {
            if (!usableRecord(record) || recordAttackType(record) !== settings.attackType) {
                return false;
            }

            if (Object.prototype.hasOwnProperty.call(record, 'buffSegments')) return buffRecordMatches(record, currentSignature);
            if (energyRecordMatches(record, currentSignature)) return true;
            const old = parseSignature(record);

            if (!old) {
                return false;
            }

            if (
                old.id !== (c.id ?? c.name ?? null) ||
                old.job !== c.job
            ) {
                return false;
            }

            if (
                Math.abs(
                    Number(old.level) -
                    Number(c.lv)
                ) > 3
            ) {
                return false;
            }

            if (
                JSON.stringify(stableValue(old.skills)) !==
                JSON.stringify(stableValue(c.skills ?? null))
            ) {
                return false;
            }

            const oldAttack = settings.attackType === 1
                ? (positive(old.magicAttack) ? old.magicAttack : null)
                : (Number(old.attackMin) + Number(old.attackMax)) / 2;

            if (!positive(oldAttack)) {
                return false;
            }

            const currentAttack = averageAttack(c);
            if (!positive(currentAttack)) return false;
            const attackRatio = currentAttack / oldAttack;

            if (
                attackRatio < 0.8 ||
                attackRatio > 1.25
            ) {
                return false;
            }

            if (!positive(old.attackInterval)) {
                return false;
            }

            const intervalRatio =
                c.attackInterval /
                old.attackInterval;

            return (
                intervalRatio >= 0.8 &&
                intervalRatio <= 1.25
            );
        });

        return {
            records: related,
            mode: related.length
                ? '相同及相近角色能力'
                : '無歷史樣本'
        };
    }

    function historicalCharacter(record, current) {
        const old = parseSignature(record);

        if (!old) {
            return null;
        }

        return {
            id: old.id,
            job: old.job,
            lv: old.level,
            attackInterval: old.attackInterval,
            stats: old.stats || current.stats,
            skills: old.skills,
            ...(old.equipment != null ? { equipment: old.equipment } : {}),

            abilities: {
                attackMin: old.attackMin,
                attackMax: old.attackMax,
                accuracy: old.accuracy,
                magicAttack: positive(old.magicAttack) ? old.magicAttack : null
            }
        };
    }

    function buildTrainingGroups(c, records) {
        const groups = new Map();

        for (const record of records) {
            const key = historyBucketKey(record);

            if (!groups.has(key)) {
                groups.set(key, []);
            }

            groups.get(key).push(record);
        }

        const training = [];

        for (const groupRecords of groups.values()) {
            const record = groupRecords[0];

            const oldCharacter = historicalCharacter(
                record,
                c
            );

            const map = catalogIndex.get(
                String(record.map)
            );

            if (!oldCharacter || !map) {
                continue;
            }

            const descriptor = describeMap(
                map,
                oldCharacter,
                false
            );

            if (!descriptor) {
                continue;
            }

            const aggregate = aggregateHistory(
                groupRecords
            )[0];

            if (
                !aggregate ||
                !positive(aggregate.expPerHour)
            ) {
                continue;
            }

            training.push({
                character: oldCharacter,
                descriptor,
                parts: combatParts(record, c),
                actual: aggregate.expPerHour,
                actualKills: aggregate.killsPerHour,
                durationMs: aggregate.durationMs,
                map: record.map
            });
        }

        return training;
    }

    function fitCombatModel(c) {
        const baseAttack = averageAttack(c);
        const missingMagicRecords = settings.attackType === 1
            ? currentHistory(c).filter(record => !positive(parseSignature(record)?.magicAttack)).length
            : 0;
        const inputStatus = !settings.autoCalibration ? 'manual' : settings.attackType !== 1 ? 'physical'
            : positive(baseAttack) ? 'magic-provisional' : 'missing-magic';

        const fallback = {
            missingMagicRecords,
            inputStatus,
            damage: settings.autoCalibration
                ? (positive(baseAttack) ? baseAttack * 2 : null)
                : settings.damage,

            effectiveTargets:
                settings.targets *
                settings.uptime / 100,

            source: settings.autoCalibration
                ? '基礎假設'
                : '手動設定',

            trainingMaps: 0,
            trainingMs: 0,
            fitError: null,
            candidates: [],
            calibrationMode: '無'
        };

        if (!settings.autoCalibration || !positive(baseAttack)) {
            return fallback;
        }

        const comparable = comparableHistory(c);

        const training = buildTrainingGroups(
            c,
            comparable.records
        );

        if (!training.length) {
            return fallback;
        }

        const candidates = [];

        const damageFactors = [
            0.5, 0.75, 1, 1.25,
            1.5, 1.75, 2, 2.25,
            2.5, 3, 3.5, 4,
            5, 6, 8
        ];

        const targetFactors = [
            0.25, 0.5, 0.75, 1,
            1.25, 1.5, 1.75, 2,
            2.25, 2.5, 2.75, 3,
            3.5, 4, 5, 6
        ];

        for (const damageFactor of damageFactors) {
            for (const effectiveTargets of targetFactors) {
                let weightedError = 0;
                let totalWeight = 0;
                let valid = true;

                for (const item of training) {
                    const prediction = predictCombatParts(item.parts, damageFactor, effectiveTargets);

                    if (
                        !prediction ||
                        !positive(prediction.expPerHour)
                    ) {
                        valid = false;
                        break;
                    }

                    const weight = Math.min(
                        item.durationMs / SAMPLE_MS,
                        15
                    );

                    const expError = Math.log(
                        prediction.expPerHour /
                        item.actual
                    );

                    let loss = expError * expError;

                    if (
                        positive(item.actualKills) &&
                        positive(prediction.killsPerHour)
                    ) {
                        const killsError = Math.log(
                            prediction.killsPerHour /
                            item.actualKills
                        );

                        loss =
                            killsError * killsError;
                    }

                    const relevance = abilityWeight(item.character, c);
                    weightedError += loss * weight * relevance;
                    totalWeight += weight * relevance;
                }

                if (!valid || !totalWeight) {
                    continue;
                }

                const dataLoss =
                    weightedError / totalWeight;

                const regularization =
                    0.003 *
                    Math.pow(
                        Math.log(damageFactor / 2),
                        2
                    ) +
                    0.003 *
                    Math.pow(
                        Math.log(effectiveTargets / 3),
                        2
                    );

                candidates.push({
                    damageFactor,
                    effectiveTargets,
                    dataLoss,
                    score: dataLoss + regularization
                });
            }
        }

        candidates.sort(
            (a, b) => a.score - b.score
        );

        const best = candidates[0];

        if (!best) {
            return fallback;
        }

        const plausible = candidates
            .filter(
                item =>
                    item.score <= best.score + 0.015
            )
            .slice(0, 24);

        const uniqueMaps = new Set(
            training.map(item => String(item.map))
        );

        return {
            missingMagicRecords,
            inputStatus,
            damage:
                baseAttack * best.damageFactor,

            damageFactor:
                best.damageFactor,

            effectiveTargets:
                best.effectiveTargets,

            source: '歷史資料校正',

            trainingMaps:
                uniqueMaps.size,

            trainingMs:
                training.reduce(
                    (sum, item) =>
                        sum + item.durationMs,
                    0
                ),

            fitError:
                Math.sqrt(best.dataLoss),

            candidates: plausible,

            calibrationMode:
                comparable.mode
        };
    }

    function predictRange(descriptor, c, model) {
        const predictions = [];

        for (const candidate of model.candidates || []) {
            const result = predictMap(
                descriptor,
                c,
                {
                    damage:
                        averageAttack(c) *
                        candidate.damageFactor,

                    effectiveTargets:
                        candidate.effectiveTargets
                }
            );

            if (result) {
                predictions.push(
                    result.expPerHour
                );
            }
        }

        if (!predictions.length) {
            return null;
        }

        return {
            low: Math.min(...predictions),
            high: Math.max(...predictions)
        };
    }

    function abilityWeight(old, current) {
        if (!old || old.job !== current.job) return 0;
        return Math.exp(-0.5 * Math.abs(Number(old.lv) - Number(current.lv))
            - 4 * Math.abs(Math.log(averageAttack(old) / averageAttack(current)))
            - 4 * Math.abs(Math.log(old.attackInterval / current.attackInterval)));
    }

    function forecastRates(analysis, c) {
        const current = analysis?.recommendations.find(item => String(item.id) === String(c?.map));
        return {
            raw: current?.prediction.expPerHour ?? null,
            corrected: current?.adjusted ?? null
        };
    }

    function localCorrection(descriptor, evidence, metric) {
        const own = evidence.filter(e => String(e.id) === String(descriptor.id) && positive(e[metric]));
        // Do not transfer residuals from unrelated maps without prospective evidence.
        const weight = own.reduce((sum,e) => sum + e.weight, 0);
        const logRatio = own.reduce((sum,e) => sum + e.weight * Math.log(e[metric]), 0);
        return {factor: weight ? clamp(Math.exp(logRatio / (0.2 + weight)), 0.2, 3) : 1,
            neighbors: own.length, weight, scope: own.length ? 'same-map' : 'neutral'};
    }

    function buildAnalysis(c) {
        if (
            !c ||
            !catalog ||
            !positive(c.attackInterval) ||
            !positive(Number(c.lv))
        ) {
            return null;
        }

        const key = JSON.stringify([
            characterSignature(c),
            historyRevision,
            settings
        ]);

        if (
            analysisCache &&
            analysisCacheKey === key
        ) {
            return analysisCache;
        }

        const model = fitCombatModel(c);

        const exactRecords = currentHistory(c);

        const actualGroups = aggregateHistory(
            exactRecords
        );

        const actualIndex = new Map(
            actualGroups.map(group => [
                String(group.map),
                group
            ])
        );

        const comparable = comparableHistory(c).records;
        const buckets = new Map();
        for (const record of comparable) {
            const key = historyBucketKey(record);
            if (!buckets.has(key)) buckets.set(key, []);
            buckets.get(key).push(record);
        }
        const evidence = [...buckets.values()].flatMap(records => {
            const group = aggregateHistory(records)[0];
            if (!group) return [];
            const old = historicalCharacter(records[0], c);
            const d = old && describeMap(catalogIndex.get(String(group.map)) || {}, old, false);
            const p = d && predictCombatParts(combatParts(records[0], c), model.damageFactor || 2, model.effectiveTargets);
            if (!p || !positive(p.killsPerHour) || !positive(p.expPerHour)) return [];
            const weight = Math.min(group.durationMs / SAMPLE_MS, 20) * abilityWeight(old,c);
            return [{id:d.id, weight, killRatio: positive(group.killsPerHour) ? clamp(group.killsPerHour/p.killsPerHour,0.2,3) : null,
                xpRatio: positive(group.expPerKill) ? clamp(group.expPerKill/(p.expPerHour/p.killsPerHour),0.2,3) : null}];
        });
        const recommendations = [];
        const theoretical = [];

        const measuredThreshold =
            settings.minMeasuredMinutes *
            SAMPLE_MS;

        for (const map of catalog.maps) {
            const descriptor = describeMap(
                map,
                c,
                true
            );

            if (!descriptor) {
                continue;
            }

            const prediction = predictMap(
                descriptor,
                c,
                model
            );

            if (!prediction) {
                continue;
            }

            const actual = actualIndex.get(
                String(map.id)
            );

            const range = predictRange(
                descriptor,
                c,
                model
            );

            const neutral = {factor:1,neighbors:0,weight:0};
            const killCorrection = settings.autoCalibration ? localCorrection(descriptor,evidence,'killRatio') : neutral;
            const xpCorrection = settings.autoCalibration ? localCorrection(descriptor,evidence,'xpRatio') : neutral;
            const adjustedKills = Math.min(HOUR_MS / descriptor.respawnMs * descriptor.totalCount, prediction.killsPerHour * killCorrection.factor);
            const adjustedXpPerKill = prediction.expPerHour / prediction.killsPerHour * xpCorrection.factor;
            const adjusted = Math.min(prediction.respawnCap, adjustedKills * adjustedXpPerKill);
            const correction = {factor: adjusted / prediction.expPerHour, neighbors: Math.max(killCorrection.neighbors,xpCorrection.neighbors), killCorrection, xpCorrection};
            let rate = adjusted;
            let source = model.trainingMaps > 0
                ? '校正預測'
                : '基礎預測';

            let confidence =
                Math.min(killCorrection.weight, xpCorrection.weight) >= 3
                    ? '中'
                    : '低';

            if (actual) {
                if (
                    actual.durationMs >=
                    measuredThreshold
                ) {
                    rate = actual.expPerHour;
                    source = '實測';
                    confidence = '較高';
                } else {
                    const weight = clamp(
                        actual.durationMs /
                        measuredThreshold,
                        0,
                        1
                    );

                    rate =
                        actual.expPerHour * weight +
                        adjusted *
                        (1 - weight);

                    source = '實測混合';
                    confidence = '中';
                }
            }

            const mapAccuracy = accuracySummary(comparable.filter(r => String(r.map) === String(map.id)));
            if (mapAccuracy.count >= 2 && mapAccuracy.mape > 0.20 && source !== '實測') confidence = '低';
            const result = {
                mapAccuracy,
                id: map.id,
                name: map.name,
                descriptor,
                prediction,
                actual: actual || null,
                rate,
                source,
                confidence,
                correction,
                adjusted,
                adjustedKills,
                adjustedXpPerKill,
                range
            };

            recommendations.push(result);

            theoretical.push({
                ...result,
                rate: prediction.expPerHour,
                source: '理論預測'
            });
        }

        recommendations.sort(
            (a, b) => b.rate - a.rate
        );

        theoretical.sort(
            (a, b) => b.rate - a.rate
        );

        analysisCache = {
            model,
            recommendations,
            theoretical,
            actualGroups,
            exactRecords,
            exploration: recommendations.filter(r => !r.actual || r.actual.durationMs < measuredThreshold).slice(0,3),
            totalMaps: catalog.maps.length,
            eligibleMaps: recommendations.length
        };

        analysisCacheKey = key;

        return analysisCache;
    }

    function makeSnapshot(c, buffObservation = null, syncEvidence = null) {
        const report = c?.sessionReport;

        if (
            !c ||
            !c.map ||
            !report ||
            !finite(report.activeMs) ||
            !finite(report.xp) ||
            report.activeMs < 0 ||
            report.xp < 0
        ) {
            return null;
        }

        const signature = characterSignature(c);

        return {
            key: JSON.stringify([
                signature,
                settings.attackType,
                c.map,
                report.startedAt ?? null
            ]),

            signature,
            buffObservation,
            syncEvidence,
            attackType: settings.attackType,
            characterId: c.id ?? c.name ?? null,
            job: c.job ?? null,
            level: c.lv ?? null,
            map: c.map,

            activeMs: report.activeMs,
            xp: report.xp,

            kills: finite(report.kills)
                ? report.kills
                : null,

            attackMin:
                c.abilities?.attackMin ?? null,

            attackMax:
                c.abilities?.attackMax ?? null,

            accuracy:
                c.abilities?.accuracy ?? null,

            magicAttack: magicAttack(c),

            attackInterval:
                c.attackInterval ?? null,

            sessionStartedAt:
                report.startedAt ?? null,

            capturedAt: Date.now(),
            monotonicAt: performance.now()
        };
    }

    function predictionSnapshot(c) {
        try {
            const analysis = buildAnalysis(c);

            if (!analysis) {
                return null;
            }

            const descriptor = describeMap(
                catalogIndex.get(String(c.map)) || {},
                c,
                false
            );

            if (!descriptor) {
                return null;
            }

            const prediction = predictMap(
                descriptor,
                c,
                analysis.model
            );

            if (!prediction) {
                return null;
            }

            const ranked = analysis.recommendations.find(r => String(r.id) === String(c.map));
            return {
                correctedExpPerHour: ranked?.adjusted ?? null,
                correctedKillsPerHour: ranked?.adjustedKills ?? null,
                correctedXpPerKill: ranked?.adjustedXpPerKill ?? null,
                predictedAt: Date.now(),
                estimatedExpPerHour:
                    prediction.expPerHour,

                estimatedKillsPerHour:
                    prediction.killsPerHour,

                respawnCapExpPerHour:
                    prediction.respawnCap,

                modelSource:
                    analysis.model.source,

                trainingMaps:
                    analysis.model.trainingMaps,

                modelParams: {
                    damage:
                        analysis.model.damage,

                    effectiveTargets:
                        analysis.model.effectiveTargets,

                    minHitRate:
                        settings.minHitRate,

                    expMultiplier:
                        settings.expMultiplier,

                    attackType:
                        settings.attackType,
                    magicAttack: magicAttack(c),
                    inputStatus: analysis.model.inputStatus
                }
            };
        } catch {
            return null;
        }
    }

    function resetSampling(snapshot = null, c = null) {
        sampleStart = snapshot;
        samplePrevious = snapshot;
        const prediction = snapshot && c ? predictionSnapshot(c) : null;
        sampleDiagnostics = snapshot ? {
            segments: [makeBuffSegment(snapshot, prediction)],
            responseCount: 1, intervalCount: 0, intervalTotalMs: 0, maxIntervalMs: 0,
            hiddenObserved: document.hidden, prediction
        } : null;
    }

    function counterReset(current, previous) {
        return (
            current.activeMs < previous.activeMs ||
            current.xp < previous.xp ||
            (
                current.kills !== null &&
                previous.kills !== null &&
                current.kills < previous.kills
            )
        );
    }

    function collectSample(current, c) {
        if (!current || lockState !== "Active" || characterId(c) !== activeCharacterId) {
            resetSampling();
            return;
        }

        if (
            !sampleStart ||
            !samplePrevious ||
            !sampleDiagnostics ||
            !sameSamplingState(samplePrevious, current) ||
            (sampleDiagnostics.segments.length >= 256 &&
                (samplePrevious.signature !== current.signature ||
                    JSON.stringify(samplePrevious.buffObservation) !== JSON.stringify(current.buffObservation))) ||
            sampleDiagnostics.segments.some(segment =>
                JSON.stringify(segment.observation) === JSON.stringify(current.buffObservation) &&
                segment.signature !== current.signature) ||
            counterReset(current, samplePrevious)
        ) {
            resetSampling(current, c);
            return;
        }

        const gap = Math.max(
            0,
            current.monotonicAt -
            samplePrevious.monotonicAt
        );

        sampleDiagnostics.responseCount++;
        sampleDiagnostics.intervalCount++;

        sampleDiagnostics.intervalTotalMs += gap;

        sampleDiagnostics.maxIntervalMs = Math.max(
            sampleDiagnostics.maxIntervalMs,
            gap
        );

        sampleDiagnostics.hiddenObserved =
            sampleDiagnostics.hiddenObserved ||
            document.hidden;

        const elapsed = current.activeMs - samplePrevious.activeMs;
        const segment = sampleDiagnostics.segments.at(-1);
        segment.durationMs += elapsed;
        segment.endActiveMs = current.activeMs;
        if (segment.signature !== current.signature ||
            JSON.stringify(segment.observation) !== JSON.stringify(current.buffObservation)) {
            sampleDiagnostics.segments.push(makeBuffSegment(current, predictionSnapshot(c)));
        }
        samplePrevious = current;

        const duration =
            current.activeMs -
            sampleStart.activeMs;

        if (duration < SAMPLE_MS) {
            return;
        }

        const gainedXp =
            current.xp -
            sampleStart.xp;

        const gainedKills =
            current.kills !== null &&
            sampleStart.kills !== null
                ? current.kills -
                  sampleStart.kills
                : null;

        const actualExp =
            gainedXp * HOUR_MS / duration;

        const prediction =
            sampleDiagnostics.prediction;

        const estimatedExp =
            prediction?.estimatedExpPerHour;

        const segmented = sampleDiagnostics.segments.every(segment => validBuffObservation(segment.observation));
        const sample = {
            schemaVersion: segmented ? (sampleDiagnostics.segments[0].observation.source === 'game-sync-buffs' ? 9 : 8) : 5,
            scriptVersion: VERSION,
            signature: sampleStart.signature,
            ...(segmented ? { buffSegments: sampleDiagnostics.segments.map(segment => ({ ...segment })),
                segmentedPrediction: combineSegmentForecasts(sampleDiagnostics.segments) } : {}),
            characterId: current.characterId,
            job: current.job,
            level: current.level,

            map: current.map,
            mapName: mapName(current.map),

            durationMs: duration,
            xp: gainedXp,
            kills: gainedKills,

            expPerHour: actualExp,

            killsPerHour:
                gainedKills !== null
                    ? gainedKills *
                      HOUR_MS /
                      duration
                    : null,

            attackMin: sampleStart.attackMin,
            attackMax: sampleStart.attackMax,
            accuracy: sampleStart.accuracy,
            attackType: current.attackType,
            magicAttack: sampleStart.magicAttack,
            attackInterval: sampleStart.attackInterval,

            startedAt: sampleStart.capturedAt,
            createdAt: current.capturedAt,

            sessionStartedAt:
                current.sessionStartedAt,

            counters: {
                startActiveMs:
                    sampleStart.activeMs,

                endActiveMs:
                    current.activeMs,

                startXp:
                    sampleStart.xp,

                endXp:
                    current.xp
            },

            diagnostics: {
                apiResponseCount:
                    sampleDiagnostics.responseCount,

                averageResponseIntervalMs:
                    sampleDiagnostics.intervalCount > 0
                        ? sampleDiagnostics.intervalTotalMs /
                          sampleDiagnostics.intervalCount
                        : null,

                maxResponseIntervalMs:
                    sampleDiagnostics.maxIntervalMs,

                wallClockDurationMs:
                    current.monotonicAt -
                    sampleStart.monotonicAt,

                longSample:
                    duration > SAMPLE_MS * 1.5,

                hiddenObserved:
                    sampleDiagnostics.hiddenObserved
            },

            prediction,

            predictionErrorPercent:
                positive(estimatedExp)
                    ? (actualExp - estimatedExp) /
                      estimatedExp * 100
                    : null,

            actualXpPerKill: positive(gainedKills) ? gainedXp / gainedKills : null,
            correctedPredictionErrorPercent: positive(prediction?.correctedExpPerHour) ? (actualExp / prediction.correctedExpPerHour - 1) * 100 : null,
            combat: {
                attackCount: null,
                hitCount: null,
                missCount: null,
                totalDamage: null,
                averageEffectiveDamage: null,
                averageTargetsPerAttack: null,
                partySize: null,
                expMultiplier: null
            }
        };

        // Include the just-finished sample in the next prediction only after its window ends.
        sample.quality = sampleQuality(sample);
        queueSample(sample);
        resetSampling(current, c);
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
    if (personalLogChannel) personalLogChannel.onmessage = () => { personalLogRevision++; dirty = true; };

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
                    if (!solo || typeof item.t !== 'string' || !item.t) { skipped++; continue; }
                    row.text = item.t;
                    if (type === 'battle') {
                        if (!Number.isSafeInteger(item.order) || item.order < 0 || item.order > cursor.order ||
                            item.eventId !== `${cursor.instanceId}:${cursor.epoch}:${item.order}`) { skipped++; continue; }
                        row.eventId = item.eventId;
                        row.order = item.order;
                    }
                }
                entries.push(row);
            }
            streams.push({ field, entries, token: delta.logs?.[field], prepend: delta.prepend?.[field] });
        }
        return { id: c.id, name: typeof c.name === 'string' ? c.name : c.id, serverTime: data.serverTime, streams, skipped };
    }

    function enqueuePersonalLogOperation(operation) {
        const result = personalLogQueue.then(operation).catch(error => {
            personalLogStatus = '日誌儲存或讀取失敗：' + (error?.message || 'Unknown error');
            personalLogRevision++;
            dirty = true;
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
            dirty = true;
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
            dirty = true;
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
            dirty = true;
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

    function ingest(data, sequence) {
        void observePersonalLogs(data).catch(() => {});
        observeListings(data, sequence);
        const c = data?.character;
        if (!c || sequence <= latestIngestSequence || sequence <= acceptedSequence) return;
        latestIngestSequence = sequence;
        const sync = readSyncBuffs(data);
        if (sync !== undefined) {
            const clock = syncClocks.get(c.id);
            if (positive(data.serverTime) && finite(clock) && data.serverTime < clock) return;
            if (sync) syncClocks.set(c.id, data.serverTime);
            const equipment = syncEquipment(data);
            const normalized = { ...data, character: { ...c, equipment: equipment ?? undefined } };
            finishIngest(normalized, sequence, sync?.observation ?? null, sync?.evidence ?? null);
            return;
        }
        if (document.hidden || typeof window.requestAnimationFrame !== 'function') {
            finishIngest(data, sequence);
            return;
        }
        // Observe after rendering and discard callbacks superseded by a newer synchronization.
        window.requestAnimationFrame(() => {
            if (sequence !== latestIngestSequence) return;
            const before = readBuffPanel();
            window.requestAnimationFrame(() => {
                if (sequence !== latestIngestSequence) return;
                const after = readBuffPanel();
                const observation = before && after && JSON.stringify(before) === JSON.stringify(after)
                    ? after : null;
                finishIngest(data, sequence, observation);
            });
        });
    }

    function finishIngest(data, sequence, buffObservation = null, syncEvidence = null) {
        if (sequence <= acceptedSequence) return;
        const c = data?.character;
        if (!c) return;
        acceptedSequence = sequence;
        if (!switchCharacter(c)) return;
        observeBossState(data, sequence);

        if (
            !c ||
            !positive(c.attackInterval) ||
            !c.map
        ) {
            first = null;
            last = null;
            resetSampling();
            dirty = true;
            return;
        }

        character = c;
        observed++;

        const snapshot = makeSnapshot(c, buffObservation, syncEvidence);

        if (!snapshot) {
            first = null;
            last = null;
            resetSampling();
            dirty = true;
            return;
        }

        if (
            !first ||
            !last ||
            !sameSamplingState(last, snapshot) ||
            counterReset(snapshot, last)
        ) {
            first = snapshot;
        }

        last = snapshot;

        try {
            collectSample(snapshot, c);
        } catch (error) {
            console.error(
                '[Maple Training] Sampling failed',
                error
            );
        }

        dirty = true;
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

    function layoutBossPopup() {
        if (!bossOpen) return;
        const viewport = bossViewport();
        const width = Math.min(featureView === 'logs' ? 760 : 340, Math.max(0, viewport.width - 16));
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
        featureBack.hidden = !bossOpen || view === 'menu';
        featureHeading.textContent = { boss: 'BOSS 紀錄', logs: '個人日誌' }[view] || '功能列表';
        bossPopup.setAttribute('aria-label', featureHeading.textContent);
        bossPopup.style.width = view === 'logs' ? '760px' : '340px';
        if (bossOpen && view === 'logs') {
            mountPersonalLogs(featureLogPanel);
            void refreshPersonalLogs();
        }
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
                const entry = featureView === 'logs' ? featureLogButton : featureBossButton;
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
            featureLogPanel = element('div', null, panel);
            featureLogPanel.className = 'logs';
            const viewport = bossViewport();
            let saved = null;
            try { saved = JSON.parse(localStorage.getItem(BOSS_POSITION_KEY) || 'null'); } catch {}
            positionBossLauncher(saved && finite(saved.x) && finite(saved.y)
                ? saved : { x: viewport.width - 96, y: 76 });
            setBossOpen(false);
            bindBossLauncher();
        }
        bossRoot.host.hidden = false;
        const rows = bossAlerts();
        const ready = rows.filter(row => row.status === 'ready' || row.status === 'spawned').length;
        const title = ready ? `功能 · ${ready}` : '功能';
        if (bossSummary.textContent !== title) bossSummary.textContent = title;
        bossSummary.setAttribute('aria-label', `功能列表，BOSS ${ready} 隻可前往`);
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
                            return;
                        }

                        response
                            .clone()
                            .json()
                            .then(data => ingest(data, sequence))
                            .catch(() => {});
                    } catch {}
                }, () => {});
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
            this.addEventListener(
                'load',
                () => {
                    try {
                        if (
                            this.status < 200 ||
                            this.status >= 300
                        ) {
                            return;
                        }

                        const data =
                            this.responseType === 'json'
                                ? this.response
                                : JSON.parse(this.responseText);

                        ingest(data, sequence);
                    } catch {}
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

    document.addEventListener(
        'visibilitychange',
        () => {
            if (
                document.hidden &&
                sampleDiagnostics
            ) {
                sampleDiagnostics.hiddenObserved = true;
            }

            dirty = true;
        }
    );

    function getLiveMetrics() {
        const duration =
            first && last
                ? Math.max(
                    0,
                    last.activeMs -
                    first.activeMs
                )
                : 0;

        const xp =
            first && last
                ? last.xp - first.xp
                : 0;

        const kills =
            first &&
            last &&
            first.kills !== null &&
            last.kills !== null
                ? last.kills - first.kills
                : null;

        return {
            duration,
            xp,
            kills,

            expPerHour:
                duration > 0
                    ? xp * HOUR_MS / duration
                    : null,

            killsPerHour:
                duration > 0 &&
                kills !== null
                    ? kills * HOUR_MS / duration
                    : null
        };
    }

    async function exportHistory(scope = 'all') {
        const id = activeCharacterId;
        if (scope === 'character' && !id) throw new Error('Character unavailable');
        const exportCharacter = character;
        const exportSettings = { ...settings };
        const exportAnalysis = character ? buildAnalysis(character) : null;
        await writeQueue;
        const allRecords = await loadHistory();
        const records = scope === 'character' ? characterRecords(id, allRecords) : allRecords;

        const analysis = exportAnalysis;

        const payload = {
            version: VERSION,
            scope,
            characterId: id,
            exportedAt: new Date().toISOString(),
            sampleDurationMs: SAMPLE_MS,
            sampleCount: records.length,
            settings: exportSettings,

            currentCharacter: exportCharacter
                ? {
                    signature:
                        characterSignature(exportCharacter),

                    job: exportCharacter.job,
                    level: exportCharacter.lv,
                    map: exportCharacter.map,
                    stats: exportCharacter.stats,
                    abilities: exportCharacter.abilities,
                    attackInterval: exportCharacter.attackInterval
                }
                : null,

            currentAnalysis: analysis
                ? {
                    model: analysis.model,
                    exploration: analysis.exploration.map(r => ({map:r.id,mapName:r.name,expPerHour:r.rate,confidence:r.confidence})),

                    recommendations:
                        analysis.recommendations
                            .slice(0, 20)
                            .map(item => ({
                                map: item.id,
                                mapName: item.name,
                                expPerHour: item.rate,
                                source: item.source,
                                confidence: item.confidence,

                                predictedExpPerHour:
                                    item.prediction.expPerHour,
                                adjustedExpPerHour: item.adjusted,
                                localCorrection: item.correction,
                                mapAccuracy: item.mapAccuracy,
                                adjustedKillsPerHour: item.adjustedKills,
                                adjustedXpPerKill: item.adjustedXpPerKill,
                                actualXpPerKill: item.actual?.expPerKill ?? null,

                                actualExpPerHour:
                                    item.actual?.expPerHour ??
                                    null,

                                measuredDurationMs:
                                    item.actual?.durationMs ??
                                    0,

                                predictionRange:
                                    item.range,

                                minHitRate:
                                    item.descriptor.minHitRate,

                                averageMonsterHp:
                                    item.descriptor.averageHp,

                                respawnCap:
                                    item.descriptor.respawnCap
                            }))
                }
                : null,

            qualitySummary: {excluded:records.filter(r=>!usableRecord(r)).length, legacy:records.filter(r=>sampleQuality(r).status==='legacy').length, accuracy:accuracySummary(records)},
            samples: records.map(r=>({...r,quality:sampleQuality(r)}))
        };

        const blob = new Blob(
            [JSON.stringify(payload, null, 2)],
            {
                type: 'application/json'
            }
        );

        const url = URL.createObjectURL(blob);

        const link = document.createElement('a');

        link.href = url;

        link.download =
            (scope === 'character' ? 'maple-training-character-' : 'maple-training-history-') +
            new Date().toISOString().slice(0, 10) +
            '.json';

        document.body.append(link);

        link.click();
        link.remove();

        setTimeout(() => {
            URL.revokeObjectURL(url);
        }, 1000);
    }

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

    function createMetric(parent, label, key) {
        const box = element('div', null, parent);

        box.className = 'metric';

        element('small', label, box);

        fields[key] = element(
            'strong',
            '—',
            box
        );
    }

    function createNumberField(
        parent,
        key,
        label,
        min,
        max,
        step = 1
    ) {
        const wrapper = element(
            'label',
            label,
            parent
        );

        const input = element(
            'input',
            null,
            wrapper
        );

        Object.assign(input, {
            type: 'number',
            min,
            max,
            step,
            value: settings[key]
        });

        input.addEventListener('change', () => {
            if (
                !input.checkValidity() ||
                input.value === ''
            ) {
                input.value = settings[key];
                return;
            }

            settings[key] = Number(input.value);

            saveSettings();
            invalidateAnalysis();
            resetSampling(last, character);
            render();
        });

        return input;
    }

    function createCheckbox(parent, key, label) {
        const wrapper = element(
            'label',
            label,
            parent
        );

        const input = element(
            'input',
            null,
            wrapper
        );

        input.type = 'checkbox';
        input.checked = settings[key];

        input.addEventListener('change', () => {
            settings[key] = input.checked;

            saveSettings();
            invalidateAnalysis();
            resetSampling(last, character);
            render();
        });

        return input;
    }

    function createTable(parent, key) {
        const wrapper = element(
            'div',
            null,
            parent
        );

        wrapper.className = 'table-wrapper';

        const table = element(
            'table',
            null,
            wrapper
        );

        fields[key + 'Head'] = element(
            'thead',
            null,
            table
        );

        fields[key + 'Rows'] = element(
            'tbody',
            null,
            table
        );
    }

    function setTableHeader(key, labels) {
        const head = fields[key + 'Head'];

        head.replaceChildren();

        const row = element(
            'tr',
            null,
            head
        );

        for (const label of labels) {
            element('th', label, row);
        }

        fields[key + 'Rows'].replaceChildren();
    }

    function addRow(key, values, current = false) {
        const row = element(
            'tr',
            null,
            fields[key + 'Rows']
        );

        if (current) {
            row.className = 'current';
        }

        for (const value of values) {
            element(
                'td',
                value ?? '—',
                row
            );
        }

        return row;
    }

    function mount() {
        if (root || !document.body) {
            return;
        }

        const host = element(
            'div',
            null,
            document.body
        );

        host.style.cssText = `
            position: fixed;
            right: 12px;
            bottom: 12px;
            z-index: 2147483647;
        `;

        root = host.attachShadow({
            mode: 'closed'
        });

        element('style', `
            :host {
                all: initial;
            }

            * {
                box-sizing: border-box;
            }

            button, input {
                font: inherit;
            }

            button {
                cursor: pointer;
                border: 0;
                border-radius: 7px;
                background: #285e60;
                color: #f2faf8;
                padding: 9px 12px;
            }

            button:hover {
                filter: brightness(1.15);
            }

            button:disabled {
                opacity: 0.5;
                cursor: wait;
            }

            button.active {
                background: #77d6a7;
                color: #14232e;
                font-weight: 700;
            }

            section {
                width: min(610px, 94vw);
                max-height: 83vh;
                overflow: auto;
                background: #14232e;
                color: #e7f0f3;
                border: 1px solid #49616c;
                border-radius: 12px;
                padding: 16px;
                font: 13px/1.6 system-ui, sans-serif;
                box-shadow: 0 8px 30px #0007;
                margin-top: 8px;
            }

            h3 {
                margin: 0 0 10px;
                font-size: 18px;
            }

            h4 {
                margin: 14px 0 8px;
                font-size: 15px;
            }

            p {
                margin: 8px 0;
                white-space: pre-line;
                overflow-wrap: anywhere;
            }

            small {
                color: #b3c8d0;
            }

            .metrics {
                display: grid;
                grid-template-columns: repeat(
                    2,
                    minmax(0, 1fr)
                );
                gap: 8px;
                margin: 12px 0;
            }

            .metric {
                background: #203540;
                border-radius: 8px;
                padding: 10px;
                min-width: 0;
            }

            .metric strong {
                display: block;
                font-size: 20px;
                font-variant-numeric: tabular-nums;
                overflow-wrap: anywhere;
            }

            .metric:first-child strong {
                color: #77d6a7;
            }

            .recommendation {
                border: 1px solid #49616c;
                border-radius: 9px;
                padding: 12px;
                margin: 12px 0;
                background: #1b303a;
            }

            .recommendation strong {
                display: block;
                font-size: 18px;
            }

            .recommendation .rate {
                font-size: 26px;
                color: #77d6a7;
                font-weight: 700;
            }

            .toolbar {
                display: flex;
                flex-wrap: wrap;
                gap: 6px;
                margin: 12px 0;
            }

            .progress {
                height: 8px;
                background: #354b56;
                border-radius: 8px;
                overflow: hidden;
                margin: 8px 0;
            }

            .progress-bar {
                height: 100%;
                width: 0%;
                background: #77d6a7;
                transition: width 0.2s;
            }

            .table-wrapper {
                overflow-x: auto;
            }

            table {
                width: 100%;
                border-collapse: collapse;
                font-size: 12px;
            }

            th, td {
                padding: 8px 5px;
                text-align: left;
                border-bottom: 1px solid #354b56;
                overflow-wrap: anywhere;
            }

            th {
                color: #b3c8d0;
            }

            tr.current {
                background: #24443e;
            }

            label {
                display: flex;
                align-items: center;
                justify-content: space-between;
                gap: 10px;
                margin: 8px 0;
            }

            input[type="number"] {
                width: 105px;
                background: #253b48;
                color: #fff;
                border: 1px solid #58707c;
                border-radius: 5px;
                padding: 6px;
            }

            input[type="checkbox"] {
                accent-color: #77d6a7;
                width: 17px;
                height: 17px;
            }

            details {
                border: 1px solid #354b56;
                border-radius: 8px;
                padding: 10px;
                margin: 12px 0;
            }

            summary {
                cursor: pointer;
                font-weight: 700;
            }

            .muted {
                color: #b3c8d0;
            }

            [hidden] {
                display: none !important;
            }
        `, root);

        const toggle = element(
            'button',
            '智慧練功分析',
            root
        );

        const panel = element(
            'section',
            null,
            root
        );

        panel.hidden = !panelOpen;

        toggle.onclick = () => {
            panel.hidden = !panel.hidden;
            panelOpen = !panel.hidden;
            dirty = true;
            render();
        };

        element(
            'h3',
            `智慧練功推薦助手 V${VERSION}`,
            panel
        );

        fields.status = element(
            'p',
            '等待角色資料…',
            panel
        );

        fields.storage = element(
            'small',
            '資料庫初始化中…',
            panel
        );

        const manager = element('div', null, panel);
        manager.className = 'recommendation';
        element('strong', '角色獨立管理', manager);
        fields.manager = element('p', '', manager);
        const bar = element('div', null, manager);
        bar.className = 'progress';
        fields.calibrationBar = element('div', null, bar);
        fields.calibrationBar.className = 'progress-bar';
        fields.nextMap = element('p', '', manager);
        const retry = element('button', '重新取得採樣權限', manager);
        retry.onclick = () => { if (lockState !== 'Active') acquireLock(activeCharacterId); };
        const exportOne = element('button', '匯出目前角色', manager);
        exportOne.onclick = async () => {
            exportOne.disabled = true;
            try { await exportHistory('character'); }
            catch (error) { alert('匯出失敗：' + error.message); }
            finally { exportOne.disabled = false; }
        };
        const metrics = element(
            'div',
            null,
            panel
        );

        metrics.className = 'metrics';

        createMetric(
            metrics,
            '即時實測 EXP/h',
            'actualExp'
        );

        createMetric(
            metrics,
            '目前地圖預測 EXP/h（校正後）',
            'predictedExp'
        );

        createMetric(
            metrics,
            '目前地圖原始預測 EXP/h',
            'rawPredictedExp'
        );

        createMetric(
            metrics,
            '即時 Kills/h',
            'actualKills'
        );

        createMetric(
            metrics,
            '有效戰鬥時間',
            'activeTime'
        );

        createMetric(
            metrics,
            '目前地圖歷史 EXP/h',
            'historicalExp'
        );

        createMetric(
            metrics,
            '預計升級時間',
            'levelEta'
        );

        const progress = element(
            'div',
            null,
            panel
        );

        progress.className = 'progress';

        fields.progressBar = element(
            'div',
            null,
            progress
        );

        fields.progressBar.className =
            'progress-bar';

        fields.sampleStatus = element(
            'small',
            '',
            panel
        );

        const toolbar = element(
            'div',
            null,
            panel
        );

        toolbar.className = 'toolbar';

        fields.tabButtons = {};

        const tabs = [
            ['smart', '智慧推薦'],
            ['actual', '實測排行'],
            ['estimate', '理論排行'],
            ['history', '歷史紀錄'],
            ['settings', '設定']
        ];

        for (const [key, label] of tabs) {
            const button = element(
                'button',
                label,
                toolbar
            );

            fields.tabButtons[key] = button;

            button.onclick = () => {
                activeTab = key;
                dirty = true;
                render();
            };
        }

        const exportButton = element(
            'button',
            '匯出全部角色 JSON',
            toolbar
        );

        exportButton.onclick = async () => {
            exportButton.disabled = true;

            try {
                await exportHistory();
            } catch (error) {
                console.error(error);

                alert(
                    '匯出失敗：' +
                    (error?.message || 'Unknown error')
                );
            } finally {
                exportButton.disabled = false;
            }
        };

        fields.panels = {};

        for (const [key] of tabs) {
            fields.panels[key] = element(
                'div',
                null,
                panel
            );
        }

        const smart = fields.panels.smart;

        const best = element(
            'div',
            null,
            smart
        );

        best.className = 'recommendation';

        element(
            'small',
            '目前最高推薦地圖',
            best
        );

        fields.bestMap = element(
            'strong',
            '等待分析',
            best
        );

        fields.bestRate = element(
            'div',
            '—',
            best
        );

        fields.bestRate.className = 'rate';

        fields.bestDetail = element(
            'p',
            '',
            best
        );

        fields.bestMeasured = element(
            'p',
            '',
            smart
        );

        fields.modelInfo = element(
            'p',
            '',
            smart
        );

        element(
            'h4',
            '全地圖智慧推薦 TOP 15',
            smart
        );

        createTable(smart, 'smart');

        element(
            'small',
            '預測區間來自相近模型參數，並非統計信賴區間。未測試地圖仍需實際驗證。',
            smart
        );

        fields.actualInfo = element(
            'p',
            '',
            fields.panels.actual
        );

        createTable(
            fields.panels.actual,
            'actual'
        );

        fields.estimateInfo = element(
            'p',
            '',
            fields.panels.estimate
        );

        createTable(
            fields.panels.estimate,
            'estimate'
        );

        fields.historyInfo = element(
            'p',
            '',
            fields.panels.history
        );

        createTable(
            fields.panels.history,
            'history'
        );

        const options = fields.panels.settings;

        element(
            'h4',
            '智慧推薦設定',
            options
        );

        createCheckbox(
            options,
            'autoCalibration',
            '自動校正戰鬥模型'
        );

        createNumberField(
            options,
            'minHitRate',
            '最低預估命中率 %',
            0, 100
        );

        createNumberField(
            options,
            'levelGap',
            '怪物最高等級差',
            0, 999
        );

        createNumberField(
            options,
            'minMeasuredMinutes',
            '優先採信實測時間（分鐘）',
            1, 60
        );

        createNumberField(
            options,
            'remainingXp',
            '距離下一級剩餘經驗',
            0, 1e12
        );

        createNumberField(
            options,
            'expMultiplier',
            '預測經驗倍率',
            0.01, 100, 0.01
        );

        const advanced = element(
            'details',
            null,
            options
        );

        element(
            'summary',
            '進階戰鬥模型參數',
            advanced
        );

        element(
            'small',
            '自動校正開啟時，傷害與有效目標數會優先使用歷史模型；沒有歷史資料時使用基礎假設。',
            advanced
        );

        createNumberField(
            advanced,
            'damage',
            '手動有效傷害',
            1, 1e9
        );

        createNumberField(
            advanced,
            'targets',
            '平均攻擊目標數假設',
            1, 100, 0.1
        );

        createNumberField(
            advanced,
            'uptime',
            '有效戰鬥率假設 %',
            1, 100
        );

        createNumberField(
            advanced,
            'attackType',
            '攻擊模式（0 物理 / 1 魔法）',
            0, 1
        );

        createNumberField(
            advanced,
            'int',
            'INT 備用值',
            0, 9999
        );

        createNumberField(
            advanced,
            'luk',
            'LUK 備用值',
            0, 9999
        );

        createNumberField(
            advanced,
            'hitOverride',
            '命中率覆寫（-1 停用）',
            -1, 100
        );

        const resetButton = element(
            'button',
            '恢復預設設定',
            options
        );

        resetButton.onclick = () => {
            if (!confirm('恢復預設設定？歷史資料不會刪除。')) {
                return;
            }

            settings = defaultSettings(character);

            saveSettings();

            location.reload();
        };

        element(
            'small',
            '本工具讀取既有 API 回應；點擊裝備查價時會額外搜尋市場，並使用本機快取與頻率限制，不操作角色。所有歷史資料儲存在本機 IndexedDB。',
            panel
        );

        refreshCatalog();

        dirty = true;
        render();
    }

    function renderTabs() {
        for (
            const [key, button]
            of Object.entries(fields.tabButtons)
        ) {
            button.classList.toggle(
                'active',
                key === activeTab
            );

            fields.panels[key].hidden =
                key !== activeTab;
        }
    }

    function renderSmart(analysis) {
        setTableHeader(
            'smart',
            [
                '排名 / 地圖',
                'EXP/h',
                '來源',
                '命中率',
                '升級時間'
            ]
        );

        if (!analysis) {
            fields.bestMap.textContent =
                '等待角色或圖鑑資料';

            fields.bestRate.textContent = '—';
            fields.bestDetail.textContent = '';
            fields.bestMeasured.textContent = '';
            fields.modelInfo.textContent = '';

            return;
        }

        const best = analysis.recommendations[0];

        const current = analysis.recommendations.find(
            item =>
                String(item.id) ===
                String(character?.map)
        );

        const bestMeasured = analysis.actualGroups[0];

        if (best) {
            fields.bestMap.textContent =
                best.name;

            fields.bestRate.textContent =
                `${fmt(best.rate)} EXP/h`;

            const improvement =
                current && positive(current.rate)
                    ? (best.rate / current.rate - 1) * 100
                    : null;

            const rangeText =
                best.range &&
                best.source !== '實測'
                    ? `\n未修正模型範圍：${fmt(best.range.low)} - ${fmt(best.range.high)} EXP/h`
                    : '';

            fields.bestDetail.textContent =
                `來源：${best.source}
擊殺修正：${best.correction.killCorrection.factor.toFixed(2)} / 經驗修正：${best.correction.xpCorrection.factor.toFixed(2)}
預估 Kills/h：${fmt(best.adjustedKills)} / EXP/kill：${best.adjustedXpPerKill.toFixed(1)}
最低預估命中率：${(best.descriptor.minHitRate * 100).toFixed(1)}%
最高怪物等級：Lv.${best.descriptor.maxLevel}
相較目前地圖：${finite(improvement) ? improvement.toFixed(2) + '%' : '—'}
預計升級時間：${etaText(settings.remainingXp, best.rate)}${rangeText}`;
        } else {
            fields.bestMap.textContent =
                '沒有符合條件的地圖';

            fields.bestRate.textContent = '—';

            fields.bestDetail.textContent =
                '請檢查命中率、等級差或圖鑑資料。';
        }

        fields.bestMeasured.textContent =
            bestMeasured
                ? `已測試最佳地圖：${mapName(bestMeasured.map)}
歷史實測：${fmt(bestMeasured.expPerHour)} EXP/h
有效採樣：${durationText(bestMeasured.durationMs)}`
                : '目前角色能力尚無歷史實測資料。';

        const model = analysis.model;
        const ownRecords = characterRecords();
        const accuracy = accuracySummary(ownRecords);

        fields.modelInfo.textContent =
            `品質排除：${ownRecords.filter(r=>!usableRecord(r)).length} 筆（保留原始紀錄）
歷史校正 MAPE：${accuracy.mape === null ? "—" : (accuracy.mape*100).toFixed(2)+"%"}（${accuracy.count} 筆，跨版本）
模型來源：${model.source}
魔法模型：${settings.attackType !== 1 ? '未使用' : !settings.autoCalibration ? '手動傷害' : model.inputStatus === 'missing-magic' ? '缺少魔攻，暫停自動預測' : '暫定魔攻倍率；傷害與命中公式仍待實測驗證'}
目前能力缺少魔攻的舊實測：${model.missingMagicRecords} 筆（保留實測，不納入魔法校正）
校正資料：${model.calibrationMode}
校正地圖：${model.trainingMaps} 張
校正時間：${durationText(model.trainingMs)}
模型傷害參數：${fmt(model.damage)}
有效目標係數：${model.effectiveTargets.toFixed(2)}
符合條件：${analysis.eligibleMaps} / ${analysis.totalMaps} 張地圖
傷害與有效目標係數為模型擬合值，非實測傷害。
探索推薦（未滿採樣門檻；陌生地圖不套用其他地圖偏差）：${analysis.exploration.map(r => `${r.name} ${fmt(r.rate)} EXP/h`).join("；") || "無"}`;

        for (
            const [index, item]
            of analysis.recommendations
                .slice(0, 15)
                .entries()
        ) {
            const isCurrent =
                String(item.id) ===
                String(character?.map);

            const row = addRow(
                'smart',
                [
                    `${index + 1}. ${item.name}${isCurrent ? '（目前）' : ''}`,
                    fmt(item.rate),
                    item.source,
                    `${(item.descriptor.minHitRate * 100).toFixed(0)}%`,
                    etaText(settings.remainingXp, item.rate)
                ],
                isCurrent
            );

            row.title =
                `怪物最高等級：Lv.${item.descriptor.maxLevel}\n` +
                `平均怪物 HP：${fmt(item.descriptor.averageHp)}\n` +
                `平均怪物 EXP：${fmt(item.descriptor.averageXp)}\n` +
                `怪物數量：${item.descriptor.totalCount}\n` +
                `理論預估：${fmt(item.prediction.expPerHour)} EXP/h\n` +
                `地圖專屬修正後：${fmt(item.adjusted)} EXP/h（${item.correction.neighbors} 張）\n` +
                `實測效率：${fmt(item.actual?.expPerHour)} EXP/h\n` +
                `實測時間：${durationText(item.actual?.durationMs || 0)}\n` +
                `重生上限：${fmt(item.descriptor.respawnCap)} EXP/h\n` +
                `瓶頸：${item.prediction.bottleneck}\n` +
                `採樣評級：${item.confidence}`;
        }
    }

    function renderActual(groups) {
        setTableHeader(
            'actual',
            [
                '地圖',
                'EXP/h',
                'Kills/h',
                '時間',
                '樣本'
            ]
        );

        fields.actualInfo.textContent =
            '僅比較相同角色能力的實測樣本。';

        if (!groups.length) {
            addRow(
                'actual',
                [
                    '等待有效樣本',
                    '—', '—', '—', '—'
                ]
            );

            return;
        }

        for (const item of groups.slice(0, 30)) {
            addRow(
                'actual',
                [
                    mapName(item.map),
                    fmt(item.expPerHour),
                    fmt(item.killsPerHour),
                    durationText(item.durationMs),
                    item.count
                ],
                String(item.map) ===
                String(character?.map)
            );
        }
    }

    function renderEstimate(analysis) {
        setTableHeader(
            'estimate',
            [
                '地圖',
                '預估 EXP/h',
                '重生上限',
                '瓶頸'
            ]
        );

        if (!analysis) {
            fields.estimateInfo.textContent =
                '等待有效角色及圖鑑資料。';

            return;
        }

        fields.estimateInfo.textContent =
            `模型來源：${analysis.model.source}
本頁僅顯示模型預測，不以實測值覆蓋。`;

        for (
            const item
            of analysis.theoretical.slice(0, 20)
        ) {
            addRow(
                'estimate',
                [
                    item.name,
                    fmt(item.prediction.expPerHour),
                    fmt(item.prediction.respawnCap),
                    item.prediction.bottleneck
                ],
                String(item.id) ===
                String(character?.map)
            );
        }
    }

    function renderHistory() {
        setTableHeader(
            'history',
            [
                '地圖 / 等級',
                'EXP/h',
                '時間',
                '預測誤差'
            ]
        );

        const own = characterRecords();
        const recent = [...own]
            .sort(
                (a, b) => b.createdAt - a.createdAt
            )
            .slice(0, 50);

        fields.historyInfo.textContent =
            `目前角色歷史樣本：${own.length} 筆
顯示最近 ${recent.length} 筆
V1.3.0 / V1.4.0 舊樣本均可保留。`;

        for (const record of recent) {
            const error = finite(
                record.predictionErrorPercent
            )
                ? record.predictionErrorPercent
                    .toFixed(1) + '%'
                : '—';

            const row = addRow(
                'history',
                [
                    `${mapName(record.map)} Lv.${record.level}${usableRecord(record) ? "" : " [排除]"}`,
                    fmt(record.expPerHour),
                    durationText(record.durationMs),
                    error
                ]
            );

            row.title =
                `品質：${sampleQuality(record).status} / ${sampleQuality(record).reason}\n` +
                `日期：${new Date(record.createdAt).toLocaleString('zh-TW')}\n` +
                `攻擊：${record.attackMin} - ${record.attackMax}\n` +
                `經驗：${fmt(record.xp)}\n` +
                `擊殺：${fmt(record.kills)}\n` +
                `API 回應數：${fmt(record.diagnostics?.apiResponseCount)}\n` +
                `最大回應間隔：${fmt(record.diagnostics?.maxResponseIntervalMs)} ms\n` +
                `長時間樣本：${record.diagnostics?.longSample ? '是' : '否或未知'}\n` +
                `原始預測：${fmt(record.prediction?.estimatedExpPerHour)} EXP/h`;
        }
    }

    function render() {
        if (!root || !dirty) {
            return;
        }

        dirty = false;

        renderTabs();

        void refreshPersonalLogsIfNeeded();

        const c = character;

        const abilities = c?.abilities || {};

        fields.status.textContent = c
            ? `${c.job || '未知職業'} Lv.${c.lv}
目前地圖：${mapName(c.map)}
面板攻擊：${abilities.attackMin ?? '—'} - ${abilities.attackMax ?? '—'}
魔法攻擊力：${magicAttack(c) ?? '—'}
角色命中：${abilities.accuracy ?? '—'}
攻擊間隔：${c.attackInterval} ms
已觀察 API：${observed} 筆
圖鑑：${catalog ? `${catalog.maps.length} 張地圖 / ${catalog.mobs.length} 種怪物` : '等待載入'}`
            : '等待角色資料，請正常遊玩或重新整理頁面。';

        fields.storage.textContent =
            `資料庫：${storageStatus} | 歷史樣本：${history.length} 筆`;

        fields.storage.style.color =
            storageStatus === 'Ready'
                ? '#77d6a7'
                : '#e4c078';

        const live = getLiveMetrics();

        const analysis = buildAnalysis(c);
        const groups = aggregateHistory(currentHistory(c));
        const completed = groups.filter(g => g.durationMs >= 300000).length;
        const credit = groups.map(g => Math.min(g.durationMs, 300000))
            .sort((a,b) => b-a).slice(0,3).reduce((a,b) => a+b,0);
        const progress = Math.min(100, credit / 900000 * 100);
        fields.manager.textContent = c ? `角色：${c.name ?? c.job} Lv.${c.lv}\n攻擊模式：${settings.attackType ? '魔法' : '物理'}\n角色歷史：${characterRecords().length} 筆 | 採樣權限：${lockState}\n目前能力校正：${progress.toFixed(1)}% | 完成地圖：${Math.min(completed,3)}/3\n有效校正時間：${durationText(credit)} / 00:15:00` : '等待角色 ID';
        fields.calibrationBar.style.width = `${progress}%`;
        const measured = new Map(groups.map(g => [String(g.map), g.durationMs]));
        const next = analysis?.recommendations.find(r => (measured.get(String(r.id)) || 0) < 300000);
        fields.nextMap.textContent = completed >= 3 ? '初始校正目標完成' : next ? `下一張建議測試：${next.name}\n預估 ${fmt(next.rate)} EXP/h | 尚需 ${durationText(300000 - (measured.get(String(next.id)) || 0))}` : '等待候選地圖';

        const current = analysis?.recommendations.find(
            item =>
                String(item.id) ===
                String(c?.map)
        );

        const actualGroups =
            analysis?.actualGroups ||
            aggregateHistory(currentHistory(c));

        const historical = actualGroups.find(
            item =>
                String(item.map) ===
                String(c?.map)
        );

        fields.actualExp.textContent =
            fmt(live.expPerHour);

        fields.actualKills.textContent =
            fmt(live.killsPerHour);

        fields.activeTime.textContent =
            durationText(live.duration);

        const forecasts = forecastRates(analysis, c);
        fields.predictedExp.textContent = fmt(forecasts.corrected);
        fields.rawPredictedExp.textContent = fmt(forecasts.raw);

        fields.historicalExp.textContent =
            fmt(historical?.expPerHour);

        const etaRate =
            live.duration >= SAMPLE_MS &&
            positive(live.expPerHour)
                ? live.expPerHour
                : current?.rate;

        fields.levelEta.textContent =
            etaText(
                settings.remainingXp,
                etaRate
            );

        const pendingMs =
            sampleStart && samplePrevious
                ? Math.max(
                    0,
                    samplePrevious.activeMs -
                    sampleStart.activeMs
                )
                : 0;

        fields.progressBar.style.width =
            `${clamp(pendingMs / SAMPLE_MS * 100, 0, 100)}%`;

        fields.sampleStatus.textContent =
            `自動採樣：${Math.floor(pendingMs / 1000)} / 60 秒 | 相同角色樣本：${currentHistory(c).length} 筆`;

        if (activeTab === 'smart') {
            renderSmart(analysis);
        }

        if (activeTab === 'actual') {
            renderActual(actualGroups);
        }

        if (activeTab === 'estimate') {
            renderEstimate(analysis);
        }

        if (activeTab === 'history') {
            renderHistory();
        }
    }

    function tick() {
        try {
            renderBossAlerts();
            renderFavoriteMaps();
            mountMarketButtons();
            if (!marketObserver && typeof MutationObserver === 'function' && document.body) {
                marketObserver = new MutationObserver(mountMarketButtons);
                marketObserver.observe(document.body, { childList: true, subtree: true, characterData: true });
            }
            mount();
            void refreshPersonalLogsIfNeeded();

            if (
                Date.now() - lastCatalogRead >
                15000
            ) {
                lastCatalogRead = Date.now();
                refreshCatalog();
            }

            render();
        } catch (error) {
            console.error(
                '[Maple Training] Render failed',
                error
            );
        }
    }

    if (document.readyState === 'loading') {
        document.addEventListener(
            'DOMContentLoaded',
            tick,
            { once: true }
        );
    } else {
        tick();
    }

    window.addEventListener('pagehide', releaseLock);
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
    window.addEventListener('pageshow', event => {
        if (event.persisted && activeCharacterId) acquireLock(activeCharacterId);
    });
    setInterval(() => {
        if (activeCharacterId && lockState === 'Busy') acquireLock(activeCharacterId);
    }, 5000);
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
