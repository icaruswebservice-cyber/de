/* ================================================================
 * digit-analyzer.js — Digit Analyzer (Matches / Even / Odd) para Home.
 *
 * Se integra en el menú de personalizaciones: cualquier elemento con
 *   [data-da-toggle]  (interruptor activar/desactivar)
 *   [data-da-open]    (botón "Abrir panel")
 *   [data-da-status]  (línea de estado)
 * se enlaza por delegación de eventos, existan antes o después de este script.
 *
 * Datos: SOLO ticks reales recibidos por WebSocket desde la API pública de Deriv
 * (ticks_history + suscripción) y cotizaciones reales (`proposal`). Nada se inventa:
 * sin datos suficientes se muestra "Información insuficiente…".
 * La lógica pura (reglas de dígitos, estadística, economía, backtesting) vive en
 * digit-core.js, generado desde src/external/bot-skeleton/utils (la misma que usa el bot).
 *
 * Este panel NO compra contratos: las operaciones reales se hacen en Bot Builder.
 * ================================================================ */
(function (global) {
  'use strict';
  if (global.DigitAnalyzerUI) return; // ya inicializado (carga estática + carga bajo demanda)

  var DC = global.DigitCore || (typeof require !== 'undefined' ? require('./digit-core.js') : null);
  if (!DC) {
    if (global.console) console.error('[DigitAnalyzer] digit-core.js no está cargado.');
    return;
  }

  /* ---------------------------------------------------------------- constantes */
  var SETTINGS_KEY = 'tradelab-digit-analyzer';
  var LOG_KEY = 'tradelab-digit-analyzer-log';
  var PAPER_KEY = 'tradelab-digit-analyzer-paper';
  var DEFAULT_WS = 'wss://api.derivws.com/trading/v1/options/ws/public';
  var HISTORY_PAGE = 5000;
  var MAX_LOG = 500;
  var QUOTE_REFRESH_MS = 20000;
  var QUOTE_FRESH_MS = 45000;
  var WATCHDOG_MS = 45000;
  var PING_MS = 25000;
  var WINDOWS = DC.DEFAULT_WINDOWS;
  var COMPARISONS = { matches: 10, even: 2, odd: 2 };

  // Identificadores reales de los índices sintéticos (solo se usan si active_symbols no responde).
  var FALLBACK_SYMBOLS = [
    ['R_10', 'Volatility 10 Index'], ['R_25', 'Volatility 25 Index'], ['R_50', 'Volatility 50 Index'],
    ['R_75', 'Volatility 75 Index'], ['R_100', 'Volatility 100 Index'], ['1HZ10V', 'Volatility 10 (1s) Index'],
    ['1HZ25V', 'Volatility 25 (1s) Index'], ['1HZ50V', 'Volatility 50 (1s) Index'],
    ['1HZ75V', 'Volatility 75 (1s) Index'], ['1HZ100V', 'Volatility 100 (1s) Index']
  ];

  var ANALYSIS_LABELS = { matches: 'Matches', even: 'Even', odd: 'Odd', compare: 'Comparación Even/Odd' };
  var CONTRACT_OF = { matches: 'DIGITMATCH', even: 'DIGITEVEN', odd: 'DIGITODD' };
  var WARNING_TEXT = {
    synthetic_data: 'Datos sintéticos generados al azar: sirven para ver la varianza esperada, NO son evidencia de rentabilidad.',
    no_payout_quote: 'Sin ratio de pago: solo se muestra la tasa de acierto; no se calcula ganancia.',
    payout_is_assumption: 'Las ganancias usan el ratio de pago indicado (cotización actual o supuesto tuyo), no pagos históricos reales.',
    few_trades: 'Pocas operaciones (menos de 30): el resultado no es estadísticamente concluyente.'
  };
  var REASON_TEXT = {
    insufficient_sample: 'muestra insuficiente en la ventana',
    no_significant_deviation: 'no hay desviación estadísticamente significativa respecto a la uniformidad',
    no_individual_digit_significant: 'ningún dígito supera su prueba individual (corrección de Bonferroni)'
  };

  /* ---------------------------------------------------------------- utilidades */
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function isNum(v) { return typeof v === 'number' && isFinite(v); }
  function fmtPct(v, d) { return isNum(v) ? v.toFixed(d == null ? 1 : d) + '%' : '—'; }
  function fmtProb(v, d) { return isNum(v) ? (v * 100).toFixed(d == null ? 2 : d) + '%' : '—'; }
  function fmtMoney(v) { return isNum(v) ? (v < 0 ? '−' : '') + Math.abs(v).toFixed(2) : '—'; }
  function fmtNum(v, d) { return isNum(v) ? v.toFixed(d == null ? 2 : d) : '—'; }
  function fmtP(v) { return isNum(v) ? (v < 0.0001 ? '<0.0001' : v.toFixed(4)) : '—'; }
  function fmtTime(ms) { return ms ? new Date(ms).toLocaleTimeString() : '—'; }
  function clampInt(v, min, max, fallback) {
    var n = Math.floor(Number(v));
    return isFinite(n) && n >= min && n <= max ? n : fallback;
  }

  function readJSON(key, fallback) {
    try { var raw = localStorage.getItem(key); return raw ? JSON.parse(raw) : fallback; } catch (_) { return fallback; }
  }
  function writeJSON(key, value) {
    try { localStorage.setItem(key, JSON.stringify(value)); return true; } catch (_) { return false; }
  }

  /* ---------------------------------------------------------------- estado */
  var DEFAULT_SETTINGS = {
    enabled: false, symbol: 'R_100', analysis: 'matches', window: 1000, digit: 1,
    suggestions: true, stake: 1, duration: 1, currency: 'USD',
    sim: { contract_type: 'DIGITMATCH', digit: 1, strategy: 'fixed', stake: 1, duration: 1, window: 100,
           initial_balance: 1000, payout_ratio: '', synthetic_count: 5000, synthetic_seed: 1 },
    paper: { active: false, strategy: 'fixed', contract_type: 'DIGITMATCH', digit: 1, stake: 1, duration: 1, window: 100 }
  };

  function sanitizeSettings(raw) {
    var s = JSON.parse(JSON.stringify(DEFAULT_SETTINGS));
    if (!raw || typeof raw !== 'object') return s;
    if (typeof raw.enabled === 'boolean') s.enabled = raw.enabled;
    if (typeof raw.symbol === 'string' && /^[A-Za-z0-9_]{2,30}$/.test(raw.symbol)) s.symbol = raw.symbol;
    if (ANALYSIS_LABELS[raw.analysis]) s.analysis = raw.analysis;
    if (WINDOWS.indexOf(raw.window) !== -1) s.window = raw.window;
    s.digit = clampInt(raw.digit, 0, 9, s.digit);
    if (typeof raw.suggestions === 'boolean') s.suggestions = raw.suggestions;
    if (isNum(raw.stake) && raw.stake > 0) s.stake = raw.stake;
    s.duration = clampInt(raw.duration, 1, 10, s.duration);
    if (typeof raw.currency === 'string' && /^[A-Za-z]{3,4}$/.test(raw.currency)) s.currency = raw.currency.toUpperCase();
    ['sim', 'paper'].forEach(function (k) {
      if (raw[k] && typeof raw[k] === 'object') Object.keys(s[k]).forEach(function (f) {
        if (raw[k][f] !== undefined && typeof raw[k][f] === typeof s[k][f]) s[k][f] = raw[k][f];
      });
    });
    return s;
  }

  var state = {
    settings: sanitizeSettings(readJSON(SETTINGS_KEY, null)),
    status: 'disabled', // disabled | connecting | loading | live | reconnecting | error
    error: null,
    ticks: [],
    pip: null,
    symbols: null,
    session_ticks: 0,
    duplicates: 0,
    reconnects: 0,
    last_tick_at: null,
    quotes: {},
    quote_errors: {},
    log: readJSON(LOG_KEY, []),
    paper_trades: readJSON(PAPER_KEY, []),
    sim_result: null,
    panel_open: false,
    tab: 'analysis'
  };
  if (!Array.isArray(state.log)) state.log = [];
  if (!Array.isArray(state.paper_trades)) state.paper_trades = [];

  function saveSettings() { writeJSON(SETTINGS_KEY, state.settings); }
  function saveLog() { state.log = state.log.slice(-MAX_LOG); writeJSON(LOG_KEY, state.log); }
  function savePaper() { state.paper_trades = state.paper_trades.slice(-MAX_LOG); writeJSON(PAPER_KEY, state.paper_trades); }

  /* ---------------------------------------------------------------- conexión (API pública de Deriv) */
  function wsUrl() {
    var custom = global.TL_DERIV_WS_URL;
    if (!custom) { try { custom = localStorage.getItem('tradelab-ws-url'); } catch (_) {} }
    return custom || DEFAULT_WS;
  }

  var feed = {
    ws: null, req: 0, pending: {}, generation: 0, attempts: 0,
    reconnect_timer: null, ping_timer: null, watchdog_timer: null, last_message_at: 0, manual_close: false,
    sub_id: null
  };

  function setStatus(status, error) {
    state.status = status;
    state.error = error || null;
    scheduleRender();
  }

  function feedSend(payload, timeoutMs) {
    return new Promise(function (resolve, reject) {
      if (!feed.ws || feed.ws.readyState !== 1) { reject(new Error('socket_not_open')); return; }
      var id = ++feed.req;
      payload.req_id = id;
      var timer = setTimeout(function () { delete feed.pending[id]; reject(new Error('timeout')); }, timeoutMs || 15000);
      feed.pending[id] = { resolve: resolve, reject: reject, timer: timer };
      try { feed.ws.send(JSON.stringify(payload)); } catch (e) { clearTimeout(timer); delete feed.pending[id]; reject(e); }
    });
  }

  function clearFeedTimers() {
    clearTimeout(feed.reconnect_timer); clearInterval(feed.ping_timer); clearInterval(feed.watchdog_timer);
    feed.reconnect_timer = feed.ping_timer = feed.watchdog_timer = null;
  }

  function rejectPending(reason) {
    Object.keys(feed.pending).forEach(function (id) {
      var p = feed.pending[id]; clearTimeout(p.timer); delete feed.pending[id];
      try { p.reject(new Error(reason)); } catch (_) {}
    });
  }

  function connect() {
    if (!state.settings.enabled) return;
    if (feed.ws && (feed.ws.readyState === 0 || feed.ws.readyState === 1)) return; // sin conexiones duplicadas
    if (typeof global.WebSocket === 'undefined') { setStatus('error', 'Este navegador no soporta WebSocket.'); return; }
    feed.manual_close = false;
    setStatus(feed.attempts > 0 ? 'reconnecting' : 'connecting');
    var ws;
    try { ws = new global.WebSocket(wsUrl()); } catch (e) { setStatus('error', 'No se pudo abrir la conexión.'); scheduleReconnect(); return; }
    feed.ws = ws;
    ws.onopen = function () {
      if (feed.ws !== ws) return;
      feed.last_message_at = Date.now();
      if (feed.attempts > 0) state.reconnects += 1;
      feed.attempts = 0;
      clearInterval(feed.ping_timer); clearInterval(feed.watchdog_timer);
      feed.ping_timer = setInterval(function () { feedSend({ ping: 1 }, 10000).catch(function () {}); }, PING_MS);
      // Un socket "zombie" (típico en móvil) reporta OPEN sin recibir nada: si no llega ningún mensaje, se reinicia.
      feed.watchdog_timer = setInterval(function () {
        if (Date.now() - feed.last_message_at > WATCHDOG_MS && feed.ws) { try { feed.ws.close(); } catch (_) {} }
      }, 5000);
      loadSymbols();
      startSymbol();
    };
    ws.onmessage = function (ev) { if (feed.ws === ws) onMessage(ev.data); };
    ws.onerror = function () { /* onclose se encarga de reintentar */ };
    ws.onclose = function () {
      if (feed.ws !== ws) return;
      feed.ws = null; feed.sub_id = null;
      clearInterval(feed.ping_timer); clearInterval(feed.watchdog_timer);
      rejectPending('socket_closed');
      if (feed.manual_close || !state.settings.enabled) { setStatus(state.settings.enabled ? 'connecting' : 'disabled'); return; }
      scheduleReconnect();
    };
  }

  function scheduleReconnect() {
    if (!state.settings.enabled || feed.manual_close) return;
    clearTimeout(feed.reconnect_timer);
    feed.attempts += 1;
    var delay = Math.min(30000, 1000 * Math.pow(2, Math.min(feed.attempts - 1, 5)));
    setStatus('reconnecting');
    feed.reconnect_timer = setTimeout(connect, delay);
  }

  function disconnect() {
    feed.manual_close = true;
    clearFeedTimers();
    rejectPending('disconnected');
    var ws = feed.ws; feed.ws = null; feed.sub_id = null; feed.attempts = 0;
    if (ws) { try { ws.close(); } catch (_) {} }
    setStatus('disabled');
  }

  function onMessage(raw) {
    var msg; try { msg = JSON.parse(raw); } catch (_) { return; }
    feed.last_message_at = Date.now();
    var pending = msg.req_id && feed.pending[msg.req_id];
    if (pending) { clearTimeout(pending.timer); delete feed.pending[msg.req_id]; pending.resolve(msg); }
    if (msg.msg_type === 'tick' && msg.tick && !msg.error) onLiveTick(msg);
  }

  function activeSymbolPip(symbol) {
    var list = state.symbols || [];
    for (var i = 0; i < list.length; i++) if (list[i].symbol === symbol) return DC.normalizePipSize(list[i].pip);
    return null;
  }

  function setPip(value) {
    var pip = DC.normalizePipSize(value);
    if (pip === null || pip === state.pip) return;
    state.pip = pip;
    // Con la precisión conocida se recalculan los dígitos (con número y sin pip no se puede garantizar el dígito).
    state.ticks = state.ticks.map(function (t) { return DC.makeTick(t.epoch, t.quote, pip) || t; });
  }

  function loadSymbols() {
    feedSend({ active_symbols: 'brief' }, 20000).then(function (msg) {
      if (msg.error || !Array.isArray(msg.active_symbols)) return;
      var all = msg.active_symbols.map(function (s) {
        return { symbol: s.underlying_symbol || s.symbol, name: s.display_name || s.underlying_symbol_name || s.symbol, market: s.market, pip: s.pip_size != null ? s.pip_size : s.pip };
      }).filter(function (s) { return s.symbol; });
      var synthetic = all.filter(function (s) { return /synthetic/i.test(s.market || ''); });
      state.symbols = synthetic.length ? synthetic : all;
      if (state.pip === null) setPip(activeSymbolPip(state.settings.symbol));
      scheduleRender();
    }).catch(function () { /* se usa la lista local */ });
  }

  function mergeHistory(msg, symbol) {
    var h = msg.history;
    if (!h || !Array.isArray(h.times) || !Array.isArray(h.prices)) return 0;
    setPip(msg.pip_size);
    if (state.pip === null) setPip(activeSymbolPip(symbol));
    var incoming = [];
    for (var i = 0; i < h.times.length; i++) {
      var t = DC.makeTick(h.times[i], h.prices[i], state.pip);
      if (t) incoming.push(t);
    }
    var before = state.ticks.length;
    state.ticks = DC.mergeTicks(state.ticks, incoming);
    return incoming.length - (state.ticks.length - before); // los ya conocidos (duplicados por reconexión)
  }

  function startSymbol() {
    var symbol = state.settings.symbol;
    var gen = ++feed.generation;
    setStatus('loading');
    var old = feed.sub_id; feed.sub_id = null;
    var p = old ? feedSend({ forget: old }, 5000).catch(function () {}) : Promise.resolve();
    p.then(function () {
      if (gen !== feed.generation) return null;
      return feedSend({ ticks_history: symbol, end: 'latest', count: HISTORY_PAGE, style: 'ticks', subscribe: 1 }, 25000);
    }).then(function (msg) {
      if (!msg || gen !== feed.generation) return null;
      if (msg.error) { setStatus('error', msg.error.message || msg.error.code || 'Error al pedir el historial.'); return null; }
      if (msg.subscription && msg.subscription.id) feed.sub_id = msg.subscription.id;
      state.duplicates += Math.max(0, mergeHistory(msg, symbol));
      setStatus('live');
      afterTicksChanged();
      // Segunda página (hasta 10.000 ticks para la ventana más grande). Si falla, se sigue con lo disponible.
      var first = state.ticks[0];
      if (first && state.ticks.length >= HISTORY_PAGE) {
        return feedSend({ ticks_history: symbol, end: String(first.epoch), count: HISTORY_PAGE, style: 'ticks' }, 25000).then(function (older) {
          if (older && !older.error && gen === feed.generation) { mergeHistory(older, symbol); afterTicksChanged(); }
        }).catch(function () {});
      }
      return null;
    }).then(function () { if (gen === feed.generation) refreshQuotes(); })
      .catch(function (e) {
        if (gen !== feed.generation) return;
        if (e && e.message === 'socket_closed') return; // el cierre ya reprograma la reconexión
        setStatus('error', 'No se pudo cargar el historial (' + (e && e.message) + ').');
      });
  }

  function onLiveTick(msg) {
    var tk = msg.tick;
    if (tk.symbol !== state.settings.symbol) return;
    if (tk.pip_size != null) setPip(tk.pip_size);
    var tick = DC.makeTick(tk.epoch, tk.quote, state.pip);
    if (!tick) return;
    var res = DC.appendTick(state.ticks, tick);
    if (res.status === 'duplicate') { state.duplicates += 1; return; }
    if (res.status !== 'added') return;
    state.ticks = res.buffer;
    state.session_ticks += 1;
    state.last_tick_at = Date.now();
    afterTicksChanged(true);
  }

  /* ---------------------------------------------------------------- cotizaciones reales (proposal) */
  var quoteTimer = null;
  function contractsToQuote() {
    var s = state.settings;
    return [
      { kind: 'matches', contract_type: 'DIGITMATCH', barrier: String(s.digit) },
      { kind: 'even', contract_type: 'DIGITEVEN' },
      { kind: 'odd', contract_type: 'DIGITODD' }
    ];
  }

  function refreshQuotes() {
    if (!state.settings.enabled || !feed.ws || feed.ws.readyState !== 1) return;
    var s = state.settings;
    var gen = feed.generation;
    contractsToQuote().forEach(function (c) {
      var req = {
        proposal: 1, amount: s.stake, basis: 'stake', contract_type: c.contract_type, currency: s.currency,
        duration: s.duration, duration_unit: 't', underlying_symbol: s.symbol
      };
      if (c.barrier !== undefined) req.barrier = c.barrier; // solo Matches lleva barrera; Even/Odd nunca
      feedSend(req, 15000).then(function (msg) {
        if (gen !== feed.generation && s.symbol !== state.settings.symbol) return;
        if (msg.error || !msg.proposal) {
          delete state.quotes[c.kind];
          state.quote_errors[c.kind] = (msg.error && (msg.error.message || msg.error.code)) || 'Sin respuesta';
        } else {
          delete state.quote_errors[c.kind];
          state.quotes[c.kind] = {
            ask_price: Number(msg.proposal.ask_price), payout: Number(msg.proposal.payout),
            contract_type: c.contract_type, barrier: c.barrier, stake: s.stake, duration: s.duration,
            symbol: s.symbol, received_at: Date.now(), longcode: msg.proposal.longcode
          };
        }
        scheduleRender();
      }).catch(function () {});
    });
  }

  function scheduleQuoteRefresh(immediate) {
    clearTimeout(quoteTimer);
    quoteTimer = setTimeout(function () { refreshQuotes(); }, immediate ? 0 : 700);
  }
  setInterval(function () { if (state.settings.enabled && state.panel_open) refreshQuotes(); }, QUOTE_REFRESH_MS);

  function freshQuote(kind) {
    var q = state.quotes[kind];
    return q && q.symbol === state.settings.symbol && Date.now() - q.received_at <= QUOTE_FRESH_MS ? q : null;
  }

  // Cotización utilizable para una operación hipotética: solo si es real, reciente y del mismo contrato/dígito.
  function quoteForTrade(contract_type, prediction) {
    var kind = contract_type === 'DIGITMATCH' ? 'matches' : contract_type === 'DIGITEVEN' ? 'even' : contract_type === 'DIGITODD' ? 'odd' : null;
    var q = kind && freshQuote(kind);
    if (!q) return null;
    if (kind === 'matches' && String(prediction) !== String(q.barrier)) return null;
    return { price: q.ask_price, payout: q.payout, source: 'proposal' };
  }

  /* ---------------------------------------------------------------- análisis */
  function digitsAll() { return DC.ticksToDigits(state.ticks); }
  function windowDigits() { var d = digitsAll(); return d.slice(Math.max(0, d.length - state.settings.window)); }

  var cache = { key: null, view: null };
  function computeView() {
    var last = state.ticks[state.ticks.length - 1];
    var key = [state.ticks.length, last && last.epoch, state.settings.window, state.settings.symbol, state.pip].join('|');
    if (cache.key === key) return cache.view;
    var all = digitsAll();
    var win = all.slice(Math.max(0, all.length - state.settings.window));
    cache = { key: key, view: { all: all, n_all: all.length, analysis: DC.analyzeDigits(win), windows: DC.compareWindows(all, WINDOWS) } };
    return cache.view;
  }

  function afterTicksChanged(live) {
    cache.key = null;
    if (live) {
      // 1) Cierra operaciones hipotéticas pendientes con los ticks POSTERIORES a su entrada (fuera de muestra).
      var changed = false;
      var resolved = DC.resolvePendingTrades(state.log, state.ticks);
      resolved.forEach(function (t, i) { if (t !== state.log[i]) changed = true; });
      if (changed) { state.log = resolved; saveLog(); }
      changed = false;
      var paper = DC.resolvePendingTrades(state.paper_trades, state.ticks);
      paper.forEach(function (t, i) { if (t !== state.paper_trades[i]) changed = true; });
      if (changed) { state.paper_trades = paper; savePaper(); }
      // 2) Registra una sugerencia nueva si corresponde, y/o abre una operación de paper trading.
      maybeLogSuggestion();
      maybeOpenPaperTrade();
    }
    scheduleRender();
  }

  function lastEpoch() { var t = state.ticks[state.ticks.length - 1]; return t ? t.epoch : null; }

  function currentSuggestion() {
    var s = state.settings;
    if (!s.suggestions) return null;
    var digits = digitsAll();
    if (s.analysis === 'matches') return DC.suggestMatchesDigit(digits, { window: s.window });
    return DC.suggestParity(digits, { window: s.window });
  }

  function maybeLogSuggestion() {
    var s = state.settings;
    if (!s.enabled || !s.suggestions || s.analysis === 'compare' && false) return;
    var kind = s.analysis === 'matches' ? 'matches' : 'evenodd';
    var pending = state.log.some(function (t) { return t.status === 'pending' && t.context && t.context.kind === kind && t.symbol === s.symbol; });
    if (pending) return;
    var sug = currentSuggestion();
    if (!sug || !sug.suggestion) return;
    var epoch = lastEpoch(); if (epoch === null) return;
    var trade = DC.openHypotheticalTrade({
      source: 'suggestion', contract_type: sug.suggestion.contract_type, prediction: sug.suggestion.prediction,
      stake: s.stake, duration: s.duration, symbol: s.symbol, entry_epoch: epoch, window: s.window, method_id: sug.method_id,
      context: { kind: kind, n: sug.n, counts: sug.counts, p_value: sug.p_value, observed_pct: sug.observed_pct, theoretical_pct: sug.theoretical_pct, alpha: sug.alpha },
      quote: quoteForTrade(sug.suggestion.contract_type, sug.suggestion.prediction)
    });
    if (!trade) return;
    // Evita registrar dos veces la misma entrada (p. ej. tras un reinicio del panel).
    if (state.log.some(function (t) { return t.id === trade.id; })) return;
    state.log.push(trade); saveLog();
  }

  function maybeOpenPaperTrade() {
    var p = state.settings.paper;
    if (!state.settings.enabled || !p.active) return;
    if (state.paper_trades.some(function (t) { return t.status === 'pending' && t.symbol === state.settings.symbol; })) return;
    var digits = digitsAll();
    var epoch = lastEpoch(); if (epoch === null) return;
    var pick = DC.decideStrategy(p.strategy, digits, { contract_type: p.contract_type, prediction: p.digit, window: p.window });
    if (!pick) return;
    var trade = DC.openHypotheticalTrade({
      source: 'paper', contract_type: pick.contract_type, prediction: pick.prediction, stake: p.stake, duration: p.duration,
      symbol: state.settings.symbol, entry_epoch: epoch, window: p.window, method_id: p.strategy,
      quote: quoteForTrade(pick.contract_type, pick.prediction)
    });
    if (trade) { state.paper_trades.push(trade); savePaper(); }
  }

  /* ---------------------------------------------------------------- render: piezas */
  var renderTimer = null;
  function scheduleRender() {
    if (renderTimer) return;
    renderTimer = setTimeout(function () { renderTimer = null; render(); }, 250);
  }
  function flushRender() { clearTimeout(renderTimer); renderTimer = null; render(); }

  var STATUS_TEXT = {
    disabled: 'Desactivado', connecting: 'Conectando…', loading: 'Cargando historial…', live: 'En vivo',
    reconnecting: 'Reconectando…', error: 'Error de conexión'
  };

  function statusLine() {
    var s = state.settings;
    if (!s.enabled) return 'Desactivado';
    if (state.status === 'live') return 'Activo · ' + esc(s.symbol) + ' · ' + state.ticks.length.toLocaleString() + ' ticks';
    return (STATUS_TEXT[state.status] || state.status) + (state.error ? ' — ' + esc(state.error) : '');
  }

  function symbolName(sym) {
    var list = state.symbols || [];
    for (var i = 0; i < list.length; i++) if (list[i].symbol === sym) return list[i].name;
    for (var j = 0; j < FALLBACK_SYMBOLS.length; j++) if (FALLBACK_SYMBOLS[j][0] === sym) return FALLBACK_SYMBOLS[j][1];
    return sym;
  }

  function fmtQuote(q) { return isNum(q) ? (state.pip !== null ? q.toFixed(state.pip) : String(q)) : '—'; }

  function bar(pct, max, cls) {
    var w = isNum(pct) && max > 0 ? Math.max(0, Math.min(100, (pct / max) * 100)) : 0;
    return '<span class="da-bar"><i class="' + (cls || '') + '" style="width:' + w.toFixed(1) + '%"></i></span>';
  }

  function sectionStatus() {
    var s = state.settings, last = state.ticks[state.ticks.length - 1];
    var items = [
      ['Estado del analizador', s.enabled ? 'Activo' : 'Desactivado'],
      ['Conexión', STATUS_TEXT[state.status] || state.status],
      ['Activo', esc(symbolName(s.symbol)) + ' (' + esc(s.symbol) + ')'],
      ['Ticks recibidos (sesión)', state.session_ticks.toLocaleString()],
      ['Ticks en memoria', state.ticks.length.toLocaleString()],
      ['Último tick', last ? fmtQuote(last.quote) : '—'],
      ['Último dígito', last && last.digit !== null ? '<b class="da-big">' + last.digit + '</b>' : '—'],
      ['Última actualización', fmtTime(state.last_tick_at)],
      ['Precisión (decimales)', state.pip !== null ? state.pip : 'desconocida'],
      ['Reconexiones / duplicados', state.reconnects + ' / ' + state.duplicates]
    ];
    var html = '<div class="da-grid da-status">' + items.map(function (it) {
      return '<div class="da-stat"><span>' + it[0] + '</span><strong>' + it[1] + '</strong></div>';
    }).join('') + '</div>';
    if (state.error) html += '<p class="da-note da-bad">' + esc(state.error) + '</p>';
    if (!s.enabled) html += '<p class="da-note">El analizador está desactivado: actívalo para recibir ticks reales de Deriv. No se muestran datos de ejemplo.</p>';
    if (s.enabled && state.pip === null && state.ticks.length) html += '<p class="da-note da-warn">Precisión del instrumento desconocida: los dígitos no son fiables y se omiten hasta conocerla.</p>';
    return html;
  }

  function sampleBanner(a) {
    var req = state.settings.window;
    if (a.n === 0) return '<p class="da-note da-warn">Sin datos: todavía no hay ticks analizables. Información insuficiente.</p>';
    if (a.n < req) return '<p class="da-note da-warn">Muestra insuficiente: solo hay ' + a.n.toLocaleString() + ' de ' + req.toLocaleString() + ' ticks para esta ventana. Las cifras son parciales.</p>';
    return '';
  }

  function distributionChart(a, selected) {
    var W = 320, H = 120, padL = 4, bw = 24, gap = 7, top = 8, base = 100;
    var max = Math.max(12, Math.max.apply(null, a.pct.map(function (p) { return p || 0; })) + 1);
    var y = function (p) { return base - (p / max) * (base - top); };
    var bars = a.pct.map(function (p, i) {
      var x = padL + i * (bw + gap);
      var h = isNum(p) ? base - y(p) : 0;
      var sig = a.digit_tests && a.digit_tests[i].significant;
      return '<rect class="da-svg-bar' + (i === selected ? ' sel' : '') + (sig ? ' sig' : '') + '" x="' + x + '" y="' + (base - h).toFixed(1) + '" width="' + bw + '" height="' + h.toFixed(1) + '" rx="3"/>' +
        '<text x="' + (x + bw / 2) + '" y="' + (base + 13) + '" text-anchor="middle" class="da-svg-t">' + i + '</text>';
    }).join('');
    var ey = y(10).toFixed(1);
    return '<svg class="da-chart" viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="Distribución de dígitos (%)">' + bars +
      '<line x1="0" x2="' + W + '" y1="' + ey + '" y2="' + ey + '" class="da-svg-exp"/><text x="' + (W - 2) + '" y="' + (Number(ey) - 3) + '" text-anchor="end" class="da-svg-t">10% teórico</text></svg>';
  }

  function sectionMatches(v) {
    var a = v.analysis, sel = state.settings.digit;
    var html = '<h3>Matches · dígito 0-9</h3>' + sampleBanner(a);
    html += '<div class="da-digits">' + DC.DIGIT_LIST.map(function (d) {
      var dist = a.distance_since_last[d];
      var sig = a.digit_tests && a.digit_tests[d].significant;
      return '<button type="button" class="da-digit' + (d === sel ? ' sel' : '') + (sig ? ' sig' : '') + '" data-da-digit="' + d + '" aria-pressed="' + (d === sel) + '">' +
        '<b>' + d + '</b><span>' + (a.n ? a.counts[d].toLocaleString() : '—') + '</span><span>' + fmtPct(a.pct[d]) + '</span>' +
        bar(a.pct[d], 20, d === sel ? 'sel' : '') +
        '<small>' + (a.n ? (dist === null ? 'sin aparición' : dist === 0 ? 'último tick' : 'hace ' + dist) : '—') + '</small>' +
        '<small>racha máx ' + (a.n ? a.longest_streak[d] : '—') + '</small></button>';
    }).join('') + '</div>';
    html += distributionChart(a, sel);
    if (a.n) {
      html += '<ul class="da-list">' +
        '<li>Ticks analizados: <b>' + a.n.toLocaleString() + '</b> (ventana ' + state.settings.window.toLocaleString() + '). Esperado por dígito: ' + fmtNum(a.expected_per_digit, 1) + '.</li>' +
        '<li>Racha actual: ' + (a.current_streak ? 'dígito <b>' + a.current_streak.digit + '</b> × ' + a.current_streak.length : '—') + '. Más frecuente: <b>' + a.most_frequent + '</b> · menos frecuente: <b>' + a.least_frequent + '</b>.</li>' +
        '<li>Distribución acumulada: ' + a.cumulative_pct.map(function (p, i) { return i + '→' + fmtPct(p, 0); }).join(' · ') + '</li>' +
        (a.uniformity ? '<li>Prueba de uniformidad χ² = ' + fmtNum(a.uniformity.statistic, 2) + ' (9 g.l.), p = ' + fmtP(a.uniformity.p_value) + ' → ' +
          (a.uniformity.p_value < 0.01 ? '<b>desviación estadísticamente significativa (p &lt; 0.01)</b>' : 'sin desviación significativa respecto al 10% teórico') + '.</li>' : '<li>Prueba de uniformidad: información insuficiente (se requieren al menos ' + DC.MIN_SAMPLE_UNIFORMITY + ' ticks).</li>') +
        '</ul>';
    }
    html += suggestionBox('matches', v);
    return html;
  }

  function suggestionBox(kind, v) {
    var s = state.settings;
    if (!s.suggestions) return '<div class="da-box"><b>Sugerencias experimentales desactivadas.</b> Puedes activarlas en los controles de arriba.</div>';
    var sug = currentSuggestion();
    var method = DC.SUGGESTION_METHODS[kind === 'matches' ? 'matches' : 'evenodd'];
    var head, action = '';
    if (sug && sug.suggestion) {
      var sg = sug.suggestion;
      head = kind === 'matches'
        ? 'Sugerencia experimental: dígito <b>' + sg.prediction + '</b> (observado ' + fmtPct(sug.observed_pct) + ' vs ' + sug.theoretical_pct + '% teórico; p = ' + fmtP(sug.p_value) + ')'
        : 'Sugerencia experimental: <b>' + (sg.contract_type === 'DIGITEVEN' ? 'Even' : 'Odd') + '</b> (observado ' + fmtPct(sug.observed_pct) + ' vs 50% teórico; p = ' + fmtP(sug.p_value) + ')';
      if (kind === 'matches') action = ' <button type="button" class="da-btn" data-da-use-digit="' + sg.prediction + '">Usar como dígito seleccionado</button>';
    } else {
      head = 'Sin sugerencia: ' + esc(REASON_TEXT[sug && sug.reason] || 'datos insuficientes') + '.';
    }
    return '<div class="da-box"><div>' + head + action + '</div>' +
      '<p class="da-note">Señal experimental, <b>no una predicción ni una garantía</b>. Una desviación pasada no implica que continúe.</p>' +
      '<details><summary>Metodología, datos y limitaciones</summary><p><b>' + esc(method.title) + '</b> (' + esc(method.id) + '): ' + esc(method.description) + '</p>' +
      '<p>Datos usados: ventana de ' + (sug ? sug.n : 0).toLocaleString() + ' ticks reales de ' + esc(s.symbol) + '; alfa = ' + (sug ? sug.alpha : '—') + '.</p><ul>' +
      method.limitations.map(function (l) { return '<li>' + esc(l) + '</li>'; }).join('') + '</ul>' +
      '<p>Cada sugerencia se registra y se evalúa con ticks posteriores (pestaña Registro). El rendimiento validado es solo el de ese registro fuera de muestra.</p></details></div>';
  }

  function chips(digits) {
    return '<div class="da-chips">' + digits.map(function (d) {
      return '<span class="da-chip ' + (d % 2 === 0 ? 'e' : 'o') + '" title="Dígito ' + d + '">' + (d % 2 === 0 ? 'E' : 'O') + '</span>';
    }).join('') + '</div>';
  }

  function windowsTable(v, label, pick) {
    var rows = v.windows.map(function (w) {
      if (!w.available) return '<tr class="da-off"><td>' + w.window.toLocaleString() + '</td><td colspan="3">no disponible (' + w.have.toLocaleString() + ' ticks)</td></tr>';
      return '<tr' + (w.window === state.settings.window ? ' class="cur"' : '') + '><td>' + w.window.toLocaleString() + '</td>' + pick(w.analysis) + '</tr>';
    }).join('');
    return '<div class="da-scroll"><table class="da-table"><thead><tr><th>Ventana</th>' + label + '</tr></thead><tbody>' + rows + '</tbody></table></div>';
  }

  function sectionEvenOdd(v) {
    var a = v.analysis, focus = state.settings.analysis;
    var html = '<h3>' + (focus === 'compare' ? 'Even vs Odd' : focus === 'even' ? 'Even (0, 2, 4, 6, 8)' : 'Odd (1, 3, 5, 7, 9)') + '</h3>' + sampleBanner(a);
    if (a.n) {
      html += '<div class="da-eo">' +
        '<div class="da-eo-col' + (focus === 'even' ? ' sel' : '') + '"><span>Even</span><b>' + fmtPct(a.even_pct) + '</b><small>' + a.even_count.toLocaleString() + ' ticks</small>' + bar(a.even_pct, 100, 'e') + '</div>' +
        '<div class="da-eo-col' + (focus === 'odd' ? ' sel' : '') + '"><span>Odd</span><b>' + fmtPct(a.odd_pct) + '</b><small>' + a.odd_count.toLocaleString() + ' ticks</small>' + bar(a.odd_pct, 100, 'o') + '</div></div>';
      html += '<p class="da-note">Últimos resultados (E = par, O = impar; el más reciente a la derecha):</p>' + chips(a.last_digits.slice(-40));
      html += '<ul class="da-list">' +
        '<li>Racha actual: ' + (a.parity_streak ? (a.parity_streak.parity === 'even' ? 'Even' : 'Odd') + ' × ' + a.parity_streak.length : '—') + ' · racha máxima Even ' + a.longest_parity_streak.even + ', Odd ' + a.longest_parity_streak.odd + '.</li>' +
        '<li>Frecuencia de alternancia: <b>' + fmtPct(isNum(a.alternation_rate) ? a.alternation_rate * 100 : null) + '</b> (≈50% si los ticks son independientes).</li>' +
        (a.parity_test ? '<li>Prueba de paridad: z = ' + fmtNum(a.parity_test.z, 2) + ', p = ' + fmtP(a.parity_test.p_value) + ' → ' + (a.parity_test.p_value < 0.01 ? '<b>diferencia significativa (p &lt; 0.01)</b>' : 'sin diferencia significativa respecto al 50%') + '.</li>' : '<li>Prueba de paridad: información insuficiente.</li>') +
        '</ul>';
      html += '<h4>Dígitos que componen cada grupo</h4><div class="da-grid da-mini">' +
        [[0, 2, 4, 6, 8, 'Even'], [1, 3, 5, 7, 9, 'Odd']].map(function (g) {
          return '<div class="da-minicol"><b>' + g[5] + '</b>' + g.slice(0, 5).map(function (d) {
            return '<div class="da-minirow"><span>' + d + '</span>' + bar(a.pct[d], 20, g[5] === 'Even' ? 'e' : 'o') + '<em>' + fmtPct(a.pct[d]) + '</em></div>';
          }).join('') + '</div>';
        }).join('') + '</div>';
      html += '<h4>Comparación de ventanas</h4>' + windowsTable(v, '<th>% Even</th><th>% Odd</th><th>Alternancia</th>', function (w) {
        return '<td>' + fmtPct(w.even_pct) + '</td><td>' + fmtPct(w.odd_pct) + '</td><td>' + fmtPct(isNum(w.alternation_rate) ? w.alternation_rate * 100 : null) + '</td>';
      });
      html += evenOddChart(v);
    }
    html += suggestionBox('evenodd', v);
    return html;
  }

  function evenOddChart(v) {
    var avail = v.windows.filter(function (w) { return w.available; });
    if (!avail.length) return '';
    var W = 320, H = 110, bw = 34, gap = 22, base = 90, top = 10;
    var y = function (p) { return base - (p / 100) * (base - top); };
    var bars = avail.map(function (w, i) {
      var x = 10 + i * (bw + gap), p = w.analysis.even_pct;
      return '<rect class="da-svg-bar e" x="' + x + '" y="' + y(p).toFixed(1) + '" width="' + bw + '" height="' + (base - y(p)).toFixed(1) + '" rx="3"/>' +
        '<text x="' + (x + bw / 2) + '" y="' + (base + 13) + '" text-anchor="middle" class="da-svg-t">' + w.window + '</text>' +
        '<text x="' + (x + bw / 2) + '" y="' + (y(p) - 3).toFixed(1) + '" text-anchor="middle" class="da-svg-t">' + p.toFixed(1) + '</text>';
    }).join('');
    var ey = y(50).toFixed(1);
    return '<svg class="da-chart" viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="% de pares por ventana">' + bars +
      '<line x1="0" x2="' + W + '" y1="' + ey + '" y2="' + ey + '" class="da-svg-exp"/><text x="' + (W - 2) + '" y="' + (Number(ey) - 3) + '" text-anchor="end" class="da-svg-t">50% teórico</text></svg>';
  }

  /* ---- cotizaciones */
  function quoteCard(kind, v) {
    var s = state.settings, a = v.analysis;
    var title = kind === 'matches' ? 'Matches · dígito ' + s.digit : kind === 'even' ? 'Even' : 'Odd';
    var contract = CONTRACT_OF[kind];
    var q = freshQuote(kind);
    var theo = DC.getTheoreticalWinProbability(contract, kind === 'matches' ? s.digit : null);
    var html = '<div class="da-card"><h4>' + title + ' <small>' + contract + '</small></h4>';
    if (!q) {
      var err = state.quote_errors[kind];
      html += '<p class="da-note da-warn">' + (state.quotes[kind] ? 'Cotización desactualizada.' : err ? 'No se pudo obtener la cotización: ' + esc(err) : s.enabled ? 'Cotización no disponible todavía.' : 'Analizador desactivado: sin cotización real.') + '</p>' +
        '<dl><dt>Probabilidad teórica</dt><dd>' + fmtProb(theo, 1) + '</dd></dl></div>';
      return html;
    }
    var econ = DC.economicsFromProposal({ ask_price: q.ask_price, payout: q.payout }, contract, kind === 'matches' ? s.digit : null, q.stake);
    if (!econ) return html + '<p class="da-note da-warn">Cotización inválida.</p></div>';
    var successes = kind === 'matches' ? a.counts[s.digit] : kind === 'even' ? a.even_count : a.odd_count;
    var edge = DC.assessEdge({ successes: successes, n: a.n, price: econ.price, payout: econ.payout, comparisons: COMPARISONS[kind], theoretical_probability: theo });
    var est = edge.estimate;
    html += '<dl>' +
      '<dt>Cotización real</dt><dd>hace ' + Math.round((Date.now() - q.received_at) / 1000) + ' s · ' + q.duration + ' tick(s)</dd>' +
      '<dt>Stake</dt><dd>' + fmtMoney(econ.stake) + ' ' + esc(s.currency) + '</dd>' +
      '<dt>Precio de compra</dt><dd>' + fmtMoney(econ.price) + '</dd>' +
      '<dt>Payout total</dt><dd>' + fmtMoney(econ.payout) + '</dd>' +
      '<dt>Ganancia neta potencial</dt><dd class="da-good">' + fmtMoney(econ.net_profit) + '</dd>' +
      '<dt>Pérdida potencial</dt><dd class="da-bad">' + fmtMoney(-econ.max_loss) + '</dd>' +
      '<dt>Ratio de payout</dt><dd>' + fmtNum(econ.payout_ratio, 3) + '×</dd>' +
      '<dt>Prob. de equilibrio (1/ratio)</dt><dd>' + fmtProb(econ.breakeven_probability) + '</dd>' +
      '<dt>Prob. teórica (modelo uniforme)</dt><dd>' + fmtProb(theo, 1) + '</dd>' +
      '<dt>Expectativa teórica por contrato</dt><dd class="' + (econ.expected_value < 0 ? 'da-bad' : 'da-good') + '">' + fmtMoney(econ.expected_value) + ' (' + fmtPct(econ.expected_value_ratio * 100, 1) + ')</dd>' +
      '<dt>Frecuencia observada (ventana)</dt><dd>' + (a.n ? fmtProb(successes / a.n) + ' de ' + a.n.toLocaleString() : '—') + '</dd>' +
      '<dt>Prob. estimada (IC 95% corregido)</dt><dd>' + (est && est.available ? fmtProb(est.p_hat) + ' [' + fmtProb(est.ci_low) + ' – ' + fmtProb(est.ci_high) + ']' : 'información insuficiente') + '</dd>' +
      '<dt>Expectativa con frecuencia observada</dt><dd>' + (edge.expected_value && isNum(edge.expected_value.observed) ? fmtMoney(edge.expected_value.observed) + ' (rango ' + fmtMoney(edge.expected_value.low) + ' a ' + fmtMoney(edge.expected_value.high) + ')' : '—') + '</dd></dl>' +
      '<p class="da-verdict ' + edge.status + '">' + esc(edge.message) + '</p></div>';
    return html;
  }

  function sectionQuotes(v) {
    var s = state.settings;
    var html = '<div class="da-note">Datos de propuestas reales de Deriv (<code>proposal</code>) para ' + esc(s.symbol) + '. Si el servidor no entrega una cotización no se inventa ninguna. ' +
      'La probabilidad de equilibrio es solo el umbral de rentabilidad bajo ese pago; <b>no</b> es la probabilidad real de ganar.</div>';
    html += '<div class="da-cards">' + ['matches', 'even', 'odd'].map(function (k) { return quoteCard(k, v); }).join('') + '</div>';
    var qe = freshQuote('even'), qo = freshQuote('odd');
    html += '<h4>Even vs Odd</h4>';
    if (qe && qo) {
      var re = qe.payout / qe.ask_price, ro = qo.payout / qo.ask_price;
      html += '<div class="da-scroll"><table class="da-table"><thead><tr><th></th><th>Even</th><th>Odd</th><th>Diferencia</th></tr></thead><tbody>' +
        '<tr><td>Precio</td><td>' + fmtMoney(qe.ask_price) + '</td><td>' + fmtMoney(qo.ask_price) + '</td><td>' + fmtMoney(qe.ask_price - qo.ask_price) + '</td></tr>' +
        '<tr><td>Payout total</td><td>' + fmtMoney(qe.payout) + '</td><td>' + fmtMoney(qo.payout) + '</td><td>' + fmtMoney(qe.payout - qo.payout) + '</td></tr>' +
        '<tr><td>Ganancia neta</td><td>' + fmtMoney(qe.payout - qe.ask_price) + '</td><td>' + fmtMoney(qo.payout - qo.ask_price) + '</td><td>' + fmtMoney((qe.payout - qe.ask_price) - (qo.payout - qo.ask_price)) + '</td></tr>' +
        '<tr><td>Prob. de equilibrio</td><td>' + fmtProb(1 / re) + '</td><td>' + fmtProb(1 / ro) + '</td><td>' + fmtProb(1 / re - 1 / ro) + '</td></tr>' +
        '<tr><td>Frecuencia observada</td><td>' + fmtPct(v.analysis.even_pct) + '</td><td>' + fmtPct(v.analysis.odd_pct) + '</td><td>' + (isNum(v.analysis.even_pct) ? fmtPct(v.analysis.even_pct - v.analysis.odd_pct) : '—') + '</td></tr>' +
        '</tbody></table></div><p class="da-note">No se elige un lado solo por la frecuencia reciente: un 50% teórico de acierto no implica rentabilidad si el payout es menor que 2×.</p>';
    } else {
      html += '<p class="da-note da-warn">Se necesitan cotizaciones reales recientes de Even y Odd para compararlas.</p>';
    }
    html += '<details class="da-box"><summary>Calculadora ilustrativa (no son cotizaciones reales)</summary>' +
      '<label class="da-field">Ratio de pago total por 1 de inversión<input type="number" step="0.01" min="1.01" value="7.33" data-da-calc-ratio></label>' +
      '<div data-da-calc-table></div><p class="da-note">Ejemplo matemático con una proporción aproximada (7.33 por defecto). Para comprar contratos la app consulta siempre las propuestas reales de Deriv.</p></details>';
    return html;
  }

  function renderCalc(root) {
    var input = root.querySelector('[data-da-calc-ratio]'), out = root.querySelector('[data-da-calc-table]');
    if (!input || !out) return;
    var ratio = Number(input.value);
    var rows = DC.buildPayoutTable(ratio);
    out.innerHTML = rows.length
      ? '<div class="da-scroll"><table class="da-table"><thead><tr><th>Inversión</th><th>Pago total</th><th>Ganancia neta</th></tr></thead><tbody>' +
        rows.map(function (r) { return '<tr><td>$' + r.stake + '</td><td>$' + r.payout.toFixed(2) + '</td><td>$' + r.net_profit.toFixed(2) + '</td></tr>'; }).join('') +
        '</tbody></table></div><p class="da-note">Probabilidad de equilibrio = 1 / ratio = ' + fmtProb(1 / ratio) + '.</p>'
      : '<p class="da-note da-warn">Ingresa un ratio mayor que 1.</p>';
  }

  /* ---- simulador */
  function ratioFromInput() {
    var r = Number(state.settings.sim.payout_ratio);
    return isNum(r) && r > 1 ? r : null;
  }

  function simConfig(extra) {
    var sm = state.settings.sim;
    var cfg = {
      strategy: sm.strategy, contract_type: sm.contract_type, prediction: sm.digit, stake: sm.stake, duration: sm.duration,
      window: sm.window, initial_balance: sm.initial_balance, payout_ratio: ratioFromInput() || undefined, periods: 5
    };
    for (var k in extra) cfg[k] = extra[k];
    return cfg;
  }

  var STRATS_FOR = {
    DIGITMATCH: ['fixed', 'hot_digit', 'cold_digit', 'statistical_suggestion'],
    DIGITEVEN: ['fixed', 'parity_hot', 'parity_cold', 'parity_follow_last', 'parity_reverse_last', 'statistical_suggestion'],
    DIGITODD: ['fixed', 'parity_hot', 'parity_cold', 'parity_follow_last', 'parity_reverse_last', 'statistical_suggestion']
  };

  function equitySvg(res) {
    var curve = res.equity_curve; if (!curve || curve.length < 2) return '';
    var W = 320, H = 110, min = Math.min.apply(null, curve), max = Math.max.apply(null, curve);
    if (max === min) { max += 1; min -= 1; }
    var step = Math.max(1, Math.floor(curve.length / 300));
    var pts = [];
    for (var i = 0; i < curve.length; i += step) pts.push((i / (curve.length - 1) * W).toFixed(1) + ',' + (100 - (curve[i] - min) / (max - min) * 90).toFixed(1));
    pts.push(W + ',' + (100 - (curve[curve.length - 1] - min) / (max - min) * 90).toFixed(1));
    var y0 = (100 - (res.initial_balance - min) / (max - min) * 90).toFixed(1);
    return '<svg class="da-chart" viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="Balance simulado"><line x1="0" x2="' + W + '" y1="' + y0 + '" y2="' + y0 + '" class="da-svg-exp"/><polyline points="' + pts.join(' ') + '" class="da-svg-line"/></svg>';
  }

  function resultBlock(res, title) {
    var ratio = ratioFromInput();
    var html = '<h4>' + esc(title) + '</h4>';
    html += res.warnings.map(function (w) { return '<p class="da-note da-warn">' + esc(WARNING_TEXT[w]) + '</p>'; }).join('');
    if (res.trade_count === 0) return html + '<p class="da-note da-warn">Sin operaciones: ' + (res.digits_used < 2 ? 'no hay ticks suficientes.' : 'la estrategia no generó entradas con estos datos (¿ventana mayor que los ticks disponibles?).') + ' Información insuficiente.</p>';
    html += '<div class="da-grid da-status">' + [
      ['Operaciones', res.trade_count.toLocaleString()],
      ['Ganadas / perdidas', res.wins + ' / ' + res.losses],
      ['Tasa de acierto', fmtProb(res.hit_rate, 2) + (res.hit_rate_ci ? ' <small>[' + fmtProb(res.hit_rate_ci.low, 1) + ' – ' + fmtProb(res.hit_rate_ci.high, 1) + ']</small>' : '')],
      ['Acierto teórico medio', fmtProb(res.theoretical_rate, 2)],
      ['Balance simulado', res.has_payout ? fmtMoney(res.final_balance) : '—'],
      ['Ganancia / pérdida neta', res.has_payout ? fmtMoney(res.net_profit) : '—'],
      ['Expectativa por operación', res.has_payout ? fmtMoney(res.expectancy_per_trade) : '—'],
      ['Drawdown máximo', res.has_payout ? fmtMoney(res.max_drawdown) + ' (' + fmtPct(res.max_drawdown_pct, 1) + ')' : '—'],
      ['Factor de beneficio', res.has_payout && isNum(res.profit_factor) ? fmtNum(res.profit_factor, 2) : '—'],
      ['Entradas omitidas', res.skipped.toLocaleString()]
    ].map(function (it) { return '<div class="da-stat"><span>' + it[0] + '</span><strong>' + it[1] + '</strong></div>'; }).join('') + '</div>';
    html += equitySvg(res);
    if (ratio && res.has_payout) {
      var e = DC.assessEdge({ successes: res.wins, n: res.trade_count, price: 1, payout: ratio, comparisons: res.comparisons || 1, theoretical_probability: res.theoretical_rate });
      html += '<p class="da-verdict ' + e.status + '">' + esc(e.message) + '</p>';
    }
    html += '<div class="da-scroll"><table class="da-table"><thead><tr><th>Período (operaciones)</th><th>Acierto</th><th>Ganancia neta</th></tr></thead><tbody>' +
      res.period_results.map(function (p) { return '<tr><td>' + p.from_trade + '–' + p.to_trade + '</td><td>' + fmtProb(p.hit_rate, 1) + '</td><td>' + (p.net_profit === null ? '—' : fmtMoney(p.net_profit)) + '</td></tr>'; }).join('') +
      '</tbody></table></div>';
    return html;
  }

  function runBacktestUI(mode) {
    var sm = state.settings.sim, out;
    var digits, source, label;
    if (mode === 'synthetic') {
      digits = DC.generateSyntheticDigits(clampInt(sm.synthetic_count, 100, 200000, 5000), clampInt(sm.synthetic_seed, 1, 2147483647, 1));
      source = 'synthetic'; label = 'Simulación sintética (datos aleatorios, NO reales)';
    } else {
      digits = digitsAll(); source = 'historical'; label = 'Backtesting sobre ticks reales de ' + state.settings.symbol;
      if (digits.length < sm.window + sm.duration + 10) {
        state.sim_result = { mode: mode, html: '<p class="da-note da-warn">Información insuficiente: solo hay ' + digits.length.toLocaleString() + ' ticks reales y la estrategia necesita al menos ' + (sm.window + sm.duration + 10).toLocaleString() + '.</p>' };
        return;
      }
    }
    var cfg = simConfig({ digits: digits, source: source });
    var main = DC.runBacktest(cfg);
    var html = '<p class="da-note">' + esc(label) + ' · ' + digits.length.toLocaleString() + ' dígitos · sin información futura: cada entrada decide solo con los ticks anteriores.</p>' + resultBlock(main, STRATEGY_LABEL(main.strategy));
    var cmp = DC.compareStrategies(cfg, STRATS_FOR[sm.contract_type] || ['fixed']);
    var ratio = ratioFromInput();
    html += '<h4>Comparación de estrategias (mismos datos)</h4><div class="da-scroll"><table class="da-table"><thead><tr><th>Estrategia</th><th>Op.</th><th>Acierto</th><th>Teórico</th><th>Neto</th><th>DD máx</th><th>Veredicto</th></tr></thead><tbody>' +
      cmp.map(function (r) {
        var verdict = 'información insuficiente';
        if (ratio && r.has_payout && r.trade_count) {
          verdict = ({ insufficient: 'información insuficiente', positive_evidence: 'evidencia positiva*', no_evidence: 'sin evidencia', negative_evidence: 'por debajo del equilibrio' })[DC.assessEdge({ successes: r.wins, n: r.trade_count, price: 1, payout: ratio, comparisons: r.comparisons, theoretical_probability: r.theoretical_rate }).status];
        }
        return '<tr><td>' + esc(r.strategy_label) + '</td><td>' + r.trade_count + '</td><td>' + fmtProb(r.hit_rate, 1) + '</td><td>' + fmtProb(r.theoretical_rate, 1) + '</td><td>' + (r.has_payout ? fmtMoney(r.net_profit) : '—') + '</td><td>' + (r.has_payout ? fmtMoney(r.max_drawdown) : '—') + '</td><td>' + verdict + '</td></tr>';
      }).join('') + '</tbody></table></div><p class="da-note">*Al comparar ' + cmp.length + ' estrategias sobre los mismos datos, el intervalo se corrige por comparaciones múltiples. Aun así es evidencia histórica, no una garantía.</p>';
    if (sm.strategy !== 'fixed' && sm.strategy !== 'parity_follow_last' && sm.strategy !== 'parity_reverse_last') {
      var wins = DC.compareBacktestWindows(cfg, [100, 500, 1000, 5000]);
      html += '<h4>Ventanas de la estrategia</h4><div class="da-scroll"><table class="da-table"><thead><tr><th>Ventana</th><th>Op.</th><th>Acierto</th><th>Neto</th></tr></thead><tbody>' +
        wins.map(function (r) { return '<tr><td>' + r.window + '</td><td>' + r.trade_count + '</td><td>' + fmtProb(r.hit_rate, 1) + '</td><td>' + (r.has_payout ? fmtMoney(r.net_profit) : '—') + '</td></tr>'; }).join('') + '</tbody></table></div>';
    }
    state.sim_result = { mode: mode, html: html };
  }
  function STRATEGY_LABEL(id) { return DC.STRATEGY_LABELS[id] || id; }

  function stratOptions(selected, contract_type) {
    return (STRATS_FOR[contract_type] || ['fixed']).map(function (id) {
      return '<option value="' + id + '"' + (id === selected ? ' selected' : '') + '>' + esc(STRATEGY_LABEL(id)) + '</option>';
    }).join('');
  }

  function contractOptions(selected) {
    return [['DIGITMATCH', 'Matches'], ['DIGITEVEN', 'Even'], ['DIGITODD', 'Odd']].map(function (c) {
      return '<option value="' + c[0] + '"' + (c[0] === selected ? ' selected' : '') + '>' + c[1] + '</option>';
    }).join('');
  }

  function digitOptions(selected) {
    return DC.DIGIT_LIST.map(function (d) { return '<option value="' + d + '"' + (d === selected ? ' selected' : '') + '>' + d + '</option>'; }).join('');
  }

  function sectionSimulator() {
    var sm = state.settings.sim, p = state.settings.paper;
    var live = freshQuote(sm.contract_type === 'DIGITMATCH' ? 'matches' : sm.contract_type === 'DIGITEVEN' ? 'even' : 'odd');
    var html = '<div class="da-note">Cuatro modos separados: <b>Backtesting</b> (ticks reales pasados), <b>Paper trading</b> (ticks reales en vivo, operaciones hipotéticas), <b>Simulación sintética</b> (datos aleatorios) y <b>Operaciones reales</b> (solo en Bot Builder: este panel nunca compra).</div>';
    html += '<h4>Backtesting / simulación</h4><div class="da-form" data-da-simform>' +
      '<label class="da-field">Contrato<select data-da-sim="contract_type">' + contractOptions(sm.contract_type) + '</select></label>' +
      (sm.contract_type === 'DIGITMATCH' ? '<label class="da-field">Dígito (Matches)<select data-da-sim="digit" data-num>' + digitOptions(sm.digit) + '</select></label>' : '') +
      '<label class="da-field">Estrategia<select data-da-sim="strategy">' + stratOptions(sm.strategy, sm.contract_type) + '</select></label>' +
      '<label class="da-field">Inversión<input type="number" min="0.35" step="0.01" value="' + sm.stake + '" data-da-sim="stake" data-num></label>' +
      '<label class="da-field">Duración (ticks)<input type="number" min="1" max="10" step="1" value="' + sm.duration + '" data-da-sim="duration" data-num></label>' +
      '<label class="da-field">Ventana de decisión<select data-da-sim="window" data-num>' + [50, 100, 500, 1000, 5000].map(function (w) { return '<option value="' + w + '"' + (w === sm.window ? ' selected' : '') + '>' + w + '</option>'; }).join('') + '</select></label>' +
      '<label class="da-field">Balance inicial<input type="number" min="1" step="1" value="' + sm.initial_balance + '" data-da-sim="initial_balance" data-num></label>' +
      '<label class="da-field">Ratio de pago total (ej. 1.95)<input type="number" min="1.01" step="0.01" placeholder="obligatorio para ganancias" value="' + esc(sm.payout_ratio) + '" data-da-sim="payout_ratio"></label>' +
      '</div><div class="da-actions">' +
      '<button type="button" class="da-btn" data-da-run="historical">Ejecutar backtesting</button>' +
      (live ? '<button type="button" class="da-btn ghost" data-da-use-quote="' + (live.payout / live.ask_price).toFixed(4) + '">Usar ratio de la cotización actual (' + fmtNum(live.payout / live.ask_price, 3) + '×)</button>' : '<span class="da-note">Sin cotización real reciente para este contrato: indica el ratio manualmente (será un supuesto).</span>') +
      '</div>';
    html += '<h4>Simulación sintética</h4><div class="da-form"><label class="da-field">Dígitos aleatorios<input type="number" min="100" max="200000" step="100" value="' + sm.synthetic_count + '" data-da-sim="synthetic_count" data-num></label>' +
      '<label class="da-field">Semilla<input type="number" min="1" step="1" value="' + sm.synthetic_seed + '" data-da-sim="synthetic_seed" data-num></label></div>' +
      '<div class="da-actions"><button type="button" class="da-btn ghost" data-da-run="synthetic">Ejecutar simulación sintética</button></div>';
    html += '<div data-da-sim-result>' + (state.sim_result ? state.sim_result.html : '') + '</div>';

    var ps = DC.summarizeTrades(state.paper_trades);
    html += '<h4>Paper trading (en vivo, sin dinero)</h4><div class="da-form" data-da-paperform>' +
      '<label class="da-field">Contrato<select data-da-paper="contract_type">' + contractOptions(p.contract_type) + '</select></label>' +
      (p.contract_type === 'DIGITMATCH' ? '<label class="da-field">Dígito<select data-da-paper="digit" data-num>' + digitOptions(p.digit) + '</select></label>' : '') +
      '<label class="da-field">Estrategia<select data-da-paper="strategy">' + stratOptions(p.strategy, p.contract_type) + '</select></label>' +
      '<label class="da-field">Duración (ticks)<input type="number" min="1" max="10" value="' + p.duration + '" data-da-paper="duration" data-num></label>' +
      '<label class="da-field">Ventana<select data-da-paper="window" data-num>' + [50, 100, 500, 1000, 5000].map(function (w) { return '<option value="' + w + '"' + (w === p.window ? ' selected' : '') + '>' + w + '</option>'; }).join('') + '</select></label></div>' +
      '<div class="da-actions"><button type="button" class="da-btn' + (p.active ? ' on' : '') + '" data-da-paper-toggle>' + (p.active ? 'Detener paper trading' : 'Iniciar paper trading') + '</button>' +
      '<button type="button" class="da-btn ghost" data-da-paper-clear>Borrar registro</button></div>' +
      '<p class="da-note">' + (p.active ? (state.settings.enabled ? 'En marcha: una operación hipotética a la vez, liquidada con ticks posteriores.' : 'Activa el analizador para recibir ticks.') : 'Detenido.') +
      ' Resultados: ' + ps.resolved + ' cerradas, ' + ps.pending + ' abierta(s) · acierto ' + fmtProb(ps.hit_rate, 1) + ' · ' +
      (ps.pnl_total === null ? 'sin cotización real para calcular ganancia' : 'ganancia neta con cotizaciones reales ' + fmtMoney(ps.pnl_total) + ' (' + ps.pnl_trades + ' op.)') + '.</p>' + tradesTable(state.paper_trades.slice(-15).reverse());
    html += '<p class="da-note"><b>Operaciones reales:</b> no se ejecutan aquí. Usa Bot Builder; el Digit Analyzer no cambia ningún parámetro del bot.</p>';
    return html;
  }

  function tradeLabel(t) { return (DC.DIGIT_CONTRACT_LABELS[t.contract_type] || t.contract_type) + (t.prediction !== null ? ' ' + t.prediction : ''); }

  function tradesTable(list) {
    if (!list.length) return '<p class="da-note">Sin operaciones registradas.</p>';
    return '<div class="da-scroll"><table class="da-table"><thead><tr><th>Hora</th><th>Activo</th><th>Contrato</th><th>Ventana</th><th>Salida</th><th>Resultado</th><th>G/P hipotética</th></tr></thead><tbody>' +
      list.map(function (t) {
        return '<tr><td>' + fmtTime(t.timestamp) + '</td><td>' + esc(t.symbol) + '</td><td>' + esc(tradeLabel(t)) + '</td><td>' + (t.window || '—') + '</td><td>' + (t.exit_digit === null ? '…' : t.exit_digit) + '</td><td class="' + (t.result === 'win' ? 'da-good' : t.result === 'loss' ? 'da-bad' : '') + '">' + (t.status === 'pending' ? 'pendiente' : t.result === 'win' ? 'gana' : 'pierde') + '</td><td>' + (t.pnl === null ? (t.status === 'pending' ? '…' : 'sin cotización') : fmtMoney(t.pnl)) + '</td></tr>';
      }).join('') + '</tbody></table></div>';
  }

  function sectionLog() {
    var sum = DC.summarizeTrades(state.log);
    var html = '<p class="da-note">Cada sugerencia experimental queda registrada con su método, ventana, datos usados, cotización (si había una real) y su resultado con los ticks <b>posteriores</b>: rendimiento fuera de muestra. No hay martingala ni aumento de stake.</p>';
    html += '<div class="da-grid da-status">' + [
      ['Sugerencias registradas', sum.total], ['Cerradas / pendientes', sum.resolved + ' / ' + sum.pending],
      ['Aciertos', sum.wins + ' (' + fmtProb(sum.hit_rate, 1) + ')'],
      ['IC 95% del acierto', sum.hit_rate_ci ? fmtProb(sum.hit_rate_ci.low, 1) + ' – ' + fmtProb(sum.hit_rate_ci.high, 1) : '—'],
      ['Acierto teórico medio', fmtProb(sum.theoretical_rate, 1)],
      ['G/P hipotética (cotizaciones reales)', sum.pnl_total === null ? '—' : fmtMoney(sum.pnl_total) + ' (' + sum.pnl_trades + ' op.)']
    ].map(function (it) { return '<div class="da-stat"><span>' + it[0] + '</span><strong>' + it[1] + '</strong></div>'; }).join('') + '</div>';
    if (sum.resolved < 30) html += '<p class="da-note da-warn">Rendimiento validado: información insuficiente (menos de 30 sugerencias cerradas).</p>';
    html += tradesTable(state.log.slice(-30).reverse());
    html += '<div class="da-actions"><button type="button" class="da-btn ghost" data-da-log-clear>Borrar registro de sugerencias</button></div>';
    return html;
  }

  /* ---------------------------------------------------------------- panel (DOM) */
  var overlay = null;

  function symbolOptions() {
    var list = state.symbols && state.symbols.length ? state.symbols.map(function (s) { return [s.symbol, s.name]; }) : FALLBACK_SYMBOLS;
    var cur = state.settings.symbol;
    if (!list.some(function (s) { return s[0] === cur; })) list = [[cur, cur]].concat(list);
    return list.map(function (s) { return '<option value="' + esc(s[0]) + '"' + (s[0] === cur ? ' selected' : '') + '>' + esc(s[1]) + ' (' + esc(s[0]) + ')</option>'; }).join('');
  }

  function buildOverlay() {
    if (overlay) return overlay;
    overlay = document.createElement('div');
    overlay.className = 'da-overlay'; overlay.id = 'daOverlay'; overlay.hidden = true;
    overlay.innerHTML =
      '<div class="da-panel" role="dialog" aria-modal="true" aria-label="Digit Analyzer">' +
        '<header class="da-head"><button type="button" class="da-back" data-da-close aria-label="Cerrar">←</button><h2>Digit Analyzer</h2>' +
          '<label class="da-switch" title="Activar o desactivar"><input type="checkbox" data-da-toggle aria-label="Activar Digit Analyzer"><span></span></label></header>' +
        '<div class="da-body">' +
          '<div data-da-sec="status"></div>' +
          '<div class="da-form da-controls">' +
            '<label class="da-field">Activo<select data-da-set="symbol" data-da-symbols></select></label>' +
            '<label class="da-field">Análisis<select data-da-set="analysis">' + Object.keys(ANALYSIS_LABELS).map(function (k) { return '<option value="' + k + '">' + ANALYSIS_LABELS[k] + '</option>'; }).join('') + '</select></label>' +
            '<label class="da-field">Ventana (ticks)<select data-da-set="window" data-num>' + WINDOWS.map(function (w) { return '<option value="' + w + '">' + w.toLocaleString() + '</option>'; }).join('') + '</select></label>' +
            '<label class="da-field">Dígito (Matches)<select data-da-set="digit" data-num>' + digitOptions(0) + '</select></label>' +
            '<label class="da-field">Inversión<input type="number" min="0.35" step="0.01" data-da-set="stake" data-num></label>' +
            '<label class="da-field">Duración (ticks)<input type="number" min="1" max="10" step="1" data-da-set="duration" data-num></label>' +
            '<label class="da-check"><input type="checkbox" data-da-set="suggestions" data-bool> Mostrar sugerencias estadísticas experimentales</label>' +
          '</div>' +
          '<nav class="da-tabs" role="tablist">' + [['analysis', 'Análisis'], ['quotes', 'Cotizaciones'], ['sim', 'Simulador'], ['log', 'Registro']].map(function (t) {
            return '<button type="button" role="tab" data-da-tab="' + t[0] + '">' + t[1] + '</button>';
          }).join('') + '</nav>' +
          '<div data-da-sec="analysis"></div><div data-da-sec="quotes" hidden></div><div data-da-sec="sim" hidden></div><div data-da-sec="log" hidden></div>' +
          '<p class="da-foot">Estadística descriptiva con ticks reales; no es una predicción ni garantiza resultados. Los índices sintéticos se modelan con dígitos equiprobables e independientes.</p>' +
        '</div></div>';
    document.body.appendChild(overlay);
    overlay.addEventListener('click', function (e) { if (e.target === overlay) closePanel(); });
    return overlay;
  }

  function secEl(name) { return overlay && overlay.querySelector('[data-da-sec="' + name + '"]'); }

  // Los formularios (simulador / paper) se re-dibujan solo cuando cambian sus opciones, no con cada tick,
  // para no perder el foco ni lo que el usuario esté escribiendo.
  var simFormKey = '';
  function render() {
    syncCards();
    if (!overlay || overlay.hidden) return;
    var s = state.settings;
    var view = computeView();
    secEl('status').innerHTML = sectionStatus();
    // controles
    var sel = overlay.querySelector('[data-da-symbols]');
    var optKey = (state.symbols ? state.symbols.length : 0) + '|' + s.symbol;
    if (sel.getAttribute('data-key') !== optKey) { sel.innerHTML = symbolOptions(); sel.setAttribute('data-key', optKey); }
    overlay.querySelectorAll('[data-da-set]').forEach(function (el) {
      var key = el.getAttribute('data-da-set');
      if (document.activeElement === el) return;
      if (el.type === 'checkbox') el.checked = !!s[key]; else el.value = String(s[key]);
    });
    overlay.querySelectorAll('[data-da-toggle]').forEach(function (el) { el.checked = s.enabled; });
    overlay.querySelectorAll('.da-field').forEach(function (f) {
      var d = f.querySelector('[data-da-set="digit"]'); if (d) f.style.display = s.analysis === 'matches' ? '' : 'none';
    });
    overlay.querySelectorAll('[data-da-tab]').forEach(function (b) { if (b.tagName === 'BUTTON') b.classList.toggle('on', b.getAttribute('data-da-tab') === state.tab); b.setAttribute && b.setAttribute('aria-selected', b.getAttribute('data-da-tab') === state.tab); });
    ['analysis', 'quotes', 'sim', 'log'].forEach(function (n) { secEl(n).hidden = state.tab !== n; });

    if (state.tab === 'analysis') {
      secEl('analysis').innerHTML = s.analysis === 'matches' ? sectionMatches(view) : sectionEvenOdd(view);
    } else if (state.tab === 'quotes') {
      var qs = secEl('quotes');
      var ratioInput = qs.querySelector('[data-da-calc-ratio]');
      var keep = ratioInput ? ratioInput.value : null, open = qs.querySelector('details.da-box') && qs.querySelector('details.da-box').open;
      if (!(ratioInput && document.activeElement === ratioInput)) {
        qs.innerHTML = sectionQuotes(view);
        var ri = qs.querySelector('[data-da-calc-ratio]'); if (ri && keep) ri.value = keep;
        var det = qs.querySelector('details.da-box'); if (det && open) det.open = true;
        renderCalc(qs);
      }
    } else if (state.tab === 'sim') {
      var sim = secEl('sim');
      var active = document.activeElement;
      if (!(active && sim.contains(active) && /INPUT|SELECT/.test(active.tagName))) {
        var key = JSON.stringify([s.sim, s.paper, state.paper_trades.length, state.paper_trades.filter(function (t) { return t.status === 'pending'; }).length, !!freshQuote('matches'), !!freshQuote('even'), !!freshQuote('odd'), state.sim_result && state.sim_result.mode]);
        if (key !== simFormKey || true) { sim.innerHTML = sectionSimulator(); simFormKey = key; }
      }
    } else if (state.tab === 'log') {
      secEl('log').innerHTML = sectionLog();
    }
  }

  /* ---------------------------------------------------------------- tarjetas del menú de personalizaciones */
  function syncCards() {
    var line = statusLine();
    document.querySelectorAll('[data-da-status]').forEach(function (el) { if (el.innerHTML !== line) el.innerHTML = line; });
    document.querySelectorAll('[data-da-toggle]').forEach(function (el) { if (el.checked !== state.settings.enabled) el.checked = state.settings.enabled; });
  }

  function setEnabled(on) {
    state.settings.enabled = !!on;
    saveSettings();
    if (on) { connect(); } else { disconnect(); }
    flushRender();
  }

  function openPanel(tab) {
    buildOverlay();
    if (tab) state.tab = tab;
    state.panel_open = true;
    overlay.hidden = false;
    document.body.classList.add('panel-open');
    flushRender();
    if (state.settings.enabled) scheduleQuoteRefresh(true);
    var close = overlay.querySelector('[data-da-close]'); if (close) close.focus();
  }

  function closePanel() {
    if (!overlay) return;
    overlay.hidden = true; state.panel_open = false;
    document.body.classList.remove('panel-open');
  }

  /* ---------------------------------------------------------------- eventos (delegación) */
  function parseControl(el) {
    if (el.type === 'checkbox') return el.checked;
    if (el.hasAttribute('data-num')) { var n = Number(el.value); return isFinite(n) ? n : NaN; }
    return el.value;
  }

  document.addEventListener('click', function (e) {
    var t = e.target;
    if (!t || !t.closest) return;
    var el;
    if ((el = t.closest('[data-da-open]'))) { openPanel(); return; }
    if (!overlay || !overlay.contains(t)) return;
    if (t.closest('[data-da-close]')) { closePanel(); return; }
    if ((el = t.closest('button[data-da-tab]'))) { state.tab = el.getAttribute('data-da-tab'); flushRender(); return; }
    if ((el = t.closest('[data-da-digit]'))) { state.settings.digit = Number(el.getAttribute('data-da-digit')); saveSettings(); scheduleQuoteRefresh(); flushRender(); return; }
    if ((el = t.closest('[data-da-use-digit]'))) { state.settings.digit = Number(el.getAttribute('data-da-use-digit')); saveSettings(); scheduleQuoteRefresh(); flushRender(); return; }
    if ((el = t.closest('[data-da-run]'))) {
      try { runBacktestUI(el.getAttribute('data-da-run')); } catch (err) { state.sim_result = { html: '<p class="da-note da-bad">No se pudo ejecutar: ' + esc(err && err.message) + '</p>' }; }
      flushRender(); return;
    }
    if ((el = t.closest('[data-da-use-quote]'))) { state.settings.sim.payout_ratio = el.getAttribute('data-da-use-quote'); saveSettings(); flushRender(); return; }
    if (t.closest('[data-da-paper-toggle]')) { state.settings.paper.active = !state.settings.paper.active; saveSettings(); if (state.settings.paper.active) maybeOpenPaperTrade(); flushRender(); return; }
    if (t.closest('[data-da-paper-clear]')) { state.paper_trades = []; savePaper(); flushRender(); return; }
    if (t.closest('[data-da-log-clear]')) { state.log = []; saveLog(); flushRender(); return; }
  });

  document.addEventListener('change', function (e) {
    var el = e.target;
    if (!el || !el.matches) return;
    if (el.matches('[data-da-toggle]')) { setEnabled(el.checked); return; }
    if (!overlay || !overlay.contains(el)) return;
    var s = state.settings, key;
    if (el.matches('[data-da-calc-ratio]')) { renderCalc(overlay); return; }
    if ((key = el.getAttribute('data-da-set'))) {
      var v = parseControl(el);
      if (key === 'symbol') {
        if (!/^[A-Za-z0-9_]{2,30}$/.test(v) || v === s.symbol) return;
        s.symbol = v; state.ticks = []; state.pip = null; state.session_ticks = 0; state.last_tick_at = null; state.quotes = {}; state.quote_errors = {}; cache.key = null;
        setPip(activeSymbolPip(v));
        if (s.enabled) startSymbol();
      } else if (key === 'analysis') { if (ANALYSIS_LABELS[v]) s.analysis = v; }
      else if (key === 'window') { if (WINDOWS.indexOf(v) !== -1) s.window = v; }
      else if (key === 'digit') { s.digit = clampInt(v, 0, 9, s.digit); scheduleQuoteRefresh(); }
      else if (key === 'stake') { if (isNum(v) && v > 0) { s.stake = v; scheduleQuoteRefresh(); } }
      else if (key === 'duration') { s.duration = clampInt(v, 1, 10, s.duration); scheduleQuoteRefresh(); }
      else if (key === 'suggestions') { s.suggestions = !!v; }
      saveSettings(); cache.key = null; flushRender(); return;
    }
    var group = el.getAttribute('data-da-sim') ? 'sim' : el.getAttribute('data-da-paper') ? 'paper' : null;
    if (group) {
      var field = el.getAttribute('data-da-' + group), val = parseControl(el);
      var tgt = s[group];
      if (field === 'payout_ratio') tgt[field] = el.value;
      else if (typeof tgt[field] === 'number') { if (isNum(val)) tgt[field] = val; }
      else tgt[field] = val;
      // Al cambiar de contrato la estrategia puede dejar de ser válida.
      if (field === 'contract_type' && (STRATS_FOR[tgt.contract_type] || []).indexOf(tgt.strategy) === -1) tgt.strategy = 'fixed';
      saveSettings(); flushRender();
    }
  });

  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'visible' && state.settings.enabled && (!feed.ws || feed.ws.readyState > 1)) { feed.attempts = 0; connect(); }
  });
  if (global.addEventListener) {
    global.addEventListener('online', function () { if (state.settings.enabled && (!feed.ws || feed.ws.readyState > 1)) { feed.attempts = 0; connect(); } });
    global.addEventListener('keydown', function (e) { if (e.key === 'Escape' && state.panel_open) closePanel(); });
  }

  /* ---------------------------------------------------------------- arranque */
  function init() {
    syncCards();
    if (state.settings.enabled) { state.status = 'connecting'; connect(); }
    if (global.location && global.location.hash === '#digit-analyzer') {
      openPanel();
      try { history.replaceState(null, '', global.location.pathname + global.location.search); } catch (_) {}
    }
  }

  var api = {
    open: openPanel, close: closePanel, setEnabled: setEnabled, getState: function () { return state; },
    _internals: { feed: feed, onMessage: onMessage, connect: connect, disconnect: disconnect, sanitizeSettings: sanitizeSettings, render: flushRender, runBacktestUI: runBacktestUI, state: state, DEFAULT_SETTINGS: DEFAULT_SETTINGS, keys: { SETTINGS_KEY: SETTINGS_KEY, LOG_KEY: LOG_KEY, PAPER_KEY: PAPER_KEY } }
  };
  global.DigitAnalyzerUI = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})(typeof window !== 'undefined' ? window : globalThis);
