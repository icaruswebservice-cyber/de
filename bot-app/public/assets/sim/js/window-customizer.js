/* ================================================================
 * window-customizer.js — Sección "Personalización de ventanas" del panel
 * de la campanita (menú de notificaciones de escritorio y panel de ajustes
 * de móvil). Se monta en cualquier elemento [data-wc-mount].
 *
 * Edita la configuración que lee el Bot Builder para sus ventanas de
 * edición (tl-window-core.js), con vista previa en tiempo real, botón para
 * probar la ventana real, "Restaurar diseño original" y "Guardar
 * personalización". Se guarda en localStorage ('tradelab-window-settings').
 * ================================================================ */
(function (global) {
  'use strict';
  if (global.WindowCustomizerUI) return;
  var W = global.TLWindow;
  if (!W) { if (global.console) console.error('[Ventanas] tl-window-core.js no está cargado.'); return; }

  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }

  var FONT_LABELS = { system: 'Sistema', roboto: 'Roboto (Android)', inter: 'Inter', ibm: 'IBM Plex Sans', serif: 'Serif (Georgia)', mono: 'Monoespaciada' };

  // Definición del formulario: [sección, [campos]]
  var SECTIONS = [
    ['Identidad visual', [
      { k: 'appName', t: 'text', l: 'Nombre de la aplicación' },
      { k: 'title', t: 'text', l: 'Texto superior de la ventana' },
      { k: 'subtitle', t: 'text', l: 'Subtítulo' },
      { k: 'iconType', t: 'select', l: 'Icono o logotipo', o: [['logo', 'Logotipo de TradeLab'], ['text', 'Texto / iniciales'], ['image', 'Imagen propia'], ['none', 'Sin icono']] },
      { k: 'iconText', t: 'text', l: 'Texto del icono (máx. 3)', when: function (c) { return c.iconType === 'text'; }, max: 3 },
      { k: 'iconImage', t: 'image', l: 'Imagen del icono (URL o archivo)', when: function (c) { return c.iconType === 'image'; } },
      { k: 'primaryColor', t: 'color', l: 'Color principal' },
      { k: 'secondaryColor', t: 'color', l: 'Color secundario (textos de apoyo)' },
      { k: 'backgroundColor', t: 'color', l: 'Color del fondo' },
      { k: 'textColor', t: 'color', l: 'Color del texto' },
      { k: 'buttonColor', t: 'color', l: 'Color de los botones' },
      { k: 'buttonTextColor', t: 'color', l: 'Texto de los botones (estilos Tarjeta y Hoja)' },
      { k: 'fontFamily', t: 'select', l: 'Tipografía', o: Object.keys(W.FONTS).map(function (f) { return [f, FONT_LABELS[f] || f]; }) },
      { k: 'borderRadius', t: 'range', l: 'Redondeado', min: 0, max: 32, unit: 'px' },
      { k: 'borderWidth', t: 'range', l: 'Grosor del borde', min: 0, max: 4, unit: 'px' },
      { k: 'borderColor', t: 'color', l: 'Color del borde' }
    ]],
    ['Contenido', [
      { k: 'label', t: 'text', l: 'Texto antes del campo' },
      { k: 'helpText', t: 'text', l: 'Texto de ayuda' },
      { k: 'placeholder', t: 'text', l: 'Placeholder del campo' },
      { k: 'okText', t: 'text', l: 'Texto del botón aceptar' },
      { k: 'cancelText', t: 'text', l: 'Texto del botón cancelar' },
      { k: 'validationMessage', t: 'text', l: 'Mensaje de validación' },
      { k: 'successMessage', t: 'text', l: 'Mensaje al guardar correctamente' },
      { k: 'showSuccess', t: 'check', l: 'Mostrar el mensaje al guardar' }
    ]],
    ['Comportamiento', [
      { k: 'mobileEnabled', t: 'check', l: 'Ventanas personalizadas en móviles', h: 'Si se desactiva, en el móvil también se edita dentro del bloque. Nunca se usan ventanas nativas.' },
      { k: 'animations', t: 'check', l: 'Animaciones de entrada y salida' },
      { k: 'style', t: 'select', l: 'Estilo de ventana', o: [['android', 'Diálogo Android'], ['card', 'Tarjeta con encabezado'], ['sheet', 'Hoja inferior']] },
      { k: 'position', t: 'select', l: 'Posición de aparición', o: [['center', 'Centro'], ['top', 'Arriba'], ['bottom', 'Abajo']], h: 'El estilo "Hoja inferior" siempre aparece abajo.' },
      { k: 'size', t: 'select', l: 'Tamaño', o: [['small', 'Pequeño'], ['medium', 'Mediano'], ['large', 'Grande']] },
      { k: 'inputMode', t: 'select', l: 'Tipo de dato del campo', o: [['auto', 'Automático según el bloque (recomendado)'], ['decimal', 'Números con decimales'], ['number', 'Solo números enteros'], ['text', 'Texto']], h: 'Los nombres de variables y parámetros siempre admiten texto. El bloque valida además sus propias reglas.' },
      { k: 'cancelBehavior', t: 'select', l: 'Al cancelar', o: [['keep', 'Cerrar y mantener el valor anterior'], ['ask', 'Preguntar antes de descartar cambios']] },
      { k: 'closeOnBackdrop', t: 'check', l: 'Tocar fuera de la ventana cancela' }
    ]],
    ['Dispositivos', [
      { k: 'deviceMode', t: 'select', l: 'Detección del dispositivo', o: [['auto', 'Automática'], ['mobile', 'Forzar modo móvil (ventana personalizada)'], ['desktop', 'Forzar modo escritorio (edición inline)']], h: 'Móvil: ventana personalizada. Escritorio: edición inline dentro de los bloques, sin ventanas emergentes.' }
    ]]
  ];

  function fieldHTML(f, uid) {
    var id = 'wc-' + uid + '-' + f.k;
    var help = f.h ? '<small class="wc-help">' + esc(f.h) + '</small>' : '';
    if (f.t === 'check') {
      return '<label class="wc-check" data-wc-row="' + f.k + '"><input type="checkbox" id="' + id + '" data-wc-key="' + f.k + '"><span>' + esc(f.l) + '</span></label>' + help;
    }
    var ctl;
    if (f.t === 'select') {
      ctl = '<select id="' + id + '" data-wc-key="' + f.k + '">' + f.o.map(function (o) { return '<option value="' + esc(o[0]) + '">' + esc(o[1]) + '</option>'; }).join('') + '</select>';
    } else if (f.t === 'color') {
      ctl = '<span class="wc-color"><input type="color" id="' + id + '" data-wc-key="' + f.k + '"><code data-wc-hex="' + f.k + '"></code></span>';
    } else if (f.t === 'range') {
      ctl = '<span class="wc-range"><input type="range" id="' + id + '" min="' + f.min + '" max="' + f.max + '" step="1" data-wc-key="' + f.k + '"><output data-wc-out="' + f.k + '"></output></span>';
    } else if (f.t === 'image') {
      ctl = '<input type="url" id="' + id + '" placeholder="https://… o elige un archivo" data-wc-key="' + f.k + '">' +
        '<span class="wc-img-actions"><label class="wc-btn wc-btn-ghost">Subir imagen<input type="file" accept="image/*" data-wc-file hidden></label>' +
        '<button type="button" class="wc-btn wc-btn-ghost" data-wc-clear-img>Quitar</button></span>';
    } else {
      ctl = '<input type="text" id="' + id + '" data-wc-key="' + f.k + '"' + (f.max ? ' maxlength="' + f.max + '"' : ' maxlength="160"') + '>';
    }
    if (f.t === 'image') return '<div class="wc-field" data-wc-row="' + f.k + '"><label for="' + id + '">' + esc(f.l) + '</label>' + ctl + help + '</div>';
    return '<label class="wc-field" data-wc-row="' + f.k + '" for="' + id + '"><span>' + esc(f.l) + '</span>' + ctl + help + '</label>';
  }

  function html(uid) {
    var secs = SECTIONS.map(function (s, i) {
      return '<details class="wc-sec"' + (i === 0 ? ' open' : '') + '><summary>' + esc(s[0]) + '</summary><div class="wc-sec-body">' +
        s[1].map(function (f) { return fieldHTML(f, uid); }).join('') + '</div></details>';
    }).join('');
    return '' +
      '<div class="balance-manager-card da-vars wc-card">' +
        '<div class="balance-manager-header"><span class="balance-manager-name">Personalización de ventanas</span>' +
          '<button type="button" class="wc-btn wc-btn-ghost wc-toggle" data-wc-toggle aria-expanded="false">Editar</button></div>' +
        '<p class="da-card-status" data-wc-status></p>' +
        '<div class="wc-body" data-wc-body hidden>' +
          '<div class="wc-preview-box">' +
            '<div class="wc-tabs" role="tablist"><button type="button" role="tab" class="on" data-wc-mode="mobile">Móvil</button><button type="button" role="tab" data-wc-mode="desktop">Escritorio</button></div>' +
            '<div data-wc-preview aria-live="polite"></div>' +
            '<button type="button" class="wc-btn wc-btn-ghost wc-test" data-wc-test>Probar ventana</button>' +
            '<small class="wc-help" data-wc-test-out></small>' +
          '</div>' +
          secs +
          '<p class="wc-device" data-wc-device></p>' +
          '<p class="wc-dirty" data-wc-dirty hidden>Hay cambios sin guardar.</p>' +
          '<div class="wc-actions">' +
            '<button type="button" class="wc-btn wc-btn-ghost" data-wc-reset>Restaurar diseño original</button>' +
            '<button type="button" class="wc-btn wc-btn-primary" data-wc-save>Guardar personalización</button>' +
          '</div>' +
          '<div class="balance-manager-feedback" data-wc-fb></div>' +
        '</div>' +
      '</div>';
  }

  var uidSeq = 0;

  function mount(root) {
    if (!root || root.getAttribute('data-wc-ready')) return;
    root.setAttribute('data-wc-ready', '1');
    var uid = ++uidSeq;
    root.innerHTML = html(uid);
    var q = function (sel) { return root.querySelector(sel); };
    var saved = W.load();
    var draft = W.normalize(saved);
    var mode = 'mobile';
    var dirty = false;

    function fb(msg, err) {
      var e = q('[data-wc-fb]'); if (!e) return;
      e.textContent = msg; e.classList.toggle('error', !!err); e.classList.add('show');
      clearTimeout(e._t); e._t = setTimeout(function () { e.classList.remove('show'); }, 2600);
    }
    function setDirty(v) { dirty = v; q('[data-wc-dirty]').hidden = !v; }
    function status() {
      var c = saved;
      var dev = W.resolveDevice(c) === 'mobile' ? 'móvil' : 'escritorio';
      q('[data-wc-status]').textContent = (c.mobileEnabled ? 'Móvil: ventana personalizada' : 'Móvil: edición inline') + ' · Escritorio: edición inline, sin ventanas emergentes.';
      q('[data-wc-device]').textContent = 'Dispositivo detectado ahora: ' + dev + (c.deviceMode !== 'auto' ? ' (forzado en los ajustes)' : ' (automático)') + '.';
    }
    function fill() {
      Array.prototype.forEach.call(root.querySelectorAll('[data-wc-key]'), function (inp) {
        var k = inp.getAttribute('data-wc-key'), v = draft[k];
        if (inp.type === 'checkbox') inp.checked = !!v;
        else if (k === 'iconImage') inp.value = /^data:/i.test(v) ? '' : v;
        else inp.value = v;
      });
      syncAux();
    }
    function syncAux() {
      Array.prototype.forEach.call(root.querySelectorAll('[data-wc-hex]'), function (e) { e.textContent = draft[e.getAttribute('data-wc-hex')]; });
      Array.prototype.forEach.call(root.querySelectorAll('[data-wc-out]'), function (e) { e.textContent = draft[e.getAttribute('data-wc-out')] + ' px'; });
      SECTIONS.forEach(function (s) {
        s[1].forEach(function (f) {
          if (!f.when) return;
          var row = root.querySelector('[data-wc-row="' + f.k + '"]');
          if (row) row.hidden = !f.when(draft);
        });
      });
      var img = q('[data-wc-key="iconImage"]');
      if (img) img.placeholder = /^data:/i.test(draft.iconImage) ? 'Imagen subida desde el dispositivo' : 'https://… o elige un archivo';
    }
    function preview() { W.renderPreview(q('[data-wc-preview]'), draft, mode); }
    function update(k, v) {
      var next = {}; for (var key in draft) next[key] = draft[key];
      next[k] = v;
      draft = W.normalize(next);
      syncAux(); preview(); setDirty(true);
    }

    function readInput(inp) {
      var k = inp.getAttribute('data-wc-key');
      if (inp.type === 'checkbox') return update(k, inp.checked);
      if (inp.type === 'range') return update(k, Number(inp.value));
      if (k === 'iconImage') {
        var v = inp.value.trim();
        if (v && !/^https?:\/\//i.test(v)) return; // espera una URL completa
        return update(k, v);
      }
      update(k, inp.value);
    }

    root.addEventListener('input', function (e) { if (e.target.matches('[data-wc-key]')) readInput(e.target); });
    root.addEventListener('change', function (e) {
      if (e.target.matches('[data-wc-key]')) { readInput(e.target); return; }
      if (e.target.matches('[data-wc-file]')) {
        var file = e.target.files && e.target.files[0]; e.target.value = '';
        if (!file) return;
        if (!/^image\//.test(file.type)) { fb('Elige un archivo de imagen.', true); return; }
        shrinkImage(file, function (dataUrl) {
          if (!dataUrl || dataUrl.length > W.MAX_IMAGE) { fb('La imagen es demasiado grande. Prueba con otra más pequeña.', true); return; }
          update('iconImage', dataUrl); fill(); fb('Imagen cargada. Pulsa "Guardar personalización".', false);
        });
      }
    });
    root.addEventListener('click', function (e) {
      var t = e.target.closest('button'); if (!t || !root.contains(t)) return;
      if (t.hasAttribute('data-wc-toggle')) {
        var body = q('[data-wc-body]'), open = body.hidden;
        body.hidden = !open; t.setAttribute('aria-expanded', String(open)); t.textContent = open ? 'Cerrar' : 'Editar';
        if (open) preview();
      } else if (t.hasAttribute('data-wc-mode')) {
        mode = t.getAttribute('data-wc-mode');
        Array.prototype.forEach.call(root.querySelectorAll('[data-wc-mode]'), function (b) { b.classList.toggle('on', b === t); b.setAttribute('aria-selected', String(b === t)); });
        preview();
      } else if (t.hasAttribute('data-wc-save')) {
        var r = W.save(draft);
        if (r.ok) { saved = r.config; draft = W.normalize(saved); setDirty(false); status(); fb('Personalización guardada ✓', false); }
        else fb(r.error === 'quota' ? 'No hay espacio para guardar (usa una imagen más pequeña).' : 'No se pudo guardar en este navegador.', true);
      } else if (t.hasAttribute('data-wc-reset')) {
        saved = W.reset(); draft = W.normalize(saved); fill(); preview(); setDirty(false); status();
        fb('Diseño original restaurado ✓', false);
      } else if (t.hasAttribute('data-wc-clear-img')) {
        update('iconImage', ''); fill();
      } else if (t.hasAttribute('data-wc-test')) {
        var out = q('[data-wc-test-out]');
        var fn = mode === 'desktop' ? W.openInline : W.open;
        fn({ config: draft, inputType: 'decimal', inputKind: 'value', defaultValue: '10.5', message: 'Prueba de la ventana (no cambia ningún bloque).' })
          .then(function (v) { out.textContent = v === null ? 'Prueba: cancelado, se mantiene el valor anterior.' : 'Prueba: valor aceptado → ' + v; });
      }
    });

    // Si se guarda desde otra pestaña u otro panel, se refleja aquí (sin pisar cambios sin guardar).
    function external() { saved = W.load(); status(); if (!dirty) { draft = W.normalize(saved); fill(); preview(); } }
    global.addEventListener(W.UPDATE_EVENT, external);
    global.addEventListener('storage', function (e) { if (e.key === W.STORAGE_KEY) external(); });

    fill(); status(); preview();
  }

  /** Reduce la imagen a 96 px para guardarla en localStorage. */
  function shrinkImage(file, cb) {
    var reader = new FileReader();
    reader.onerror = function () { cb(null); };
    reader.onload = function () {
      var img = new Image();
      img.onerror = function () { cb(null); };
      img.onload = function () {
        try {
          var size = 96, c = document.createElement('canvas');
          var s = Math.min(1, size / Math.max(img.width, img.height));
          c.width = Math.max(1, Math.round(img.width * s)); c.height = Math.max(1, Math.round(img.height * s));
          c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
          cb(c.toDataURL('image/png'));
        } catch (e) { cb(null); }
      };
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  }

  function mountAll() { Array.prototype.forEach.call(document.querySelectorAll('[data-wc-mount]'), mount); }
  global.WindowCustomizerUI = { mount: mount, mountAll: mountAll };
  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mountAll); else mountAll();
    if (global.MutationObserver) new MutationObserver(function () { if (document.querySelector('[data-wc-mount]:not([data-wc-ready])')) mountAll(); }).observe(document.documentElement, { childList: true, subtree: true });
  }
})(typeof window !== 'undefined' ? window : this);
