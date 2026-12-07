/* ================================================================
 * tl-window-core.js — Sistema de ventanas de edición de TradeLab Bot.
 *
 * Única fuente de verdad para:
 *   - Los valores predeterminados y la persistencia (localStorage) de la
 *     "Personalización de ventanas" que se edita desde la campanita.
 *   - El diálogo personalizado para móviles (estilo diálogo de Android).
 *   - La barra de edición integrada (inline) para escritorio, sin ventanas
 *     emergentes ni overlays.
 *   - La vista previa que se muestra en los ajustes.
 *
 * Lo usan las páginas estáticas (window.TLWindow) y el Bot Builder
 * (import desde src/utils/tl-window.ts). Nunca llama a window.prompt(),
 * window.alert() ni window.confirm().
 * ================================================================ */
(function (root, factory) {
  'use strict';
  var api = factory(root);
  if (typeof module === 'object' && module && module.exports) module.exports = api;
  if (root) root.TLWindow = api;
})(typeof window !== 'undefined' ? window : this, function (global) {
  'use strict';

  var STORAGE_KEY = 'tradelab-window-settings';
  var UPDATE_EVENT = 'tlw:settings-updated';
  var VERSION = 1;

  var FONTS = {
    system: 'system-ui, -apple-system, "Segoe UI", Roboto, Arial, sans-serif',
    roboto: 'Roboto, "Segoe UI", Arial, sans-serif',
    inter: 'Inter, system-ui, -apple-system, "Segoe UI", sans-serif',
    ibm: '"IBM Plex Sans", "Segoe UI", Arial, sans-serif',
    serif: 'Georgia, "Times New Roman", serif',
    mono: '"SFMono-Regular", Menlo, Consolas, "Liberation Mono", monospace'
  };

  var DEFAULTS = {
    version: VERSION,
    // Identidad visual
    appName: 'TradeLab Bot',
    title: 'Cambiar valor',
    subtitle: 'Editor de bloques',
    iconType: 'logo', // logo | text | image | none
    iconText: 'TL',
    iconImage: '', // URL o data: URL
    primaryColor: '#ff444f',
    secondaryColor: '#6e7377',
    backgroundColor: '#ffffff',
    textColor: '#1d1d1f',
    buttonColor: '#ff444f',
    buttonTextColor: '#ffffff',
    fontFamily: 'roboto',
    borderRadius: 20,
    borderColor: '#e6e6e8',
    borderWidth: 0,
    // Contenido
    label: 'Nuevo valor',
    helpText: 'Escribe el valor y pulsa Aceptar para guardarlo.',
    placeholder: 'Escribe aquí…',
    okText: 'Aceptar',
    cancelText: 'Cancelar',
    validationMessage: 'Introduce un valor válido.',
    successMessage: 'Valor guardado correctamente',
    showSuccess: true,
    // Comportamiento
    mobileEnabled: true,
    animations: true,
    style: 'android', // android | card | sheet
    position: 'center', // center | top | bottom
    size: 'medium', // small | medium | large
    inputMode: 'auto', // auto | text | number | decimal
    cancelBehavior: 'keep', // keep | ask
    closeOnBackdrop: true,
    // Dispositivos
    deviceMode: 'auto' // auto | mobile | desktop
  };

  var ENUMS = {
    iconType: ['logo', 'text', 'image', 'none'],
    fontFamily: Object.keys(FONTS),
    style: ['android', 'card', 'sheet'],
    position: ['center', 'top', 'bottom'],
    size: ['small', 'medium', 'large'],
    inputMode: ['auto', 'text', 'number', 'decimal'],
    cancelBehavior: ['keep', 'ask'],
    deviceMode: ['auto', 'mobile', 'desktop']
  };

  var COLOR_KEYS = ['primaryColor', 'secondaryColor', 'backgroundColor', 'textColor', 'buttonColor', 'buttonTextColor', 'borderColor'];
  var MAX_TEXT = 160;
  var MAX_IMAGE = 200000; // ~200 KB para no llenar localStorage

  function clone(o) { var r = {}; for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) r[k] = o[k]; return r; }
  function isColor(v) { return typeof v === 'string' && /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(v.trim()); }
  function clampNum(v, min, max, def) { var n = Number(v); if (!isFinite(n)) return def; return Math.min(max, Math.max(min, Math.round(n))); }

  /** Devuelve una configuración completa y válida a partir de cualquier objeto. */
  function normalize(input) {
    var src = input && typeof input === 'object' ? input : {};
    var out = clone(DEFAULTS);
    Object.keys(DEFAULTS).forEach(function (k) {
      if (!(k in src)) return;
      var v = src[k], d = DEFAULTS[k];
      if (k === 'version') return;
      if (ENUMS[k]) { if (ENUMS[k].indexOf(v) !== -1) out[k] = v; return; }
      if (COLOR_KEYS.indexOf(k) !== -1) { if (isColor(v)) out[k] = v.trim(); return; }
      if (k === 'borderRadius') { out[k] = clampNum(v, 0, 32, d); return; }
      if (k === 'borderWidth') { out[k] = clampNum(v, 0, 4, d); return; }
      if (k === 'iconImage') {
        if (typeof v === 'string' && v.length <= MAX_IMAGE && (/^data:image\//i.test(v) || /^https?:\/\//i.test(v) || /^\/?[\w\-./]+$/.test(v) || v === '')) out[k] = v;
        return;
      }
      if (typeof d === 'boolean') { out[k] = !!v; return; }
      if (typeof d === 'string') { out[k] = String(v == null ? '' : v).slice(0, k === 'iconText' ? 3 : MAX_TEXT); }
    });
    return out;
  }

  function storage() { try { return global && global.localStorage ? global.localStorage : null; } catch (e) { return null; } }

  function load() {
    var s = storage(); if (!s) return clone(DEFAULTS);
    try { var raw = s.getItem(STORAGE_KEY); return raw ? normalize(JSON.parse(raw)) : clone(DEFAULTS); } catch (e) { return clone(DEFAULTS); }
  }

  function emit(cfg) {
    try { if (global && global.dispatchEvent && typeof CustomEvent === 'function') global.dispatchEvent(new CustomEvent(UPDATE_EVENT, { detail: cfg })); } catch (e) { /* noop */ }
  }

  /** Guarda la configuración. Devuelve { ok, config, error }. */
  function save(cfg) {
    var n = normalize(cfg), s = storage();
    if (!s) return { ok: false, config: n, error: 'storage' };
    try { s.setItem(STORAGE_KEY, JSON.stringify(n)); } catch (e) { return { ok: false, config: n, error: 'quota' }; }
    emit(n);
    return { ok: true, config: n };
  }

  function reset() { var s = storage(); try { if (s) s.removeItem(STORAGE_KEY); } catch (e) { /* noop */ } var d = clone(DEFAULTS); emit(d); return d; }

  // ------------------------------------------------------------------
  // Detección de dispositivo
  // ------------------------------------------------------------------
  function mq(q) { try { return !!(global.matchMedia && global.matchMedia(q).matches); } catch (e) { return false; } }
  function isMobileDevice() {
    var nav = global.navigator || {};
    var ua = nav.userAgent || '';
    if (/Android|iPhone|iPad|iPod|Mobile|Silk|Kindle|Opera Mini|IEMobile|webOS|BlackBerry/i.test(ua)) return true;
    if (nav.platform === 'MacIntel' && nav.maxTouchPoints > 1) return true; // iPadOS
    var coarseOnly = mq('(pointer: coarse)') && !mq('(any-pointer: fine)');
    return coarseOnly && (global.innerWidth || 0) < 1024;
  }
  /** 'mobile' | 'desktop' según la configuración y el dispositivo. */
  function resolveDevice(cfg) {
    var c = cfg || load();
    if (c.deviceMode === 'mobile') return 'mobile';
    if (c.deviceMode === 'desktop') return 'desktop';
    return isMobileDevice() ? 'mobile' : 'desktop';
  }
  /** true si se debe usar la ventana personalizada (móvil con la opción activada). */
  function useMobileDialog(cfg) { var c = cfg || load(); return resolveDevice(c) === 'mobile' && !!c.mobileEnabled; }

  // ------------------------------------------------------------------
  // Estilos (se inyectan una sola vez)
  // ------------------------------------------------------------------
  var CSS = [
    '.tlw-root{--tlw-primary:#ff444f;--tlw-secondary:#6e7377;--tlw-bg:#fff;--tlw-text:#1d1d1f;--tlw-btn:#ff444f;--tlw-btn-text:#fff;--tlw-radius:20px;--tlw-border:#e6e6e8;--tlw-bw:0px;--tlw-font:Roboto,Arial,sans-serif}',
    '.tlw-overlay{position:fixed;left:0;top:0;width:100%;height:100%;z-index:2147483000;display:flex;justify-content:center;align-items:center;padding:16px;box-sizing:border-box;background:rgba(0,0,0,.42);-webkit-tap-highlight-color:transparent}',
    '.tlw-overlay.tlw-pos-top{align-items:flex-start;padding-top:max(16px,env(safe-area-inset-top))}',
    '.tlw-overlay.tlw-pos-bottom,.tlw-overlay.tlw-style-sheet{align-items:flex-end;padding-bottom:max(16px,env(safe-area-inset-bottom))}',
    '.tlw-overlay.tlw-style-sheet{padding-left:0;padding-right:0;padding-bottom:0}',
    '.tlw-dialog{position:relative;width:100%;box-sizing:border-box;background:var(--tlw-bg);color:var(--tlw-text);font-family:var(--tlw-font);border-radius:var(--tlw-radius);border:var(--tlw-bw) solid var(--tlw-border);box-shadow:0 12px 40px rgba(0,0,0,.28);padding:22px 22px 10px;max-height:calc(100% - 8px);overflow:auto;text-align:left;-webkit-font-smoothing:antialiased}',
    '.tlw-size-small .tlw-dialog{max-width:300px}.tlw-size-medium .tlw-dialog{max-width:360px}.tlw-size-large .tlw-dialog{max-width:460px}',
    '.tlw-style-sheet .tlw-dialog{max-width:none;border-radius:var(--tlw-radius) var(--tlw-radius) 0 0;padding-bottom:max(12px,env(safe-area-inset-bottom))}',
    '.tlw-style-sheet .tlw-dialog:before{content:"";display:block;width:40px;height:4px;border-radius:2px;background:var(--tlw-border);margin:-10px auto 14px}',
    '.tlw-brand{display:flex;align-items:center;gap:10px;margin-bottom:14px}',
    '.tlw-icon{flex:0 0 auto;width:36px;height:36px;border-radius:10px;display:flex;align-items:center;justify-content:center;background:var(--tlw-primary);color:#fff;font-weight:800;font-size:14px;letter-spacing:.02em;overflow:hidden}',
    '.tlw-icon img{width:100%;height:100%;object-fit:cover;display:block}',
    '.tlw-icon svg{width:22px;height:22px}',
    '.tlw-app{font-size:12px;font-weight:700;letter-spacing:.04em;text-transform:uppercase;color:var(--tlw-primary);line-height:1.2}',
    '.tlw-sub{font-size:12px;color:var(--tlw-secondary);line-height:1.3;margin-top:2px}',
    '.tlw-title{font-size:20px;font-weight:600;line-height:1.3;margin:0 0 6px;color:var(--tlw-text);overflow-wrap:anywhere}',
    '.tlw-msg{font-size:14px;line-height:1.45;color:var(--tlw-secondary);margin:0 0 12px;white-space:pre-wrap;overflow-wrap:anywhere}',
    '.tlw-label{display:block;font-size:12px;font-weight:600;color:var(--tlw-secondary);margin:4px 0 6px}',
    '.tlw-field{display:flex;align-items:stretch;gap:8px}',
    '.tlw-input{flex:1;min-width:0;box-sizing:border-box;height:48px;font:inherit;font-size:16px;color:var(--tlw-text);background:transparent;border:0;border-bottom:2px solid var(--tlw-primary);border-radius:0;padding:8px 2px;outline:none;-webkit-appearance:none;appearance:none}',
    '.tlw-input::placeholder{color:var(--tlw-secondary);opacity:.7}',
    '.tlw-style-card .tlw-input,.tlw-style-sheet .tlw-input{border:1.5px solid var(--tlw-border);border-radius:calc(var(--tlw-radius) * .5);padding:8px 12px;background:rgba(127,127,127,.06)}',
    '.tlw-style-card .tlw-input:focus,.tlw-style-sheet .tlw-input:focus{border-color:var(--tlw-primary)}',
    '.tlw-sign{flex:0 0 auto;min-width:48px;display:flex;align-items:center;justify-content:center;padding:0;border:1.5px solid var(--tlw-border);background:transparent;color:var(--tlw-text);border-radius:calc(var(--tlw-radius) * .5);font:inherit;font-size:18px;font-weight:700;cursor:pointer}',
    '.tlw-help{font-size:12px;line-height:1.4;color:var(--tlw-secondary);margin:8px 0 0}',
    '.tlw-err{font-size:12.5px;line-height:1.4;color:#d32f2f;margin:8px 0 0;min-height:0;display:none}',
    '.tlw-err.tlw-show{display:block}',
    '.tlw-input.tlw-invalid{border-color:#d32f2f}',
    '.tlw-actions{display:flex;justify-content:flex-end;gap:8px;margin-top:16px;padding-bottom:6px;flex-wrap:wrap}',
    '.tlw-btn{min-height:40px;min-width:64px;padding:0 14px;border:0;border-radius:calc(var(--tlw-radius) * .5);font:inherit;font-size:14px;font-weight:700;letter-spacing:.03em;cursor:pointer;background:transparent;color:var(--tlw-btn);text-transform:uppercase;-webkit-tap-highlight-color:transparent}',
    '.tlw-btn:active{background:rgba(127,127,127,.14)}',
    '.tlw-style-card .tlw-btn,.tlw-style-sheet .tlw-btn{text-transform:none;letter-spacing:0;flex:1}',
    '.tlw-style-card .tlw-btn-ok,.tlw-style-sheet .tlw-btn-ok{background:var(--tlw-btn);color:var(--tlw-btn-text)}',
    '.tlw-style-card .tlw-btn-cancel,.tlw-style-sheet .tlw-btn-cancel{background:transparent;color:var(--tlw-text);border:1.5px solid var(--tlw-border)}',
    '.tlw-style-card .tlw-dialog{padding-top:0}',
    '.tlw-style-card .tlw-brand{margin:0 -22px 16px;padding:14px 22px;background:var(--tlw-primary);border-radius:calc(var(--tlw-radius) - var(--tlw-bw)) calc(var(--tlw-radius) - var(--tlw-bw)) 0 0}',
    '.tlw-style-card .tlw-brand .tlw-app,.tlw-style-card .tlw-brand .tlw-sub{color:#fff}',
    '.tlw-style-card .tlw-icon{background:rgba(255,255,255,.22)}',
    '.tlw-discard{display:none;margin-top:12px;padding:10px 12px;border-radius:calc(var(--tlw-radius) * .5);background:rgba(127,127,127,.1);font-size:13px}',
    '.tlw-discard.tlw-show{display:block}',
    '.tlw-discard .tlw-actions{margin-top:8px}',
    /* Animaciones */
    '.tlw-anim.tlw-overlay{transition:background-color .2s ease}',
    '.tlw-anim .tlw-dialog{transition:transform .22s cubic-bezier(.2,.8,.2,1),opacity .2s ease}',
    '.tlw-anim.tlw-enter{background:rgba(0,0,0,0)}',
    '.tlw-anim.tlw-enter .tlw-dialog{opacity:0;transform:scale(.92)}',
    '.tlw-anim.tlw-enter.tlw-pos-bottom .tlw-dialog,.tlw-anim.tlw-enter.tlw-style-sheet .tlw-dialog{transform:translateY(40px)}',
    '.tlw-anim.tlw-enter.tlw-pos-top .tlw-dialog{transform:translateY(-30px)}',
    '@media (prefers-reduced-motion: reduce){.tlw-anim .tlw-dialog,.tlw-anim.tlw-overlay,.tlw-inline{transition:none!important}}',
    /* Toast de confirmación */
    '.tlw-toast{position:fixed;left:50%;bottom:max(24px,env(safe-area-inset-bottom));transform:translate(-50%,0);z-index:2147483001;background:var(--tlw-text);color:var(--tlw-bg);font-family:var(--tlw-font);font-size:14px;padding:10px 16px;border-radius:999px;box-shadow:0 6px 20px rgba(0,0,0,.25);max-width:calc(100% - 32px);transition:opacity .2s ease,transform .2s ease;pointer-events:none}',
    '.tlw-toast.tlw-enter{opacity:0;transform:translate(-50%,12px)}',
    /* Edición integrada (escritorio): barra acoplada, sin overlay ni bloqueo */
    '.tlw-inline{position:fixed;left:50%;bottom:24px;transform:translateX(-50%);z-index:2147482000;width:min(640px,calc(100% - 32px));box-sizing:border-box;background:var(--tlw-bg);color:var(--tlw-text);font-family:var(--tlw-font);border:1px solid var(--tlw-border);border-left:4px solid var(--tlw-primary);border-radius:calc(var(--tlw-radius) * .6);box-shadow:0 6px 24px rgba(0,0,0,.16);padding:12px 14px;display:flex;flex-direction:column;gap:6px;transition:opacity .18s ease,transform .18s ease}',
    '.tlw-inline.tlw-in-host{position:absolute}',
    '.tlw-inline.tlw-enter{opacity:0;transform:translate(-50%,10px)}',
    '.tlw-inline .tlw-row{display:flex;align-items:center;gap:8px;flex-wrap:wrap}',
    '.tlw-inline .tlw-app{font-size:11px}',
    '.tlw-inline .tlw-msg{margin:0;font-size:13px;color:var(--tlw-text)}',
    '.tlw-inline .tlw-input{height:36px;font-size:14px;border:1.5px solid var(--tlw-border);border-radius:8px;padding:4px 10px;background:rgba(127,127,127,.06)}',
    '.tlw-inline .tlw-input:focus{border-color:var(--tlw-primary)}',
    '.tlw-inline .tlw-btn{min-height:36px;text-transform:none;letter-spacing:0}',
    '.tlw-inline .tlw-btn-ok{background:var(--tlw-btn);color:var(--tlw-btn-text)}',
    '.tlw-inline .tlw-btn-cancel{color:var(--tlw-text);border:1.5px solid var(--tlw-border)}',
    '.tlw-inline .tlw-err,.tlw-inline .tlw-help{margin:0}',
    /* Vista previa */
    '.tlw-preview-stage{position:relative;border-radius:16px;padding:18px 12px;background:linear-gradient(160deg,#3a3f47,#1f2329);display:flex;justify-content:center;overflow:hidden}',
    '.tlw-preview-stage.tlw-pos-top{align-items:flex-start}.tlw-preview-stage.tlw-pos-center{align-items:center}.tlw-preview-stage.tlw-pos-bottom,.tlw-preview-stage.tlw-style-sheet{align-items:flex-end}',
    '.tlw-preview-stage.tlw-style-sheet{padding-bottom:0;padding-left:0;padding-right:0}',
    '.tlw-preview-phone{width:100%;max-width:300px;min-height:300px;display:flex;flex-direction:column;justify-content:inherit}',
    '.tlw-preview-stage .tlw-dialog{box-shadow:0 8px 26px rgba(0,0,0,.35);max-height:none;pointer-events:auto}',
    '.tlw-preview-stage.tlw-size-small .tlw-dialog{max-width:240px}.tlw-preview-stage.tlw-size-medium .tlw-dialog{max-width:280px}.tlw-preview-stage.tlw-size-large .tlw-dialog{max-width:300px}',
    '.tlw-preview-stage.tlw-style-sheet .tlw-dialog{max-width:none}',
    '.tlw-preview-stage .tlw-inline{position:relative;left:auto;bottom:auto;transform:none;width:100%}'
  ].join('\n');

  function ensureStyles(doc) {
    var d = doc || global.document; if (!d || d.getElementById('tlw-styles')) return;
    var st = d.createElement('style'); st.id = 'tlw-styles'; st.textContent = CSS;
    (d.head || d.documentElement).appendChild(st);
  }

  function applyVars(el, cfg) {
    var s = el.style;
    s.setProperty('--tlw-primary', cfg.primaryColor);
    s.setProperty('--tlw-secondary', cfg.secondaryColor);
    s.setProperty('--tlw-bg', cfg.backgroundColor);
    s.setProperty('--tlw-text', cfg.textColor);
    s.setProperty('--tlw-btn', cfg.buttonColor);
    s.setProperty('--tlw-btn-text', cfg.buttonTextColor);
    s.setProperty('--tlw-radius', cfg.borderRadius + 'px');
    s.setProperty('--tlw-border', cfg.borderColor);
    s.setProperty('--tlw-bw', cfg.borderWidth + 'px');
    s.setProperty('--tlw-font', FONTS[cfg.fontFamily] || FONTS.system);
  }

  function el(doc, tag, cls, text) {
    var e = doc.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }

  var LOGO_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 17l5-6 4 4 7-9"/><path d="M15 6h5v5"/></svg>';

  function buildIcon(doc, cfg) {
    if (cfg.iconType === 'none') return null;
    var box = el(doc, 'div', 'tlw-icon');
    box.setAttribute('aria-hidden', 'true');
    if (cfg.iconType === 'image' && cfg.iconImage) {
      var img = doc.createElement('img'); img.alt = ''; img.src = cfg.iconImage; box.appendChild(img);
    } else if (cfg.iconType === 'text') {
      box.textContent = cfg.iconText || '';
    } else {
      box.innerHTML = LOGO_SVG; // SVG fijo, sin datos del usuario
    }
    return box;
  }

  // ------------------------------------------------------------------
  // Tipos de dato y validación
  // ------------------------------------------------------------------
  /** Tipo efectivo del campo: el del contexto salvo que la configuración lo fuerce. */
  function effectiveType(cfg, ctxType, kind) {
    if (kind === 'name') return 'text'; // nombres de variables / parámetros siempre son texto
    if (cfg.inputMode && cfg.inputMode !== 'auto') return cfg.inputMode;
    return ctxType === 'number' || ctxType === 'decimal' ? ctxType : 'text';
  }

  /** Normaliza y valida un valor según el tipo. Devuelve { ok, value }. */
  function checkValue(type, raw) {
    var v = String(raw == null ? '' : raw).trim();
    if (type === 'text') return { ok: true, value: String(raw == null ? '' : raw) };
    v = v.replace(/\s+/g, '').replace(',', '.');
    if (type === 'number') return /^[-+]?\d+$/.test(v) ? { ok: true, value: String(parseInt(v, 10)) } : { ok: false, value: v };
    // decimal
    if (/^[-+]?(\d+\.?\d*|\.\d+)(e[-+]?\d+)?$/i.test(v) && isFinite(Number(v))) return { ok: true, value: v.replace(/^\+/, '').replace(/\.$/, '') };
    return { ok: false, value: v };
  }

  function applyInputType(input, type) {
    input.type = 'text';
    input.setAttribute('autocomplete', 'off');
    input.setAttribute('autocorrect', 'off');
    input.setAttribute('autocapitalize', type === 'text' ? 'sentences' : 'off');
    input.setAttribute('spellcheck', 'false');
    input.setAttribute('enterkeyhint', 'done');
    if (type === 'number') { input.setAttribute('inputmode', 'numeric'); input.setAttribute('pattern', '[0-9]*'); }
    else if (type === 'decimal') { input.setAttribute('inputmode', 'decimal'); input.removeAttribute('pattern'); }
    else { input.setAttribute('inputmode', 'text'); input.removeAttribute('pattern'); }
  }

  // ------------------------------------------------------------------
  // Construcción del diálogo (lo comparten el diálogo real y la vista previa)
  // ------------------------------------------------------------------
  function buildDialog(doc, cfg, o) {
    var kind = o.kind || 'prompt';
    var dialog = el(doc, 'div', 'tlw-dialog');
    dialog.setAttribute('role', kind === 'prompt' ? 'dialog' : 'alertdialog');
    dialog.setAttribute('aria-modal', 'true');

    var icon = buildIcon(doc, cfg);
    if (icon || cfg.appName || cfg.subtitle) {
      var brand = el(doc, 'div', 'tlw-brand');
      if (icon) brand.appendChild(icon);
      var bt = el(doc, 'div', 'tlw-brand-txt');
      if (cfg.appName) bt.appendChild(el(doc, 'div', 'tlw-app', cfg.appName));
      if (cfg.subtitle) bt.appendChild(el(doc, 'div', 'tlw-sub', cfg.subtitle));
      brand.appendChild(bt);
      dialog.appendChild(brand);
    }
    var titleText = o.title != null ? o.title : cfg.title;
    var title = el(doc, 'h2', 'tlw-title', titleText);
    title.id = 'tlw-title-' + Math.random().toString(36).slice(2, 8);
    dialog.setAttribute('aria-labelledby', title.id);
    if (titleText) dialog.appendChild(title);
    if (o.message) dialog.appendChild(el(doc, 'p', 'tlw-msg', o.message));

    var parts = { dialog: dialog, input: null, sign: null, err: null, ok: null, cancel: null, discard: null };

    if (kind === 'prompt') {
      var inputId = 'tlw-in-' + Math.random().toString(36).slice(2, 8);
      if (cfg.label) { var lab = el(doc, 'label', 'tlw-label', cfg.label); lab.setAttribute('for', inputId); dialog.appendChild(lab); }
      var field = el(doc, 'div', 'tlw-field');
      var input = el(doc, 'input', 'tlw-input');
      input.id = inputId;
      input.placeholder = cfg.placeholder || '';
      input.value = o.defaultValue == null ? '' : String(o.defaultValue);
      applyInputType(input, o.type);
      field.appendChild(input);
      if ((o.type === 'number' || o.type === 'decimal') && o.allowNegative !== false) {
        // Muchos teclados numéricos de Android no tienen el signo menos.
        var sign = el(doc, 'button', 'tlw-sign', '±');
        sign.type = 'button'; sign.setAttribute('aria-label', 'Cambiar signo');
        field.appendChild(sign); parts.sign = sign;
      }
      dialog.appendChild(field);
      if (cfg.helpText) dialog.appendChild(el(doc, 'p', 'tlw-help', cfg.helpText));
      var err = el(doc, 'p', 'tlw-err'); err.setAttribute('role', 'alert'); err.setAttribute('aria-live', 'assertive');
      dialog.appendChild(err);
      parts.input = input; parts.err = err;
    }

    var actions = el(doc, 'div', 'tlw-actions');
    if (kind !== 'alert') {
      var cancel = el(doc, 'button', 'tlw-btn tlw-btn-cancel', o.cancelText || cfg.cancelText);
      cancel.type = 'button'; actions.appendChild(cancel); parts.cancel = cancel;
    }
    var ok = el(doc, 'button', 'tlw-btn tlw-btn-ok', o.okText || cfg.okText);
    ok.type = 'button'; actions.appendChild(ok); parts.ok = ok;
    dialog.appendChild(actions);

    if (kind === 'prompt' && cfg.cancelBehavior === 'ask') {
      var disc = el(doc, 'div', 'tlw-discard');
      disc.appendChild(el(doc, 'div', null, '¿Descartar los cambios? Se mantendrá el valor anterior.'));
      var da = el(doc, 'div', 'tlw-actions');
      var keep = el(doc, 'button', 'tlw-btn tlw-btn-cancel', 'Seguir editando'); keep.type = 'button';
      var drop = el(doc, 'button', 'tlw-btn tlw-btn-ok', 'Descartar'); drop.type = 'button';
      da.appendChild(keep); da.appendChild(drop); disc.appendChild(da);
      dialog.appendChild(disc);
      parts.discard = { box: disc, keep: keep, drop: drop };
    }
    return parts;
  }

  var active = []; // diálogos abiertos: { close(value) }

  function showToast(cfg, text) {
    var doc = global.document; if (!doc || !text) return;
    ensureStyles(doc);
    var t = el(doc, 'div', 'tlw-root tlw-toast', text);
    t.setAttribute('role', 'status');
    applyVars(t, cfg);
    if (cfg.animations) t.classList.add('tlw-enter');
    doc.body.appendChild(t);
    if (cfg.animations) requestAnimationFrame(function () { t.classList.remove('tlw-enter'); });
    setTimeout(function () {
      if (cfg.animations) { t.classList.add('tlw-enter'); setTimeout(function () { t.remove(); }, 220); } else t.remove();
    }, 1800);
  }

  /**
   * Abre la ventana personalizada (móvil).
   * opts: { kind: 'prompt'|'alert'|'confirm', title, message, defaultValue,
   *         inputType: 'text'|'number'|'decimal', inputKind: 'value'|'name',
   *         allowNegative, validate(value) -> true | string | false,
   *         config, successToast }
   * Devuelve una promesa: prompt → string | null; confirm → boolean; alert → undefined.
   */
  function open(opts) {
    var o = opts || {};
    var cfg = o.config ? normalize(o.config) : load();
    var doc = global.document;
    var kind = o.kind || 'prompt';
    return new Promise(function (resolve) {
      if (!doc || !doc.body) { resolve(kind === 'prompt' ? null : kind === 'confirm' ? false : undefined); return; }
      ensureStyles(doc);
      var type = effectiveType(cfg, o.inputType, o.inputKind);
      var overlay = el(doc, 'div', 'tlw-root tlw-overlay');
      overlay.classList.add('tlw-pos-' + (cfg.style === 'sheet' ? 'bottom' : cfg.position), 'tlw-style-' + cfg.style, 'tlw-size-' + cfg.size);
      overlay.setAttribute('data-testid', 'tlw-dialog');
      applyVars(overlay, cfg);
      var p = buildDialog(doc, cfg, {
        kind: kind, title: o.title, message: o.message, defaultValue: o.defaultValue,
        type: type, allowNegative: o.allowNegative, okText: o.okText, cancelText: o.cancelText
      });
      overlay.appendChild(p.dialog);

      var initial = p.input ? p.input.value : '';
      var done = false;
      var prevFocus = doc.activeElement;

      function fitViewport() {
        var vv = global.visualViewport; if (!vv) return;
        overlay.style.height = vv.height + 'px';
        overlay.style.top = vv.offsetTop + 'px';
      }
      function finish(value, success) {
        if (done) return; done = true;
        var i = active.indexOf(entry); if (i !== -1) active.splice(i, 1);
        doc.removeEventListener('keydown', onKey, true);
        if (global.visualViewport) { global.visualViewport.removeEventListener('resize', fitViewport); global.visualViewport.removeEventListener('scroll', fitViewport); }
        var remove = function () { if (overlay.parentNode) overlay.parentNode.removeChild(overlay); };
        if (cfg.animations) { overlay.classList.add('tlw-enter'); setTimeout(remove, 220); } else remove();
        try { if (prevFocus && prevFocus.focus && doc.contains(prevFocus)) prevFocus.focus({ preventScroll: true }); } catch (e) { /* noop */ }
        if (success && kind === 'prompt' && cfg.showSuccess && o.successToast !== false) showToast(cfg, cfg.successMessage);
        resolve(value);
      }
      function showError(msg) {
        if (!p.err) return;
        p.err.textContent = msg || cfg.validationMessage;
        p.err.classList.add('tlw-show');
        p.input.classList.add('tlw-invalid');
        p.input.setAttribute('aria-invalid', 'true');
        p.input.focus();
      }
      function clearError() {
        if (!p.err) return;
        p.err.classList.remove('tlw-show'); p.input.classList.remove('tlw-invalid'); p.input.removeAttribute('aria-invalid');
      }
      function accept() {
        if (kind === 'alert') return finish(undefined, false);
        if (kind === 'confirm') return finish(true, false);
        var r = checkValue(type, p.input.value);
        if (!r.ok) return showError(cfg.validationMessage);
        if (typeof o.validate === 'function') {
          var v;
          try { v = o.validate(r.value); } catch (e) { v = false; }
          if (v !== true && v !== undefined) return showError(typeof v === 'string' ? v : cfg.validationMessage);
        }
        finish(r.value, true);
      }
      function cancel() {
        if (kind === 'alert') return finish(undefined, false);
        if (kind === 'confirm') return finish(false, false);
        if (p.discard && p.input.value !== initial && !p.discard.box.classList.contains('tlw-show')) {
          p.discard.box.classList.add('tlw-show'); p.discard.keep.focus(); return;
        }
        finish(null, false);
      }
      function onKey(e) {
        if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); cancel(); }
        else if (e.key === 'Enter' && (e.target === p.input || kind !== 'prompt')) { e.preventDefault(); e.stopPropagation(); accept(); }
      }

      p.ok.addEventListener('click', accept);
      if (p.cancel) p.cancel.addEventListener('click', cancel);
      if (p.input) p.input.addEventListener('input', clearError);
      if (p.sign) p.sign.addEventListener('click', function () {
        var v = p.input.value.trim();
        p.input.value = v.charAt(0) === '-' ? v.slice(1) : '-' + v.replace(/^\+/, '');
        clearError(); p.input.focus();
      });
      if (p.discard) {
        p.discard.keep.addEventListener('click', function () { p.discard.box.classList.remove('tlw-show'); p.input.focus(); });
        p.discard.drop.addEventListener('click', function () { finish(null, false); });
      }
      overlay.addEventListener('mousedown', function (e) { if (e.target === overlay) e.preventDefault(); });
      overlay.addEventListener('click', function (e) { if (e.target === overlay && cfg.closeOnBackdrop) cancel(); });
      doc.addEventListener('keydown', onKey, true);
      if (global.visualViewport) { global.visualViewport.addEventListener('resize', fitViewport); global.visualViewport.addEventListener('scroll', fitViewport); fitViewport(); }

      if (cfg.animations) overlay.classList.add('tlw-anim', 'tlw-enter');
      doc.body.appendChild(overlay);
      if (cfg.animations) requestAnimationFrame(function () { requestAnimationFrame(function () { overlay.classList.remove('tlw-enter'); }); });

      // El foco inmediato abre el teclado del móvil.
      if (p.input) { p.input.focus(); try { p.input.select(); } catch (e) { /* noop */ } } else p.ok.focus();

      var entry = { group: o.group || '', close: function (v) { finish(v === undefined ? (kind === 'prompt' ? null : kind === 'confirm' ? false : undefined) : v, false); } };
      active.push(entry);
    });
  }

  /**
   * Edición integrada para escritorio: barra acoplada dentro del Bot Builder,
   * sin overlay ni ventana emergente. La página sigue usable.
   * opts igual que open(); además host: elemento donde acoplarla.
   */
  function openInline(opts) {
    var o = opts || {};
    var cfg = o.config ? normalize(o.config) : load();
    var doc = global.document;
    var kind = o.kind || 'prompt';
    return new Promise(function (resolve) {
      if (!doc || !doc.body) { resolve(kind === 'prompt' ? null : kind === 'confirm' ? false : undefined); return; }
      ensureStyles(doc);
      // Una sola barra a la vez: la anterior se cancela.
      active.slice().forEach(function (a) { if (a.inline) a.close(); });
      var type = effectiveType(cfg, o.inputType, o.inputKind);
      var bar = el(doc, 'div', 'tlw-root tlw-inline');
      bar.setAttribute('role', kind === 'prompt' ? 'group' : 'status');
      bar.setAttribute('data-testid', 'tlw-inline');
      applyVars(bar, cfg);
      var host = o.host && o.host.appendChild ? o.host : null;
      if (host) bar.classList.add('tlw-in-host');

      var head = el(doc, 'div', 'tlw-row');
      if (cfg.appName) head.appendChild(el(doc, 'span', 'tlw-app', cfg.appName));
      var msgText = o.message || (kind === 'prompt' ? (o.title != null ? o.title : cfg.title) : '');
      bar.appendChild(head);
      if (msgText) bar.appendChild(el(doc, 'p', 'tlw-msg', msgText));

      var row = el(doc, 'div', 'tlw-row');
      var input = null, err = null;
      if (kind === 'prompt') {
        input = el(doc, 'input', 'tlw-input');
        input.placeholder = cfg.placeholder || '';
        input.value = o.defaultValue == null ? '' : String(o.defaultValue);
        input.setAttribute('aria-label', cfg.label || msgText || 'Valor');
        applyInputType(input, type);
        row.appendChild(input);
      }
      var cancelBtn = null;
      if (kind !== 'alert') { cancelBtn = el(doc, 'button', 'tlw-btn tlw-btn-cancel', o.cancelText || cfg.cancelText); cancelBtn.type = 'button'; row.appendChild(cancelBtn); }
      var okBtn = el(doc, 'button', 'tlw-btn tlw-btn-ok', o.okText || cfg.okText); okBtn.type = 'button'; row.appendChild(okBtn);
      bar.appendChild(row);
      if (kind === 'prompt') {
        err = el(doc, 'p', 'tlw-err'); err.setAttribute('role', 'alert'); bar.appendChild(err);
      }

      var done = false;
      function finish(value, success) {
        if (done) return; done = true;
        var i = active.indexOf(entry); if (i !== -1) active.splice(i, 1);
        bar.removeEventListener('keydown', onKey);
        var remove = function () { if (bar.parentNode) bar.parentNode.removeChild(bar); };
        if (cfg.animations) { bar.classList.add('tlw-enter'); setTimeout(remove, 200); } else remove();
        if (success && kind === 'prompt' && cfg.showSuccess && o.successToast !== false) showToast(cfg, cfg.successMessage);
        resolve(value);
      }
      function accept() {
        if (kind === 'alert') return finish(undefined, false);
        if (kind === 'confirm') return finish(true, false);
        var r = checkValue(type, input.value), bad = !r.ok;
        var msg = cfg.validationMessage;
        if (!bad && typeof o.validate === 'function') {
          var v; try { v = o.validate(r.value); } catch (e) { v = false; }
          if (v !== true && v !== undefined) { bad = true; if (typeof v === 'string') msg = v; }
        }
        if (bad) { err.textContent = msg; err.classList.add('tlw-show'); input.classList.add('tlw-invalid'); input.focus(); return; }
        finish(r.value, true);
      }
      function cancel() { finish(kind === 'prompt' ? null : kind === 'confirm' ? false : undefined, false); }
      function onKey(e) {
        if (e.key === 'Escape') { e.preventDefault(); cancel(); }
        else if (e.key === 'Enter') { e.preventDefault(); accept(); }
      }
      okBtn.addEventListener('click', accept);
      if (cancelBtn) cancelBtn.addEventListener('click', cancel);
      if (input) input.addEventListener('input', function () { err.classList.remove('tlw-show'); input.classList.remove('tlw-invalid'); });
      bar.addEventListener('keydown', onKey);

      if (cfg.animations) bar.classList.add('tlw-enter');
      (host || doc.body).appendChild(bar);
      if (cfg.animations) requestAnimationFrame(function () { requestAnimationFrame(function () { bar.classList.remove('tlw-enter'); }); });
      if (input) { input.focus({ preventScroll: true }); try { input.select(); } catch (e) { /* noop */ } } else okBtn.focus({ preventScroll: true });

      var entry = { inline: true, group: o.group || '', close: function (v) { if (v === undefined) cancel(); else finish(v, false); } };
      active.push(entry);
    });
  }

  /** Cierra (cancela) las ventanas abiertas de un grupo, o todas si no se indica. */
  function closeAll(group) { active.slice().forEach(function (a) { if (!group || a.group === group) a.close(); }); }

  /**
   * Pinta la vista previa en un contenedor. mode: 'mobile' | 'desktop'.
   */
  function renderPreview(container, cfgIn, mode) {
    if (!container) return;
    var doc = container.ownerDocument || global.document;
    ensureStyles(doc);
    var cfg = normalize(cfgIn);
    container.innerHTML = '';
    var stage = el(doc, 'div', 'tlw-root tlw-preview-stage');
    applyVars(stage, cfg);
    if (mode === 'desktop') {
      stage.classList.add('tlw-pos-bottom');
      var phoneD = el(doc, 'div', 'tlw-preview-phone');
      phoneD.style.minHeight = '0';
      var bar = el(doc, 'div', 'tlw-inline');
      var head = el(doc, 'div', 'tlw-row'); head.appendChild(el(doc, 'span', 'tlw-app', cfg.appName)); bar.appendChild(head);
      bar.appendChild(el(doc, 'p', 'tlw-msg', cfg.title));
      var row = el(doc, 'div', 'tlw-row');
      var inp = el(doc, 'input', 'tlw-input'); inp.placeholder = cfg.placeholder; inp.value = '10.5'; inp.tabIndex = -1; inp.readOnly = true;
      row.appendChild(inp);
      row.appendChild(el(doc, 'span', 'tlw-btn tlw-btn-cancel', cfg.cancelText));
      row.appendChild(el(doc, 'span', 'tlw-btn tlw-btn-ok', cfg.okText));
      bar.appendChild(row);
      phoneD.appendChild(bar);
      stage.appendChild(phoneD);
      container.appendChild(stage);
      return;
    }
    stage.classList.add('tlw-pos-' + (cfg.style === 'sheet' ? 'bottom' : cfg.position), 'tlw-style-' + cfg.style, 'tlw-size-' + cfg.size);
    var phone = el(doc, 'div', 'tlw-preview-phone');
    var p = buildDialog(doc, cfg, { kind: 'prompt', message: '', defaultValue: '10.5', type: effectiveType(cfg, 'decimal', 'value') });
    p.dialog.removeAttribute('aria-modal');
    p.dialog.setAttribute('aria-label', 'Vista previa de la ventana');
    p.input.readOnly = true; p.input.tabIndex = -1;
    [p.ok, p.cancel, p.sign].forEach(function (b) { if (b) { b.tabIndex = -1; b.setAttribute('aria-hidden', 'true'); } });
    if (p.err) { p.err.textContent = cfg.validationMessage; }
    phone.appendChild(p.dialog);
    stage.appendChild(phone);
    container.appendChild(stage);
  }

  return {
    STORAGE_KEY: STORAGE_KEY,
    UPDATE_EVENT: UPDATE_EVENT,
    DEFAULTS: clone(DEFAULTS),
    FONTS: FONTS,
    ENUMS: ENUMS,
    MAX_IMAGE: MAX_IMAGE,
    normalize: normalize,
    load: load,
    save: save,
    reset: reset,
    isMobileDevice: isMobileDevice,
    resolveDevice: resolveDevice,
    useMobileDialog: useMobileDialog,
    effectiveType: effectiveType,
    checkValue: checkValue,
    open: open,
    openInline: openInline,
    closeAll: closeAll,
    showToast: showToast,
    renderPreview: renderPreview,
    ensureStyles: ensureStyles
  };
});
