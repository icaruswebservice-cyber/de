/**
 * Digit Analyzer — panel de personalización de Home.
 * Conexión pública propia a Deriv (ticks reales, sin cuenta): NO reutiliza los ticks del bot porque, con
 * una cuenta mock, el bot puede recibir ticks simulados (ver fake-market-data.ts).
 * Toda la matemática vive en digit-engine.js (DigitEngine).
 */
(function () {
    'use strict';
    var E = window.DigitEngine;
    if (!E) return;

    var CFG_KEY = 'tradelab-digit-analyzer';
    var LOG_KEY = 'tradelab-digit-analyzer-log';
    var ENDPOINTS = [
        { url: 'wss://api.derivws.com/trading/v1/options/ws/public', symbolKey: 'underlying_symbol' },
        { url: 'wss://ws.derivws.com/websockets/v3?app_id=1089', symbolKey: 'symbol' },
    ];
    var FALLBACK_SYMBOLS = [
        ['R_10', 'Volatility 10 Index'], ['R_25', 'Volatility 25 Index'], ['R_50', 'Volatility 50 Index'],
        ['R_75', 'Volatility 75 Index'], ['R_100', 'Volatility 100 Index'],
        ['1HZ10V', 'Volatility 10 (1s) Index'], ['1HZ25V', 'Volatility 25 (1s) Index'], ['1HZ50V', 'Volatility 50 (1s) Index'],
        ['1HZ75V', 'Volatility 75 (1s) Index'], ['1HZ100V', 'Volatility 100 (1s) Index'],
    ];
    var MAX_TICKS = 12000;
    var MODES = { matches: 'Matches', even: 'Even', odd: 'Odd', compare: 'Comparación Even/Odd' };
    var CONTRACT_NAMES = { DIGITMATCH: 'Matches', DIGITEVEN: 'Even', DIGITODD: 'Odd' };
    var STRATEGIES = {
        fixed: 'Fija (selección manual)',
        most_frequent: 'Más frecuente de la ventana',
        least_frequent: 'Menos frecuente de la ventana',
        gated: 'Sugerencia experimental (con test estadístico)',
    };

    var defaults = {
        enabled: false, symbol: 'R_100', mode: 'matches', window: 1000, digit: 5, suggestions: false,
        stake: 1, duration: 1, tab: 'digits',
        sim: { contract: 'DIGITMATCH', digit: 5, strategy: 'fixed', window: 500, payout: '' },
    };

    /* ----------------------------------------------------------- persistencia */
    function load(key, fallback) {
        try {
            var raw = localStorage.getItem(key);
            return raw ? JSON.parse(raw) : fallback;
        } catch (_) { return fallback; }
    }
    function save(key, val) { try { localStorage.setItem(key, JSON.stringify(val)); } catch (_) {} }

    var saved = load(CFG_KEY, {});
    var cfg = Object.assign({}, defaults, saved, { sim: Object.assign({}, defaults.sim, saved.sim || {}) });
    var log = load(LOG_KEY, []);
    if (!Array.isArray(log)) log = [];
    function persist() { save(CFG_KEY, cfg); }

    /* ------------------------------------------------------------------ estado */
    var S = {
        status: 'desconectado', statusDetail: '', ticks: [], symbols: null, subId: null, gen: 0,
        lastUpdate: null, quotes: {}, quoteError: '', simResult: null, simCompare: null, simBusy: false,
        endpointIndex: 0, depthLoading: false,
    };

    function esc(v) {
        return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) {
            return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
        });
    }
    function num(n, d) { return n == null || !isFinite(n) ? '—' : Number(n).toFixed(d == null ? 2 : d); }
    function money(n) { return n == null || !isFinite(n) ? '—' : (n < 0 ? '−' : '') + Math.abs(n).toFixed(2); }
    function pct(n, d) { return n == null || !isFinite(n) ? '—' : Number(n).toFixed(d == null ? 1 : d) + ' %'; }
    function pipSize() {
        var t = S.ticks[S.ticks.length - 1];
        return t && t.pip_size != null ? t.pip_size : undefined;
    }

    /* ------------------------------------------------------------ conexión WS */
    var ws = null, reqId = 0, pending = {}, reconnectTimer = null, attempts = 0, wantOn = false, tickHandler = null;

    function setStatus(s, detail) { S.status = s; S.statusDetail = detail || ''; scheduleRender(); }

    function send(msg, timeout) {
        return new Promise(function (resolve, reject) {
            if (!ws || ws.readyState !== 1) return reject(new Error('Sin conexión'));
            var id = ++reqId;
            msg.req_id = id;
            var timer = setTimeout(function () { delete pending[id]; reject(new Error('Tiempo de espera agotado')); }, timeout || 15000);
            pending[id] = { resolve: resolve, reject: reject, timer: timer };
            try { ws.send(JSON.stringify(msg)); } catch (e) { clearTimeout(timer); delete pending[id]; reject(e); }
        });
    }
    function failPending(err) {
        Object.keys(pending).forEach(function (id) { clearTimeout(pending[id].timer); pending[id].reject(err); });
        pending = {};
    }

    function connect() {
        if (!wantOn || ws) return;
        var ep = ENDPOINTS[S.endpointIndex % ENDPOINTS.length];
        setStatus(attempts ? 'reconectando' : 'conectando', ep.url);
        var opened = false;
        try { ws = new WebSocket(ep.url); } catch (e) { ws = null; return scheduleReconnect(); }
        var sock = ws;
        sock.onopen = function () {
            opened = true; attempts = 0;
            setStatus('conectado', ep.url);
            init().catch(function (e) { setStatus('error', e.message); });
        };
        sock.onmessage = function (ev) {
            var data; try { data = JSON.parse(ev.data); } catch (_) { return; }
            if (data.req_id && pending[data.req_id]) {
                var p = pending[data.req_id]; delete pending[data.req_id]; clearTimeout(p.timer);
                if (data.error) { var err = new Error(data.error.message || 'Error de API'); err.code = data.error.code; p.reject(err); } else p.resolve(data);
                return;
            }
            if (data.msg_type === 'tick' && data.tick) onLiveTick(data.tick);
        };
        sock.onerror = function () { /* onclose se encarga */ };
        sock.onclose = function () {
            if (ws === sock) ws = null;
            failPending(new Error('Conexión cerrada'));
            S.subId = null;
            if (!opened) S.endpointIndex += 1; // el endpoint no respondió: se prueba el alternativo
            if (wantOn) scheduleReconnect();
            else setStatus('desconectado');
        };
    }
    function scheduleReconnect() {
        attempts += 1;
        setStatus('reconectando', 'intento ' + attempts);
        clearTimeout(reconnectTimer);
        reconnectTimer = setTimeout(function () { reconnectTimer = null; connect(); }, Math.min(1000 * Math.pow(2, attempts - 1), 30000));
    }
    function disconnect() {
        wantOn = false;
        clearTimeout(reconnectTimer); reconnectTimer = null;
        stopQuoteTimer();
        if (ws) { var s = ws; ws = null; try { s.onclose = null; s.close(); } catch (_) {} }
        failPending(new Error('Desconectado'));
        S.subId = null; S.gen += 1;
        setStatus('desconectado');
    }

    function symKey() { return ENDPOINTS[S.endpointIndex % ENDPOINTS.length].symbolKey; }

    function init() {
        var p = S.symbols ? Promise.resolve() : loadSymbols();
        return p.then(function () { return startSymbol(); });
    }

    function loadSymbols() {
        return send({ active_symbols: 'brief' }).then(function (r) {
            var list = (r.active_symbols || []).filter(function (s) {
                var id = s.symbol || s.underlying_symbol;
                return id && (s.market === 'synthetic_index' || /^(R_|1HZ|JD|BOOM|CRASH)/.test(id));
            }).map(function (s) { var id = s.symbol || s.underlying_symbol; return [id, s.display_name || s.underlying_symbol_name || id]; });
            S.symbols = list.length ? list : FALLBACK_SYMBOLS;
            if (!S.symbols.some(function (x) { return x[0] === cfg.symbol; })) { cfg.symbol = S.symbols[0][0]; persist(); }
            scheduleRender(true);
        }).catch(function () { S.symbols = FALLBACK_SYMBOLS; scheduleRender(true); });
    }

    function mergeTicks(incoming) {
        var all = S.ticks.concat(incoming), seen = {}, out = [];
        all.sort(function (a, b) { return a.epoch - b.epoch; });
        all.forEach(function (t) { var k = t.epoch + ':' + t.quote; if (!seen[k]) { seen[k] = 1; out.push(t); } });
        S.ticks = out.length > MAX_TICKS ? out.slice(out.length - MAX_TICKS) : out;
    }

    function fetchHistory(count, end) {
        var req = { ticks_history: cfg.symbol, end: end || 'latest', count: Math.min(count, 5000), style: 'ticks', adjust_start_time: 1 };
        return send(req, 30000).then(function (r) {
            var h = r.history || {}, pip = r.pip_size;
            return (h.times || []).map(function (e, i) { return { epoch: e, quote: h.prices[i], pip_size: pip }; });
        });
    }

    function startSymbol() {
        var gen = ++S.gen, sym = cfg.symbol;
        // Mismo símbolo tras una reconexión: se conserva el buffer y se fusiona (sin duplicados). Otro símbolo: se reinicia.
        if (S.loadedSymbol !== sym) { S.ticks = []; S.lastUpdate = null; }
        S.quotes = {}; S.loadedSymbol = sym;
        setStatus('conectado', 'cargando historial…');
        var forget = S.subId ? send({ forget: S.subId }).catch(function () {}) : Promise.resolve();
        S.subId = null;
        return forget.then(function () { return fetchHistory(5000); }).then(function (ticks) {
            if (gen !== S.gen) return;
            mergeTicks(ticks);
            return send({ ticks: sym, subscribe: 1 }).then(function (r) {
                if (gen !== S.gen) return;
                if (r.subscription) S.subId = r.subscription.id;
                if (r.tick) onLiveTick(r.tick);
                setStatus('conectado', ENDPOINTS[S.endpointIndex % ENDPOINTS.length].url);
                startQuoteTimer(); refreshQuotes();
                return ensureDepth(cfg.window);
            });
        });
    }

    // Pide más historial (páginas de 5000) cuando la ventana elegida excede los ticks cargados.
    function ensureDepth(windowSize) {
        if (S.ticks.length >= windowSize || S.depthLoading || !ws) return Promise.resolve();
        S.depthLoading = true;
        var gen = S.gen;
        var first = S.ticks[0];
        if (!first) { S.depthLoading = false; return Promise.resolve(); }
        return fetchHistory(Math.min(windowSize - S.ticks.length + 50, 5000), first.epoch).then(function (older) {
            if (gen !== S.gen) return;
            var before = S.ticks.length; mergeTicks(older);
            S.depthLoading = false; scheduleRender(true);
            if (S.ticks.length > before && S.ticks.length < windowSize) return ensureDepth(windowSize);
        }).catch(function () { S.depthLoading = false; });
    }

    function onLiveTick(t) {
        if (t.symbol && t.symbol !== cfg.symbol) return; // respuesta de una suscripción anterior
        var rec = { epoch: t.epoch, quote: t.quote, pip_size: t.pip_size };
        var last = S.ticks[S.ticks.length - 1];
        if (last && (rec.epoch < last.epoch || (rec.epoch === last.epoch && rec.quote === last.quote))) return; // duplicado
        S.ticks.push(rec);
        if (S.ticks.length > MAX_TICKS) S.ticks.shift();
        S.lastUpdate = Date.now();
        processSuggestions();
        scheduleRender();
    }

    /* -------------------------------------------------------------- cotizaciones */
    var quoteTimer = null;
    function startQuoteTimer() { stopQuoteTimer(); quoteTimer = setInterval(refreshQuotes, 15000); }
    function stopQuoteTimer() { clearInterval(quoteTimer); quoteTimer = null; }

    function proposalRequest(type, sym) {
        var req = { proposal: 1, amount: Number(cfg.stake) || 1, basis: 'stake', contract_type: type, currency: 'USD', duration: Number(cfg.duration) || 1, duration_unit: 't' };
        req[symKey()] = sym;
        if (type === 'DIGITMATCH') req.barrier = String(cfg.digit); // la predicción de Matches viaja como barrier; Even/Odd no llevan barrera
        return req;
    }
    var quoteBusy = false;
    function refreshQuotes() {
        if (!ws || ws.readyState !== 1 || quoteBusy || !cfg.enabled) return;
        var types = ['DIGITMATCH', 'DIGITEVEN', 'DIGITODD'], gen = S.gen, sym = cfg.symbol;
        quoteBusy = true; S.quoteError = '';
        Promise.all(types.map(function (type) {
            return send(proposalRequest(type, sym)).then(function (r) {
                var p = r.proposal || {};
                return { type: type, q: { ask_price: Number(p.ask_price), payout: Number(p.payout), stake: Number(cfg.stake) || 1, ts: Date.now(), digit: type === 'DIGITMATCH' ? cfg.digit : null, duration: cfg.duration, symbol: sym } };
            }).catch(function (e) { return { type: type, error: e.message }; });
        })).then(function (rs) {
            quoteBusy = false;
            if (gen !== S.gen) return;
            var errs = [];
            rs.forEach(function (r) { if (r.q) S.quotes[r.type] = r.q; else { delete S.quotes[r.type]; errs.push(CONTRACT_NAMES[r.type] + ': ' + r.error); } });
            S.quoteError = errs.join(' · ');
            scheduleRender(true);
        });
    }
    var quoteDebounce = null;
    function quotesParamsChanged() { S.quotes = {}; clearTimeout(quoteDebounce); quoteDebounce = setTimeout(refreshQuotes, 600); }

    function economicsFor(type) {
        var q = S.quotes[type];
        if (!q || Date.now() - q.ts > 90000) return null;
        return E.quoteEconomics({ ask_price: q.ask_price, payout: q.payout, stake: q.stake }, type, q.digit);
    }

    /* ------------------------------------------------- sugerencias (paper trading) */
    function suggestionKind() { return cfg.mode === 'matches' ? 'matches' : 'parity'; }
    function currentDigits() { return E.digitsFromTicks(S.ticks, pipSize()); }

    var recSeq = 0;
    function processSuggestions() {
        if (!cfg.enabled || !cfg.suggestions || S.ticks.length < E.MIN_SIGNAL_SAMPLE) return;
        var changed = false;
        // 1) resolver pendientes con ticks posteriores a la entrada (sin mirar adelante)
        log = log.map(function (rec) {
            if (rec.status !== 'pending' || rec.symbol !== cfg.symbol) return rec;
            var idx = -1;
            for (var i = S.ticks.length - 1; i >= 0; i--) if (S.ticks[i].epoch === rec.entryEpoch) { idx = i; break; }
            if (idx < 0) return rec;
            var since = E.digitsFromTicks(S.ticks.slice(idx), pipSize());
            var out = E.resolveSuggestion(rec, since);
            if (out !== rec) changed = true;
            return out;
        });
        // 2) crear una nueva sugerencia solo si no hay otra pendiente
        var hasPending = log.some(function (r) { return r.status === 'pending' && r.symbol === cfg.symbol; });
        if (!hasPending) {
            var digits = currentDigits();
            var sug = E.suggest(digits, suggestionKind(), cfg.window);
            if (sug.available) {
                var qtype = sug.contract, econ = economicsFor(qtype);
                var rec = E.newSuggestionRecord(sug, {
                    id: Date.now() + '-' + (++recSeq), ts: Date.now(), symbol: cfg.symbol,
                    duration: Number(cfg.duration) || 1, entryCount: 1,
                    quote: econ ? { price: econ.price, payout: econ.payout } : null,
                });
                rec.entryEpoch = S.ticks[S.ticks.length - 1].epoch;
                log.push(rec); changed = true;
            }
        }
        if (log.length > 500) log = log.slice(-500);
        if (changed) save(LOG_KEY, log);
    }

    /* ----------------------------------------------------------------- render */
    var root, rafPending = false, lastRender = 0, structuralDirty = true;
    function scheduleRender(structural) {
        if (structural) structuralDirty = true;
        if (rafPending) return;
        rafPending = true;
        var wait = Math.max(0, 400 - (Date.now() - lastRender)); // máx. ~2.5 renders/s: sin bloqueos de UI
        setTimeout(function () { requestAnimationFrame(function () { rafPending = false; lastRender = Date.now(); render(); }); }, wait);
    }

    function opt(value, label, selected) { return '<option value="' + esc(value) + '"' + (selected ? ' selected' : '') + '>' + esc(label) + '</option>'; }

    function statusBadge() {
        var cls = S.status === 'conectado' ? 'ok' : (S.status === 'error' ? 'err' : 'warn');
        return '<span class="da-badge da-' + cls + '">' + esc(S.status) + '</span>';
    }

    function renderStatus(digits) {
        var last = S.ticks[S.ticks.length - 1];
        var ld = last ? E.lastDigitOfQuote(last.quote, last.pip_size) : null;
        var quoteText = last ? (typeof last.quote === 'number' && Number.isInteger(last.pip_size) ? last.quote.toFixed(last.pip_size) : String(last.quote)) : '—';
        return '<div class="da-grid">' +
            kv('Estado del analizador', cfg.enabled ? 'Activo' : 'Desactivado') +
            kv('Conexión', statusBadge() + (S.statusDetail ? '<small class="da-dim"> ' + esc(S.statusDetail) + '</small>' : '')) +
            kv('Activo', esc(cfg.symbol)) +
            kv('Ticks recibidos', digits.length) +
            kv('Último tick', esc(quoteText)) +
            kv('Último dígito', ld == null ? '—' : '<b class="da-big">' + ld + '</b>') +
            kv('Última actualización', S.lastUpdate ? new Date(S.lastUpdate).toLocaleTimeString() : '—') +
            '</div>';
    }
    function kv(k, v) { return '<div class="da-kv"><span>' + k + '</span><b>' + v + '</b></div>'; }

    function renderControls() {
        var syms = (S.symbols || FALLBACK_SYMBOLS).map(function (s) { return opt(s[0], s[1], s[0] === cfg.symbol); }).join('');
        var modes = Object.keys(MODES).map(function (m) { return opt(m, MODES[m], m === cfg.mode); }).join('');
        var wins = E.WINDOWS.map(function (w) { return opt(w, w.toLocaleString('es') + ' ticks', w === cfg.window); }).join('');
        var digs = E.DIGITS.map(function (d) { return '<button type="button" class="da-dig' + (d === cfg.digit ? ' sel' : '') + '" data-digit="' + d + '" aria-pressed="' + (d === cfg.digit) + '">' + d + '</button>'; }).join('');
        return '<div class="da-controls">' +
            '<label>Activo<select id="daSymbol">' + syms + '</select></label>' +
            '<label>Tipo de análisis<select id="daMode">' + modes + '</select></label>' +
            '<label>Ventana<select id="daWindow">' + wins + '</select></label>' +
            '<label>Stake (USD)<input id="daStake" type="number" inputmode="decimal" min="0.35" step="0.01" value="' + esc(cfg.stake) + '"></label>' +
            '<label>Duración (ticks)<input id="daDuration" type="number" inputmode="numeric" min="1" max="10" step="1" value="' + esc(cfg.duration) + '"></label>' +
            '<div class="da-wide"><span class="da-lbl">Dígito para Matches (selección manual)</span><div class="da-digits">' + digs + '</div></div>' +
            '<label class="da-check da-wide"><input id="daSug" type="checkbox"' + (cfg.suggestions ? ' checked' : '') + '> Mostrar y registrar sugerencias estadísticas experimentales</label>' +
            '</div>';
    }

    function windowStats(digits) {
        var st = E.computeStats(digits, cfg.window);
        return { st: st, available: digits.length >= cfg.window };
    }

    function windowNotice(w) {
        if (!w.available) return '<p class="da-warn">La ventana de ' + cfg.window.toLocaleString('es') + ' ticks no está completa: se analizan los ' + w.st.n.toLocaleString('es') + ' disponibles' + (S.depthLoading ? ' (cargando más historial…)' : '') + '.</p>';
        return '';
    }

    function renderDigitsTab(digits) {
        var w = windowStats(digits), st = w.st;
        if (!digits.length) return '<p class="da-warn">Sin datos: ' + (cfg.enabled ? 'esperando ticks reales…' : 'activa el analizador para recibir ticks.') + '</p>';
        var bars = E.DIGITS.map(function (d) {
            var h = Math.min(100, st.pct[d] * 5); // 20 % = 100 % de altura
            return '<div class="da-bar' + (d === cfg.digit ? ' sel' : '') + '"><i style="height:' + h.toFixed(1) + '%"></i><em>' + d + '</em></div>';
        }).join('');
        var rows = E.DIGITS.map(function (d) {
            return '<tr' + (d === cfg.digit ? ' class="sel"' : '') + '><td><b>' + d + '</b></td><td>' + st.counts[d] + '</td><td>' + pct(st.pct[d]) + '</td><td>' + st.maxStreak[d] + '</td><td>' + (st.distance[d] == null ? '—' : st.distance[d]) + '</td></tr>';
        }).join('');
        var sug = cfg.suggestions && cfg.mode === 'matches' ? renderSuggestionBox(E.suggest(digits, 'matches', cfg.window)) : '';
        return windowNotice(w) + (st.sufficient ? '' : '<p class="da-warn">Muestra insuficiente (' + st.n + ' &lt; ' + E.MIN_DISPLAY_SAMPLE + ' ticks): estadística no fiable.</p>') +
            '<p class="da-note">Frecuencia <b>observada</b> en ' + st.n.toLocaleString('es') + ' ticks. Probabilidad <b>teórica</b> por dígito: 10 %. La línea punteada marca el 10 %.</p>' +
            '<div class="da-chart" aria-label="Distribución de dígitos"><span class="da-ref" style="bottom:50%"></span>' + bars + '</div>' +
            '<div class="da-scroll"><table class="da-table"><thead><tr><th>Dígito</th><th>Frecuencia</th><th>%</th><th>Racha máx.</th><th>Ticks desde última aparición</th></tr></thead><tbody>' + rows + '</tbody></table></div>' +
            '<p class="da-note">Racha actual: dígito <b>' + st.currentDigit + '</b> × ' + st.currentDigitStreak + '. ' + chiText(st) + '</p>' +
            '<div class="da-last">' + digits.slice(-30).map(function (d) { return '<span>' + d + '</span>'; }).join('') + '</div>' + sug +
            '<p class="da-note da-dim">Un dígito frecuente, ausente o en racha no tiene por qué salir (o no salir) en el siguiente tick.</p>';
    }
    function chiText(st) {
        if (!st.chi) return 'Test de uniformidad: requiere ≥ ' + E.MIN_SIGNAL_SAMPLE + ' ticks.';
        return 'Test de uniformidad χ² (df=9): p = ' + st.chi.pValue.toFixed(4) + (st.chi.nonUniform ? ' → desviación estadísticamente significativa en esta muestra.' : ' → sin evidencia de desviación respecto a la uniformidad.');
    }

    function renderSuggestionBox(sug) {
        if (!sug.available) return '<div class="da-sug"><b>Sugerencia experimental:</b> no disponible. ' + esc(sug.reason) + '</div>';
        var what = sug.contract === 'DIGITMATCH' ? 'Matches con el dígito ' + sug.digit : CONTRACT_NAMES[sug.contract];
        return '<div class="da-sug"><b>Sugerencia experimental:</b> ' + esc(what) + '<br><small>Metodología: ' + esc(sug.method) + '. Muestra: ' + sug.n + ' ticks (ventana ' + sug.window + '), p = ' + sug.pValue.toFixed(4) + '.<br>Limitación: ' + esc(sug.limitation) + '</small></div>';
    }

    function renderParityTab(digits) {
        if (!digits.length) return '<p class="da-warn">Sin datos: ' + (cfg.enabled ? 'esperando ticks reales…' : 'activa el analizador para recibir ticks.') + '</p>';
        var w = windowStats(digits), st = w.st;
        var wins = E.compareWindows(digits, E.WINDOWS).map(function (x) {
            if (!x.available) return '<tr class="da-dim"><td>' + x.window.toLocaleString('es') + '</td><td colspan="4">No disponible (' + x.have.toLocaleString('es') + ' ticks cargados)</td></tr>';
            var s = x.stats;
            return '<tr><td>' + x.window.toLocaleString('es') + '</td><td>' + pct(s.evenPct) + '</td><td>' + pct(s.oddPct) + '</td><td>' + pct(s.alternationPct) + '</td><td>' + s.parityStreak.max + '</td></tr>';
        }).join('');
        var dots = digits.slice(-60).map(function (d) { return '<i class="' + (d % 2 === 0 ? 'ev' : 'od') + '" title="' + d + '"></i>'; }).join('');
        var distr = E.DIGITS.map(function (d) { return '<span class="' + (d % 2 === 0 ? 'ev' : 'od') + '">' + d + ': ' + pct(st.pct[d]) + '</span>'; }).join('');
        var sug = cfg.suggestions && cfg.mode !== 'matches' ? renderSuggestionBox(E.suggest(digits, 'parity', cfg.window)) : '';
        var pt = st.parityTest ? 'Test binomial (≈normal) frente a 50/50: p = ' + st.parityTest.pValue.toFixed(4) + (st.parityTest.nonUniform ? ' → desviación significativa en esta muestra.' : ' → sin evidencia de sesgo.') : 'Test de paridad: requiere ≥ ' + E.MIN_SIGNAL_SAMPLE + ' ticks.';
        return windowNotice(w) + (st.sufficient ? '' : '<p class="da-warn">Muestra insuficiente (' + st.n + ' &lt; ' + E.MIN_DISPLAY_SAMPLE + ' ticks).</p>') +
            '<div class="da-split"><div class="ev" style="width:' + st.evenPct.toFixed(1) + '%">Pares ' + pct(st.evenPct) + '</div><div class="od" style="width:' + st.oddPct.toFixed(1) + '%">Impares ' + pct(st.oddPct) + '</div></div>' +
            '<div class="da-grid">' + kv('Conteo pares', st.even) + kv('Conteo impares', st.odd) + kv('Ticks analizados', st.n.toLocaleString('es')) +
            kv('Racha actual', st.parityStreak.current + ' × ' + (st.parityStreak.currentKey === 'even' ? 'par' : st.parityStreak.currentKey === 'odd' ? 'impar' : '—')) +
            kv('Racha máxima', st.parityStreak.max) + kv('Alternancia', pct(st.alternationPct) + ' <small class="da-dim">(teórico ≈ 50 %)</small>') + '</div>' +
            '<p class="da-note">Últimos 60 resultados (verde = par, rojo = impar):</p><div class="da-dots">' + dots + '</div>' +
            '<p class="da-note">Dígitos individuales en la ventana:</p><div class="da-distr">' + distr + '</div>' +
            '<div class="da-scroll"><table class="da-table"><thead><tr><th>Ventana</th><th>Pares</th><th>Impares</th><th>Alternancia</th><th>Racha máx.</th></tr></thead><tbody>' + wins + '</tbody></table></div>' +
            '<p class="da-note">' + pt + '</p>' + sug +
            '<p class="da-note da-dim">Una racha no implica reversión ni continuación; la frecuencia reciente no determina el siguiente tick.</p>';
    }

    function quoteCard(type, label, digits) {
        var e = economicsFor(type), st = E.computeStats(digits, cfg.window);
        if (!e) return '<div class="da-card"><h4>' + label + '</h4><p class="da-warn">Sin cotización real disponible' + (S.quotes[type] ? ' (caducada)' : '') + '.</p></div>';
        var obs = null, hits = null, cands;
        if (type === 'DIGITMATCH') { hits = st.counts[cfg.digit]; cands = 10; } else { hits = type === 'DIGITEVEN' ? st.even : st.odd; cands = 2; }
        obs = st.n ? hits / st.n : null;
        var a = E.assessEdge(hits, st.n, e, cands);
        var verdict = a.status === 'insufficient' ? E.INSUFFICIENT : a.message;
        return '<div class="da-card"><h4>' + label + '</h4>' +
            '<div class="da-grid">' +
            kv('Stake', money(e.stake)) + kv('Precio de compra', money(e.price)) + kv('Pago total (payout)', money(e.payout)) +
            kv('Ganancia neta', money(e.net)) + kv('Pérdida potencial', money(-e.maxLoss)) + kv('Ratio de payout', num(e.ratio, 3) + '×') +
            kv('Prob. de equilibrio (1/R)', pct(e.breakEven * 100, 2)) + kv('Prob. teórica', pct(e.theoreticalProbability * 100, 1)) +
            kv('Frecuencia histórica (' + st.n + ')', obs == null ? '—' : pct(obs * 100, 2)) +
            kv('EV con prob. teórica', money(e.theoreticalEV) + ' <small class="da-dim">(' + num(e.theoreticalEVPct, 1) + ' %)</small>') +
            kv('EV con frecuencia observada', a.estimatedEV == null ? '—' : money(a.estimatedEV) + ' <small class="da-dim">(estimado)</small>') +
            '</div><p class="da-note">' + esc(verdict) + (a.ci ? ' IC 95 % ajustado de la frecuencia: ' + pct(a.ci.low * 100, 2) + ' – ' + pct(a.ci.high * 100, 2) + '.' : '') + '</p></div>';
    }

    function renderQuotesTab(digits) {
        var out = '<p class="da-note">Cotizaciones <b>reales</b> de Deriv (propuesta ' + esc(cfg.duration) + ' tick(s), stake ' + esc(cfg.stake) + ' USD). Matches usa <code>barrier</code>; Even/Odd no llevan barrera. El pago total incluye el stake: ganancia neta = payout − precio. La probabilidad de equilibrio no es la probabilidad de ganar.</p>';
        if (S.quoteError) out += '<p class="da-warn">' + esc(S.quoteError) + '</p>';
        var cards = '';
        if (cfg.mode === 'matches') cards += quoteCard('DIGITMATCH', 'Matches (dígito ' + cfg.digit + ')', digits);
        if (cfg.mode === 'even' || cfg.mode === 'compare') cards += quoteCard('DIGITEVEN', 'Even', digits);
        if (cfg.mode === 'odd' || cfg.mode === 'compare') cards += quoteCard('DIGITODD', 'Odd', digits);
        out += cards;
        var ee = economicsFor('DIGITEVEN'), eo = economicsFor('DIGITODD');
        if (cfg.mode === 'compare' && ee && eo) {
            out += '<div class="da-card"><h4>Even vs Odd</h4><div class="da-grid">' +
                kv('Diferencia de payout', money(ee.payout - eo.payout)) + kv('Diferencia de equilibrio', num((ee.breakEven - eo.breakEven) * 100, 2) + ' pp') +
                kv('Mejor payout', ee.payout === eo.payout ? 'Igual' : (ee.payout > eo.payout ? 'Even' : 'Odd')) + '</div>' +
                '<p class="da-note">No se elige una opción por la frecuencia reciente de pares o impares; el 50 % teórico de acierto no implica rentabilidad si el payout es inferior a 2×.</p></div>';
        }
        var em = economicsFor('DIGITMATCH');
        if (em && cfg.mode !== 'matches') out += '<p class="da-note da-dim">Referencia Matches (dígito ' + cfg.digit + '): payout ' + money(em.payout) + ', neto ' + money(em.net) + ', equilibrio ' + pct(em.breakEven * 100, 2) + '.</p>';
        return out;
    }

    function renderLogTab() {
        var sum = E.summarizeRecords(log);
        var rows = log.slice(-30).reverse().map(function (r) {
            var what = r.contract === 'DIGITMATCH' ? 'Matches ' + r.digit : CONTRACT_NAMES[r.contract];
            var st = r.status === 'pending' ? 'Pendiente' : (r.status === 'win' ? 'Acierto' : 'Fallo') + ' (salida ' + r.exitDigit + ')';
            return '<tr><td>' + new Date(r.ts).toLocaleTimeString() + '</td><td>' + esc(r.symbol) + '</td><td>' + esc(what) + '</td><td>' + r.window + '</td><td>' + (r.pValue != null ? r.pValue.toFixed(4) : '—') + '</td><td>' + (r.quote ? num(r.quote.payout) : 'sin cotización') + '</td><td>' + st + '</td><td>' + (r.pnl == null ? '—' : money(r.pnl)) + '</td></tr>';
        }).join('');
        return '<p class="da-note"><b>Paper trading</b> (hacia adelante, sin dinero real): cada sugerencia se registra con activo, ventana, datos, p-valor y cotización, y se resuelve con el tick de salida posterior. Es rendimiento <b>fuera de muestra</b>.</p>' +
            (cfg.suggestions ? '' : '<p class="da-warn">Las sugerencias están desactivadas.</p>') +
            '<div class="da-grid">' + kv('Registradas', sum.total) + kv('Resueltas', sum.resolved) + kv('Aciertos', sum.wins) + kv('Tasa de acierto', sum.hitRate == null ? '—' : pct(sum.hitRate * 100)) +
            kv('P/L hipotético', sum.pnl == null ? 'sin cotizaciones' : money(sum.pnl)) + kv('Con cotización real', sum.pricedTrades) + '</div>' +
            (sum.note ? '<p class="da-warn">' + sum.note + '</p>' : '') +
            '<div class="da-scroll"><table class="da-table"><thead><tr><th>Hora</th><th>Activo</th><th>Señal</th><th>Ventana</th><th>p</th><th>Payout</th><th>Resultado</th><th>P/L</th></tr></thead><tbody>' + (rows || '<tr><td colspan="8">Sin registros.</td></tr>') + '</tbody></table></div>' +
            '<button type="button" class="bal-btn bal-btn-sub" id="daClearLog">Borrar registro</button>';
    }

    function renderSimTab() {
        var s = cfg.sim, em = economicsFor(s.contract);
        var payoutPlaceholder = em ? num(em.ratio, 3) : 'p. ej. 1.95';
        var strategies = Object.keys(STRATEGIES).map(function (k) { return opt(k, STRATEGIES[k], k === s.strategy); }).join('');
        var contracts = Object.keys(CONTRACT_NAMES).map(function (k) { return opt(k, CONTRACT_NAMES[k], k === s.contract); }).join('');
        var wins = [100, 500, 1000, 5000].map(function (w) { return opt(w, w + ' ticks', w === s.window); }).join('');
        var digs = E.DIGITS.map(function (d) { return opt(d, d, d === s.digit); }).join('');
        var res = S.simBusy ? '<p class="da-note">Calculando…</p>' : (S.simResult ? renderSimResult(S.simResult) : '');
        return '<p class="da-note"><b>Simulador.</b> Cuatro modos separados: <b>Simulación/Backtest</b> (esta pestaña, ticks históricos reales + pago asumido), <b>Paper trading</b> (pestaña Registro, hacia adelante) y <b>Operaciones reales</b> (este módulo no las ejecuta). Cada decisión usa solo ticks anteriores.</p>' +
            '<div class="da-controls">' +
            '<label>Contrato<select id="smContract">' + contracts + '</select></label>' +
            '<label>Dígito (Matches)<select id="smDigit">' + digs + '</select></label>' +
            '<label>Estrategia<select id="smStrategy">' + strategies + '</select></label>' +
            '<label>Ventana<select id="smWindow">' + wins + '</select></label>' +
            '<label>Pago total por 1 de stake (supuesto)<input id="smPayout" type="number" inputmode="decimal" min="1" step="0.01" value="' + esc(s.payout) + '" placeholder="' + payoutPlaceholder + '"></label>' +
            '</div><p class="da-note da-dim">No hay cotizaciones históricas de Deriv: el pago se <b>asume</b> constante' + (em ? ' (vacío = cotización real actual de ' + CONTRACT_NAMES[s.contract] + ': ' + num(em.ratio, 3) + '×)' : ' (introdúcelo o espera una cotización real)') + '. Stake y duración vienen de los controles superiores.</p>' +
            '<div class="da-actions"><button type="button" class="bal-btn bal-btn-set" id="smRun">Ejecutar backtest</button><button type="button" class="bal-btn bal-btn-add" id="smCompare">Comparar estrategias y ventanas</button></div>' + res + renderSimCompare();
    }

    function sparkline(curve) {
        if (!curve || curve.length < 2) return '';
        var min = Math.min.apply(null, curve), max = Math.max.apply(null, curve), W = 300, H = 70;
        var step = Math.max(1, Math.floor(curve.length / 300));
        var pts = [];
        for (var i = 0; i < curve.length; i += step) pts.push((i / (curve.length - 1) * W).toFixed(1) + ',' + (H - (max === min ? H / 2 : (curve[i] - min) / (max - min) * H)).toFixed(1));
        return '<svg class="da-spark" viewBox="0 0 ' + W + ' ' + H + '" preserveAspectRatio="none" role="img" aria-label="Rendimiento acumulado"><polyline fill="none" stroke="currentColor" stroke-width="1.6" points="' + pts.join(' ') + '"/></svg>';
    }
    function renderSimResult(r) {
        if (r.error) return '<p class="da-warn">' + esc(r.error) + '</p>';
        var rows = r.byPeriod.map(function (p) { return '<tr><td>' + p.period + '</td><td>' + p.trades + '</td><td>' + p.wins + '</td><td>' + money(p.pnl) + '</td></tr>'; }).join('');
        return '<div class="da-card"><h4>Resultado del backtest <small class="da-dim">(' + r.ticksUsed.toLocaleString('es') + ' ticks)</small></h4><p class="da-warn">' + esc(r.note) + '</p>' +
            (r.sampleSufficient ? '' : '<p class="da-warn">Menos de 100 operaciones: resultado no concluyente.</p>') +
            '<div class="da-grid">' + kv('Operaciones', r.trades) + kv('Ganadas / perdidas', r.wins + ' / ' + r.losses) + kv('Tasa de acierto', r.hitRate == null ? '—' : pct(r.hitRate * 100, 2)) +
            kv('Equilibrio (stake/payout)', r.breakEven == null ? '—' : pct(r.breakEven * 100, 2)) + kv('Balance simulado', money(r.finalBalance)) + kv('Resultado acumulado', money(r.pnl)) +
            kv('Drawdown máx.', money(r.maxDrawdown)) + kv('Expectativa / operación', r.expectancyPerTrade == null ? '—' : money(r.expectancyPerTrade)) + '</div>' +
            '<div class="da-spark-wrap">' + sparkline(r.curve) + '</div>' +
            '<div class="da-scroll"><table class="da-table"><thead><tr><th>Período</th><th>Operaciones</th><th>Ganadas</th><th>P/L</th></tr></thead><tbody>' + (rows || '<tr><td colspan="4">Sin operaciones.</td></tr>') + '</tbody></table></div></div>';
    }
    function renderSimCompare() {
        if (!S.simCompare) return '';
        var rows = S.simCompare.map(function (c) {
            var r = c.result;
            return '<tr><td>' + esc(c.label) + '</td><td>' + r.trades + '</td><td>' + (r.hitRate == null ? '—' : pct(r.hitRate * 100)) + '</td><td>' + money(r.pnl) + '</td><td>' + money(r.maxDrawdown) + '</td><td>' + (r.expectancyPerTrade == null ? '—' : money(r.expectancyPerTrade)) + '</td></tr>';
        }).join('');
        return '<div class="da-card"><h4>Comparación</h4><div class="da-scroll"><table class="da-table"><thead><tr><th>Estrategia / ventana</th><th>Oper.</th><th>Acierto</th><th>P/L</th><th>Drawdown</th><th>Exp./oper.</th></tr></thead><tbody>' + rows + '</tbody></table></div><p class="da-warn">Comparar varias configuraciones sobre los mismos datos favorece falsos positivos: ninguna fila prueba rentabilidad.</p></div>';
    }

    function simConfig(extra) {
        var s = cfg.sim, em = economicsFor(s.contract);
        var ratio = Number(s.payout) > 0 ? Number(s.payout) : (em ? em.ratio : null);
        if (!(ratio > 1)) return null;
        var stake = Number(cfg.stake) || 1;
        return Object.assign({ contract: s.contract, digit: s.digit, strategy: s.strategy, window: s.window, duration: Number(cfg.duration) || 1, stake: stake, payout: stake * ratio, initialBalance: 1000 }, extra || {});
    }
    function runSim(compare) {
        var digits = currentDigits();
        var c = simConfig();
        if (!c) { S.simResult = { error: 'Introduce un pago total por 1 de stake mayor que 1 (o espera una cotización real).' }; S.simCompare = null; return scheduleRender(true); }
        if (digits.length < 120) { S.simResult = { error: 'Datos insuficientes: ' + digits.length + ' ticks cargados.' }; S.simCompare = null; return scheduleRender(true); }
        S.simBusy = true; scheduleRender(true);
        setTimeout(function () {
            try {
                var r = E.backtest(digits, c); r.ticksUsed = digits.length; S.simResult = r;
                if (compare) {
                    var list = [];
                    Object.keys(STRATEGIES).forEach(function (k) {
                        var wins = k === 'fixed' ? [c.window] : [100, 500, 1000];
                        wins.forEach(function (w) {
                            var cc = Object.assign({}, c, { strategy: k, window: w });
                            list.push({ label: STRATEGIES[k] + (k === 'fixed' ? '' : ' · ' + w), result: E.backtest(digits, cc) });
                        });
                    });
                    S.simCompare = list;
                } else S.simCompare = null;
            } catch (e) { S.simResult = { error: 'Error en el backtest: ' + e.message }; }
            S.simBusy = false; scheduleRender(true);
        }, 20);
    }

    var TABS = [['digits', 'Dígitos'], ['parity', 'Even/Odd'], ['quotes', 'Cotizaciones'], ['log', 'Registro'], ['sim', 'Simulador']];

    function render() {
        if (!root || !root.classList.contains('open')) return;
        var host = document.getElementById('daBody');
        if (!host) return;
        // No reconstruir si el usuario está escribiendo en un campo (evita perder el foco).
        var active = document.activeElement;
        if (!structuralDirty && active && host.contains(active) && /INPUT|SELECT/.test(active.tagName)) { updateLive(); return; }
        var digits = currentDigits();
        var tabHtml = { digits: renderDigitsTab, parity: renderParityTab, quotes: renderQuotesTab, log: renderLogTab, sim: renderSimTab }[cfg.tab];
        var scroll = host.scrollTop, panelScroll = root.scrollTop;
        host.innerHTML =
            '<div class="da-disclaimer">Herramienta estadística <b>experimental</b> basada en ticks reales. No garantiza ganancias: las frecuencias pasadas no predicen el siguiente tick y no se usa martingala.</div>' +
            '<div class="balance-manager-card">' + renderStatus(digits) + '</div>' +
            '<div class="balance-manager-card">' + renderControls() + '</div>' +
            '<div class="da-tabs" role="tablist">' + TABS.map(function (t) { return '<button type="button" role="tab" class="da-tab' + (t[0] === cfg.tab ? ' on' : '') + '" data-tab="' + t[0] + '" aria-selected="' + (t[0] === cfg.tab) + '">' + t[1] + '</button>'; }).join('') + '</div>' +
            '<div class="balance-manager-card da-tabbody">' + (cfg.enabled || cfg.tab === 'log' ? tabHtml(digits) : '<p class="da-warn">El analizador está desactivado. Actívalo con el interruptor superior para conectar y recibir ticks reales.</p>') + '</div>';
        host.scrollTop = scroll; root.scrollTop = panelScroll;
        structuralDirty = false;
    }
    // Actualización ligera mientras se edita un campo: solo el bloque de estado y el cuerpo de la pestaña.
    function updateLive() {
        var digits = currentDigits();
        var cards = root.querySelectorAll('#daBody > .balance-manager-card');
        if (cards[0]) cards[0].innerHTML = renderStatus(digits);
    }

    /* ------------------------------------------------------------- eventos UI */
    function toggleEnabled(on) {
        cfg.enabled = !!on; persist();
        var sw = document.getElementById('daSwitch'); if (sw) sw.checked = cfg.enabled;
        refreshRowLabel();
        if (cfg.enabled) { wantOn = true; attempts = 0; connect(); }
        else disconnect();
        scheduleRender(true);
    }
    function refreshRowLabel() {
        var el = document.getElementById('daRowState');
        if (el) el.textContent = cfg.enabled ? 'Activo' : 'Desactivado';
    }

    function applyChange(target) {
        var id = target.id;
        if (id === 'daSymbol') { cfg.symbol = target.value; persist(); if (ws) startSymbol().catch(function (e) { setStatus('error', e.message); }); }
        else if (id === 'daMode') { cfg.mode = target.value; cfg.tab = cfg.mode === 'matches' ? 'digits' : 'parity'; persist(); }
        else if (id === 'daWindow') { cfg.window = Number(target.value); persist(); ensureDepth(cfg.window); }
        else if (id === 'daStake') { var v = Number(target.value); if (v > 0) { cfg.stake = v; persist(); quotesParamsChanged(); } }
        else if (id === 'daDuration') { var d = parseInt(target.value, 10); if (d >= 1 && d <= 10) { cfg.duration = d; persist(); quotesParamsChanged(); } }
        else if (id === 'daSug') { cfg.suggestions = target.checked; persist(); }
        else if (id === 'smContract') { cfg.sim.contract = target.value; persist(); }
        else if (id === 'smDigit') { cfg.sim.digit = Number(target.value); persist(); }
        else if (id === 'smStrategy') { cfg.sim.strategy = target.value; persist(); }
        else if (id === 'smWindow') { cfg.sim.window = Number(target.value); persist(); }
        else if (id === 'smPayout') { cfg.sim.payout = target.value; persist(); }
        else return;
        scheduleRender(true);
    }

    function bind() {
        root = document.getElementById('daPanel');
        var row = document.getElementById('digitAnalyzerRow'), back = document.getElementById('daBack'), sw = document.getElementById('daSwitch');
        if (!root || !row) return;
        row.addEventListener('click', function () { root.classList.add('open'); structuralDirty = true; render(); if (cfg.enabled) refreshQuotes(); });
        back.addEventListener('click', function () { root.classList.remove('open'); });
        sw.checked = cfg.enabled;
        sw.addEventListener('change', function () { toggleEnabled(sw.checked); });
        root.addEventListener('change', function (e) { applyChange(e.target); });
        root.addEventListener('click', function (e) {
            var t = e.target.closest('button'); if (!t) return;
            if (t.dataset.digit !== undefined) { cfg.digit = Number(t.dataset.digit); cfg.sim.digit = cfg.digit; persist(); quotesParamsChanged(); scheduleRender(true); }
            else if (t.dataset.tab) { cfg.tab = t.dataset.tab; persist(); scheduleRender(true); if (cfg.tab === 'quotes') refreshQuotes(); }
            else if (t.id === 'daClearLog') { log = []; save(LOG_KEY, log); scheduleRender(true); }
            else if (t.id === 'smRun') runSim(false);
            else if (t.id === 'smCompare') runSim(true);
        });
        refreshRowLabel();
        if (cfg.enabled) { wantOn = true; connect(); }
        document.addEventListener('visibilitychange', function () { if (!document.hidden && cfg.enabled && !ws && wantOn) { clearTimeout(reconnectTimer); connect(); } });
    }

    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', bind); else bind();
    window.DigitAnalyzer = { state: S, config: cfg, version: 1 };
})();
