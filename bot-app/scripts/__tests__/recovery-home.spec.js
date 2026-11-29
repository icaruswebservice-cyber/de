/** Home: tarjetas de recuperación conectadas a los mismos ajustes que lee el motor del bot. */
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const read = rel => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const KEY = 'tradelab-recovery-settings';

const change = (el, value) => {
    el.value = String(value);
    el.dispatchEvent(new Event('change', { bubbles: true }));
};

describe('markup y carga', () => {
    it('home.html y deriv-shell montan las tarjetas y cargan script/estilos', () => {
        const home = read('public/home.html');
        const shell = read('public/assets/sim/js/deriv-shell.js');
        expect(home).toContain('data-rc-mount');
        expect(home).toContain('recovery-settings.js');
        expect(home).toContain('recovery-settings.css');
        expect(home.indexOf('digit-core.js')).toBeLessThan(home.indexOf('recovery-settings.js'));
        expect(shell).toContain('data-rc-mount');
        expect(shell).toContain('recovery-settings.js');
    });
    it('la tarjeta de Home existente "Porcentaje de ganancia" sigue intacta', () => {
        expect(read('public/home.html')).toContain('winPercentMode');
    });
});

describe('UI de recuperación', () => {
    let root;
    beforeEach(() => {
        jest.resetModules();
        localStorage.clear();
        document.body.innerHTML = '<div data-rc-mount></div>';
        window.DigitCore = require(path.join(ROOT, 'public/assets/sim/js/digit-core.js'));
        delete window.RecoveryUI;
        require(path.join(ROOT, 'public/assets/sim/js/recovery-settings.js'));
        root = document.querySelector('[data-rc-mount]');
    });
    const saved = () => JSON.parse(localStorage.getItem(KEY));

    it('renderiza las tres opciones', () => {
        const text = root.textContent;
        expect(text).toContain('Aumentar probabilidad de ganancia');
        expect(text).toContain('Porcentaje de ganancia objetivo');
        expect(text).toContain('Límites de recuperación');
        expect(text).toMatch(/no cambia la probabilidad real/i);
    });
    it('el interruptor activa y persiste', () => {
        const t = root.querySelector('[data-rc-enabled]');
        t.checked = true;
        t.dispatchEvent(new Event('change', { bubbles: true }));
        expect(saved().enabled).toBe(true);
        expect(root.querySelector('[data-rc-status]').textContent).toMatch(/Activo/);
    });
    it.each([5, 6, 7, 8])('preset %i se guarda y se marca', n => {
        root.querySelector(`[data-rc-preset="${n}"]`).click();
        expect(saved().loss_target).toBe(n);
        expect(root.querySelector(`[data-rc-preset="${n}"]`).classList.contains('on')).toBe(true);
    });
    it('N personalizado y validación de rango', () => {
        change(root.querySelector('[data-rc-loss-target]'), 11);
        expect(saved().loss_target).toBe(11);
        change(root.querySelector('[data-rc-loss-target]'), 500);
        expect(saved().loss_target).toBe(50);
    });
    it('porcentaje de ganancia, base e importe fijo', () => {
        change(root.querySelector('[data-rc-percent]'), 25);
        change(root.querySelector('[data-rc-basis]'), 'cycle_loss');
        expect(saved()).toMatchObject({ profit_percent: 25, profit_basis: 'cycle_loss', profit_mode: 'percent' });
        const amount = root.querySelector('[data-rc-mode][value="amount"]');
        amount.checked = true;
        amount.dispatchEvent(new Event('change', { bubbles: true }));
        change(root.querySelector('[data-rc-amount]'), 2.5);
        expect(saved()).toMatchObject({ profit_mode: 'amount', profit_amount: 2.5 });
    });
    it('límites se guardan', () => {
        change(root.querySelector('[data-rc-limit="max_stake"]'), 20);
        change(root.querySelector('[data-rc-limit="max_accumulated_loss"]'), 100);
        change(root.querySelector('[data-rc-limit="max_consecutive_losses"]'), 10);
        expect(saved()).toMatchObject({ max_stake: 20, max_accumulated_loss: 100, max_consecutive_losses: 10 });
    });
    it('avisa de límites incoherentes', () => {
        change(root.querySelector('[data-rc-limit="max_consecutive_losses"]'), 3);
        expect(root.querySelector('[data-rc-warnings]').textContent).toMatch(/menor o igual/);
    });
    it('la calculadora usa el ratio indicado y el objetivo configurado', () => {
        const set = (sel, v) => { const i = root.querySelector(sel); i.value = v; i.dispatchEvent(new Event('input', { bubbles: true })); };
        set('[data-rc-c-ratio]', '7.33');
        const out = root.querySelector('[data-rc-calc-out]').textContent;
        expect(out).toContain('Pérdidas acumuladas: 7.00');
        expect(out).toContain('Stake necesario: 1.13');
    });
    it('los ajustes guardados se recuperan al recargar y los lee el motor (misma clave/lógica)', () => {
        root.querySelector('[data-rc-preset="8"]').click();
        document.body.innerHTML = '<div data-rc-mount></div>';
        window.RecoveryUI.mountAll();
        expect(document.querySelector('[data-rc-loss-target]').value).toBe('8');
        expect(window.DigitCore.loadRecoverySettings().loss_target).toBe(8);
    });
    it('muestra el ciclo por cuenta y permite reiniciarlo', () => {
        window.DigitCore.saveRecoveryState('CR1', { version: 1, consecutive_losses: 3, accumulated_loss: 3, cycle_pnl: -3, mode: 'waiting' });
        document.body.innerHTML = '<div data-rc-mount></div>';
        window.RecoveryUI.mountAll();
        const r = document.querySelector('[data-rc-mount]');
        expect(r.textContent).toContain('CR1');
        expect(r.textContent).toContain('Pérdidas consecutivas: 3');
        r.querySelector('[data-rc-reset="CR1"]').click();
        expect(window.DigitCore.loadRecoveryState('CR1').consecutive_losses).toBe(0);
    });
    it('un montaje que aparece después (panel de escritorio) también se inicializa', async () => {
        const late = document.createElement('div');
        late.setAttribute('data-rc-mount', '');
        document.body.appendChild(late);
        await new Promise(r => setTimeout(r, 10));
        expect(late.textContent).toContain('Límites de recuperación');
    });
});
