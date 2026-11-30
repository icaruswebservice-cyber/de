/* ================================================================
 * recovery-settings.js — Opciones de Home para la estrategia de recuperación
 * (Even / Odd; Matches siempre usa su stake fijo): "Aumentar probabilidad de ganancia", "Porcentaje de
 * ganancia objetivo" y "Límites de recuperación".
 *
 * Escribe en localStorage ('tradelab-recovery-settings') con la MISMA lógica que
 * lee el motor del bot (digit-core.js ← recovery-strategy.js). No cambia la
 * probabilidad de ningún mercado: solo la gestión del stake tras pérdidas.
 * Se monta en cualquier elemento [data-rc-mount].
 * ================================================================ */
(function (global) {
  'use strict';
  if (global.RecoveryUI) return;
  var DC = global.DigitCore || (typeof require !== 'undefined' ? require('./digit-core.js') : null);
  if (!DC) { if (global.console) console.error('[Recovery] digit-core.js no está cargado.'); return; }

  var WARN = {
    max_consecutive_below_target: 'El máximo de pérdidas consecutivas es menor o igual que el objetivo de pérdidas: el bot se detendría antes de recuperar.',
    zero_profit_target: 'El objetivo de ganancia es 0: la recuperación solo buscaría cubrir pérdidas.',
    no_limits: 'No hay ningún límite configurado. Solo se comprobará el saldo disponible de la cuenta conectada.'
  };

  function esc(s) { return String(s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function money(v) { return (Math.round(Number(v) * 100) / 100).toFixed(2); }

  function html() {
    var presets = DC.LOSS_TARGET_PRESETS.map(function (n) {
      return '<button type="button" class="rc-chip" data-rc-preset="' + n + '">' + n + '</button>';
    }).join('');
    return '' +
    '<div class="balance-manager-card da-vars rc-card" data-rc-card="boost">' +
      '<div class="balance-manager-header"><span class="balance-manager-name">Aumentar probabilidad de ganancia</span>' +
        '<label class="da-switch" title="Activar la recuperación"><input type="checkbox" data-rc-enabled aria-label="Activar recuperación"><span></span></label></div>' +
      '<p class="da-card-status" data-rc-status></p>' +
      '<p class="da-card-status">Tras N pérdidas consecutivas con el stake base, el bot calcula el siguiente stake con las pérdidas acumuladas, el pago real de la cotización de Deriv y tu objetivo de ganancia. Es gestión del stake: <strong>no cambia la probabilidad real</strong> de Even u Odd y puede acumular pérdidas. Aplica solo a Even y Odd; Matches siempre opera el stake elegido.</p>' +
      '<div class="rc-label">Pérdidas consecutivas antes de recuperar</div>' +
      '<div class="rc-chips">' + presets + '</div>' +
      '<label class="rc-field">Personalizado (1–' + DC.LOSS_TARGET_MAX + ')<input type="number" inputmode="numeric" min="1" max="' + DC.LOSS_TARGET_MAX + '" step="1" data-rc-loss-target></label>' +
    '</div>' +
    '<div class="balance-manager-card da-vars rc-card" data-rc-card="profit">' +
      '<div class="balance-manager-header"><span class="balance-manager-name">Porcentaje de ganancia objetivo</span></div>' +
      '<p class="da-card-status">Ganancia neta que debe quedar después de cubrir las pérdidas del ciclo. Se convierte a dinero y no es el porcentaje de pago del contrato.</p>' +
      '<label class="rc-radio"><input type="radio" name="rcProfitMode" value="percent" data-rc-mode><span>Porcentaje</span></label>' +
      '<label class="rc-radio"><input type="radio" name="rcProfitMode" value="amount" data-rc-mode><span>Importe fijo</span></label>' +
      '<div data-rc-percent-box>' +
        '<label class="rc-field">Porcentaje (%)<input type="number" inputmode="decimal" min="0" step="0.1" data-rc-percent></label>' +
        '<label class="rc-field">Se calcula sobre<select data-rc-basis><option value="base_stake">El stake base inicial</option><option value="cycle_loss">Las pérdidas acumuladas</option></select></label>' +
      '</div>' +
      '<div data-rc-amount-box><label class="rc-field">Ganancia neta objetivo<input type="number" inputmode="decimal" min="0" step="0.01" data-rc-amount></label></div>' +
      '<div class="rc-label">Calculadora (ejemplo con tus datos; el motor usa el pago real de cada cotización)</div>' +
      '<div class="rc-calc">' +
        '<label class="rc-field">Stake base<input type="number" min="0.01" step="0.01" value="1" data-rc-c-stake></label>' +
        '<label class="rc-field">Pérdidas<input type="number" min="1" step="1" value="7" data-rc-c-losses></label>' +
        '<label class="rc-field">Ratio de pago (payout/stake)<input type="number" min="1.01" step="0.01" value="" placeholder="ej. 9.5" data-rc-c-ratio></label>' +
      '</div>' +
      '<p class="rc-result" data-rc-calc-out></p>' +
    '</div>' +
    '<div class="balance-manager-card da-vars rc-card" data-rc-card="limits">' +
      '<div class="balance-manager-header"><span class="balance-manager-name">Límites de recuperación</span></div>' +
      '<p class="da-card-status">Si un límite se alcanza, el bot no opera y se detiene mostrando el motivo. 0 = sin límite. El saldo de la cuenta conectada siempre se comprueba.</p>' +
      '<div class="rc-grid">' +
        '<label class="rc-field">Stake máximo<input type="number" min="0" step="0.01" data-rc-limit="max_stake"></label>' +
        '<label class="rc-field">Pérdida acumulada máx.<input type="number" min="0" step="0.01" data-rc-limit="max_accumulated_loss"></label>' +
        '<label class="rc-field">Pérdidas consecutivas máx.<input type="number" min="0" step="1" data-rc-limit="max_consecutive_losses"></label>' +
        '<label class="rc-field">Inversión máx. del ciclo<input type="number" min="0" step="0.01" data-rc-limit="max_investment"></label>' +
        '<label class="rc-field">Ratio de pago mínimo<input type="number" min="0" step="0.01" data-rc-limit="min_payout_ratio"></label>' +
      '</div>' +
      '<div class="rc-warnings" data-rc-warnings></div>' +
      '<div class="rc-label">Ciclo actual por cuenta</div>' +
      '<div data-rc-state></div>' +
    '</div>';
  }

  function readStates() {
    try { return JSON.parse(localStorage.getItem(DC.RECOVERY_STATE_KEY) || '{}') || {}; } catch (e) { return {}; }
  }

  function mount(root) {
    if (!root || root.getAttribute('data-rc-ready')) return;
    root.setAttribute('data-rc-ready', '1');
    root.innerHTML = html();
    var q = function (s) { return root.querySelector(s); };
    var qa = function (s) { return Array.prototype.slice.call(root.querySelectorAll(s)); };
    var settings = DC.loadRecoverySettings();

    function persist(patch) {
      settings = DC.saveRecoverySettings(Object.assign({}, settings, patch)) || DC.normalizeRecoverySettings(Object.assign({}, settings, patch));
      renderAll();
    }

    function renderCalc() {
      var out = q('[data-rc-calc-out]');
      var base = Number(q('[data-rc-c-stake]').value);
      var losses = Math.round(Number(q('[data-rc-c-losses]').value));
      var ratio = Number(q('[data-rc-c-ratio]').value);
      if (!(base > 0) || !(losses >= 1)) { out.textContent = 'Indica un stake base y un número de pérdidas válidos.'; return; }
      var acc = DC.roundCurrency(base * losses);
      var target = DC.computeTargetProfit(settings, { base_stake: base, accumulated_loss: acc });
      if (!(ratio > 1)) {
        out.textContent = 'Pérdidas acumuladas: ' + money(acc) + ' · Ganancia objetivo: ' + money(target) + '. Indica un ratio de pago para ver el stake.';
        return;
      }
      var r = DC.computeRecoveryStake({ cycle_pnl: -acc, target_profit: target, payout_ratio: ratio });
      out.textContent = r.ok
        ? 'Pérdidas acumuladas: ' + money(acc) + ' · Objetivo: ' + money(target) + ' · Stake necesario: ' + money(r.stake) +
          ' · Ganancia neta si acierta: ' + money(r.net_if_win) + ' · Resultado final del ciclo: ' + money(r.expected_final_pnl) +
          '. Si falla, las pérdidas crecen.'
        : 'Con ese ratio no se puede alcanzar el objetivo.';
    }

    function renderState() {
      var box = q('[data-rc-state]');
      var map = readStates();
      var ids = Object.keys(map);
      if (!ids.length) { box.innerHTML = '<p class="da-card-status">Sin ciclo registrado.</p>'; return; }
      box.innerHTML = ids.map(function (id) {
        var s = DC.normalizeRecoveryState(map[id]);
        return '<div class="rc-state"><div><strong>' + esc(id) + '</strong> · ' + (s.mode === 'recovering' ? 'recuperando' : 'stake base') +
          '<br><small>Pérdidas consecutivas: ' + s.consecutive_losses + ' · Acumulado: ' + money(s.accumulated_loss) + ' · Ciclos completados: ' + s.cycles_completed + '</small></div>' +
          '<button type="button" class="da-open" data-rc-reset="' + esc(id) + '">Reiniciar</button></div>';
      }).join('');
    }

    function renderAll() {
      q('[data-rc-enabled]').checked = settings.enabled;
      q('[data-rc-status]').textContent = settings.enabled
        ? 'Activo: tras ' + settings.loss_target + ' pérdidas consecutivas se calcula el stake de recuperación.'
        : 'Desactivado: el bot usa el stake que defines en Bot Builder.';
      qa('[data-rc-preset]').forEach(function (b) { b.classList.toggle('on', Number(b.getAttribute('data-rc-preset')) === settings.loss_target); });
      var lt = q('[data-rc-loss-target]'); if (document.activeElement !== lt) lt.value = settings.loss_target;
      qa('[data-rc-mode]').forEach(function (r) { r.checked = r.value === settings.profit_mode; });
      q('[data-rc-percent-box]').style.display = settings.profit_mode === 'percent' ? '' : 'none';
      q('[data-rc-amount-box]').style.display = settings.profit_mode === 'amount' ? '' : 'none';
      var p = q('[data-rc-percent]'); if (document.activeElement !== p) p.value = settings.profit_percent;
      q('[data-rc-basis]').value = settings.profit_basis;
      var a = q('[data-rc-amount]'); if (document.activeElement !== a) a.value = settings.profit_amount;
      qa('[data-rc-limit]').forEach(function (i) { if (document.activeElement !== i) i.value = settings[i.getAttribute('data-rc-limit')]; });
      q('[data-rc-warnings]').innerHTML = DC.getRecoverySettingsWarnings(settings).map(function (w) { return '<p class="rc-warn">' + esc(WARN[w] || w) + '</p>'; }).join('');
      renderCalc();
      renderState();
    }

    root.addEventListener('change', function (e) {
      var t = e.target;
      if (t.matches('[data-rc-enabled]')) persist({ enabled: t.checked });
      else if (t.matches('[data-rc-mode]')) persist({ profit_mode: t.value });
      else if (t.matches('[data-rc-basis]')) persist({ profit_basis: t.value });
      else if (t.matches('[data-rc-loss-target]')) persist({ loss_target: t.value });
      else if (t.matches('[data-rc-percent]')) persist({ profit_percent: t.value });
      else if (t.matches('[data-rc-amount]')) persist({ profit_amount: t.value });
      else if (t.matches('[data-rc-limit]')) { var p = {}; p[t.getAttribute('data-rc-limit')] = t.value; persist(p); }
    });
    root.addEventListener('input', function (e) { if (e.target.matches('[data-rc-c-stake],[data-rc-c-losses],[data-rc-c-ratio]')) renderCalc(); });
    root.addEventListener('click', function (e) {
      var b = e.target.closest('[data-rc-preset],[data-rc-reset]');
      if (!b || !root.contains(b)) return;
      if (b.hasAttribute('data-rc-preset')) persist({ loss_target: Number(b.getAttribute('data-rc-preset')) });
      else { DC.resetRecoveryState(b.getAttribute('data-rc-reset')); renderState(); }
    });
    global.addEventListener('storage', function (e) {
      if (e.key === DC.RECOVERY_SETTINGS_KEY) { settings = DC.loadRecoverySettings(); renderAll(); }
      if (e.key === DC.RECOVERY_STATE_KEY) renderState();
    });
    renderAll();
  }

  function mountAll() { Array.prototype.forEach.call(document.querySelectorAll('[data-rc-mount]'), mount); }
  global.RecoveryUI = { mount: mount, mountAll: mountAll };
  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mountAll); else mountAll();
    if (global.MutationObserver) new MutationObserver(function () { if (typeof document !== 'undefined' && document && document.querySelector('[data-rc-mount]:not([data-rc-ready])')) mountAll(); }).observe(document.documentElement, { childList: true, subtree: true });
  }
})(typeof window !== 'undefined' ? window : this);
