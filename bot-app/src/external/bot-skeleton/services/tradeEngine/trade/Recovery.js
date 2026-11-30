import { getDecimalPlaces } from '@/components/shared';
import { localize } from '@deriv-com/translations';
import { createError } from '../../../utils/error';
import {
    RECOVERY_CONTRACT_TYPES,
    applyTradeResult,
    describeRecoveryBlock,
    evaluateRecoveryTrade,
    getNextTradeMode,
    getNetProfitIfWin,
    loadRecoverySettings,
    loadRecoveryState,
    resetRecoveryState,
    roundCurrency,
    saveRecoveryState,
} from '../../../utils/recovery-strategy';
import { api_base } from '../../api/api-base';
import { notify } from '../utils/broadcast';
import { doUntilDone, tradeOptionToProposal } from '../utils/helpers';

// Máximo de cotizaciones reales que se piden para afinar el stake de recuperación (el payout de Deriv se
// redondea a centavos, así que el stake calculado puede necesitar subir 1-2 centavos para cumplir el objetivo).
const MAX_QUOTE_ATTEMPTS = 4;

/**
 * Motor de recuperación: se engancha en Purchase.purchase() (antes de comprar) y OpenContract (al liquidar).
 * No duplica el motor de operaciones: pide una cotización real a Deriv (`proposal`), calcula el stake con
 * recovery-strategy.js y compra ESA propuesta con el mismo flujo de compra existente.
 */
export default Engine =>
    class Recovery extends Engine {
        getRecoveryAccountId() {
            return this.accountInfo?.loginid || 'default';
        }

        // Ajustes de Home (localStorage). Se leen en cada compra para que un cambio se aplique sin reiniciar.
        getRecoverySettings() {
            return loadRecoverySettings();
        }

        getRecoveryState() {
            return loadRecoveryState(this.getRecoveryAccountId());
        }

        resetRecoveryState() {
            resetRecoveryState(this.getRecoveryAccountId());
            this.recovery_pending = null;
        }

        /** ¿Esta compra debe gestionarla la estrategia? Solo Matches/Even/Odd con base "stake". */
        isRecoveryActive(contract_type) {
            if (contract_type === 'DIGITMATCH' && this.getRecoverySettings().enabled && !this.has_notified_matches_fixed) {
                // Diagnóstico visible en el Journal: confirma que esta versión mantiene el stake fijo en Matches.
                this.has_notified_matches_fixed = true;
                notify('info', localize('Matches always trades the fixed stake you chose (recovery does not apply to Matches).'));
            }
            if (!this.tradeOptions || !RECOVERY_CONTRACT_TYPES.includes(contract_type)) return false;
            if (!this.getRecoverySettings().enabled) return false;
            if (this.tradeOptions.basis && this.tradeOptions.basis !== 'stake') {
                if (!this.has_warned_recovery_basis) {
                    this.has_warned_recovery_basis = true;
                    notify('warn', localize('The recovery strategy only works with a stake-based trade. It is disabled for this bot.'));
                }
                return false;
            }
            return true;
        }

        getRecoveryDecimals() {
            const decimals = getDecimalPlaces(this.tradeOptions?.currency);
            return Number.isInteger(decimals) && decimals >= 0 ? decimals : 2;
        }

        // Saldo de la CUENTA CONECTADA (nunca el saldo simulado de Home).
        getRecoveryBalance() {
            const balance = Number(this.getBalance?.());
            return Number.isFinite(balance) ? balance : NaN;
        }

        stopForRecovery(reason) {
            const message = localize(describeRecoveryBlock(reason).replace(/\{/g, '(').replace(/\}/g, ')'));
            const error = createError('CustomLimitsReached', message);
            error.recovery_reason = reason;
            return error;
        }

        /** Una cotización real (propuesta única, sin suscripción) para un stake concreto. */
        async requestRecoveryQuote(contract_type, stake) {
            const [request] = tradeOptionToProposal(
                { ...this.options, ...this.tradeOptions, amount: stake, contractTypes: [contract_type] },
                'recovery-quote'
            );
            request.passthrough = { ...request.passthrough, recovery_quote: true };
            const response = await doUntilDone(() => api_base.api.send(request));
            const proposal = response?.proposal;
            if (!proposal || !proposal.id) return null;
            return {
                id: proposal.id,
                ask_price: Number(proposal.ask_price),
                payout: Number(proposal.payout),
            };
        }

        /**
         * Prepara la compra. Devuelve:
         *   - null: comprar normalmente (fase de espera con stake base; los límites ya se comprobaron).
         *   - { id, askPrice, plan }: comprar esta propuesta real (stake de recuperación).
         * Lanza un error 'CustomLimitsReached' (no recuperable: detiene el bot) si algún límite lo impide.
         */
        async prepareRecoveryPurchase(contract_type) {
            const settings = this.getRecoverySettings();
            const state = this.getRecoveryState();
            const decimals = this.getRecoveryDecimals();
            const base_stake = roundCurrency(this.tradeOptions.amount, decimals);
            const balance = this.getRecoveryBalance();
            const mode = getNextTradeMode(settings, state);

            if (mode === 'base') {
                const evaluation = evaluateRecoveryTrade({ settings, state, base_stake, quote: null, balance, decimals });
                if (!evaluation.ok) throw this.stopForRecovery(evaluation.reason);
                this.recovery_pending = { contract_type, stake: base_stake, mode, account_id: this.getRecoveryAccountId() };
                return null;
            }

            // Fase de recuperación: el stake sale de la cotización REAL. Se afina con cotizaciones reales hasta
            // que el beneficio neto de la propuesta cubra el objetivo (o se agote el nº de intentos).
            let stake = base_stake;
            let quote = null;
            let evaluation = null;
            for (let attempt = 0; attempt < MAX_QUOTE_ATTEMPTS; attempt++) {
                // eslint-disable-next-line no-await-in-loop
                quote = await this.requestRecoveryQuote(contract_type, stake);
                evaluation = evaluateRecoveryTrade({ settings, state, base_stake, quote, balance, decimals });
                if (!evaluation.ok) throw this.stopForRecovery(evaluation.reason);

                const net_if_win = getNetProfitIfWin(quote.ask_price, quote.payout);
                const reaches_target = state.cycle_pnl + net_if_win >= evaluation.target_profit - 0.005;
                const same_stake = Math.abs(quote.ask_price - evaluation.stake) < 0.0001;
                if (same_stake && reaches_target) {
                    this.recovery_pending = { contract_type, stake: quote.ask_price, mode, account_id: this.getRecoveryAccountId() };
                    return {
                        id: quote.id,
                        askPrice: quote.ask_price,
                        plan: { ...evaluation, quote, net_if_win, accumulated_loss: state.accumulated_loss },
                    };
                }
                // La cotización se pidió con otro stake (o el payout redondeado no alcanza): recalcular con el ratio real.
                stake = same_stake ? roundCurrency(evaluation.stake + 10 ** -decimals, decimals) : evaluation.stake;
            }
            throw this.stopForRecovery({ code: 'target_not_reachable', params: {} });
        }

        /** Anuncia en el diario el stake calculado (la UI del bot muestra estos avisos). */
        announceRecoveryPlan(plan) {
            if (!plan) return;
            const text = localize(
                'Recovery: accumulated loss {{loss}}, cycle result {{pnl}}, target {{target}}. Stake {{stake}} at payout {{payout}} ({{ratio}}x) returns a net {{net}}; expected final result {{final}}.',
                {
                    loss: plan.accumulated_loss.toFixed(2),
                    pnl: plan.cycle_pnl.toFixed(2),
                    target: plan.target_profit.toFixed(2),
                    stake: plan.quote.ask_price.toFixed(2),
                    payout: plan.quote.payout.toFixed(2),
                    ratio: plan.payout_ratio.toFixed(3),
                    net: plan.net_if_win.toFixed(2),
                    final: (plan.cycle_pnl + plan.net_if_win).toFixed(2),
                }
            );
            notify('info', text);
        }

        /** Se llama cuando Deriv liquida el contrato (OpenContract). Solo cuenta lo comprado bajo la estrategia. */
        recordRecoveryResult(contract) {
            const pending = this.recovery_pending;
            if (!pending || !contract || contract.contract_type !== pending.contract_type) return null;
            this.recovery_pending = null;

            const buy_price = Number(contract.buy_price);
            const sell_price = Number(contract.sell_price);
            if (!Number.isFinite(buy_price) || !Number.isFinite(sell_price)) return null;

            const settings = this.getRecoverySettings();
            const state = loadRecoveryState(pending.account_id);
            const { state: next, event } = applyTradeResult(state, settings, {
                profit: roundCurrency(sell_price - buy_price, this.getRecoveryDecimals()),
                stake: buy_price,
            });
            saveRecoveryState(pending.account_id, next);

            if (event.type === 'win_cycle_complete') {
                notify(
                    'info',
                    localize(
                        'Recovery cycle completed: result {{pnl}} after {{trades}} trade(s) (target {{target}}). Accumulated loss reset to 0.',
                        { pnl: event.cycle_pnl.toFixed(2), trades: event.trades, target: event.target_profit.toFixed(2) }
                    )
                );
            }
            return event;
        }
    };
