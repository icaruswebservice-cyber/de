import { getRoundedNumber } from '@/components/shared';
import { getLocalizedErrorMessage } from '@/constants/backend-error-messages';
import { localize } from '@deriv-com/translations';
import { LogTypes } from '../../../constants/messages';
import {
    digitContractNeedsPrediction,
    getCommonDigitRange,
    hasParityDigit,
    isDigitContract,
    validateDigitPrediction,
} from '../../../utils/digit-contracts';
import { createError } from '../../../utils/error';
import { observer as globalObserver } from '../../../utils/observer';
import { info, log } from '../utils/broadcast';

const skeleton = {
    totalProfit: 0,
    totalWins: 0,
    totalLosses: 0,
    totalStake: 0,
    totalPayout: 0,
    totalRuns: 0,
};

const globalStat = {};

export default Engine =>
    class Total extends Engine {
        constructor() {
            super();
            this.sessionRuns = 0;
            this.sessionProfit = 0;

            globalObserver.register('statistics.clear', this.clearStatistics.bind(this));
        }

        clearStatistics() {
            this.sessionRuns = 0;
            this.sessionProfit = 0;
            // El ciclo de recuperación (pérdidas acumuladas) se reinicia con las estadísticas.
            this.resetRecoveryState?.();
            if (!this.accountInfo) return;
            const { loginid: accountID } = this.accountInfo;
            globalStat[accountID] = { ...skeleton };
        }

        updateTotals(contract) {
            const { sell_price: sellPrice, buy_price: buyPrice, currency } = contract;

            const profit = getRoundedNumber(Number(sellPrice) - Number(buyPrice), currency);

            const win = profit > 0;

            const accountStat = this.getAccountStat();

            accountStat.totalWins += win ? 1 : 0;

            accountStat.totalLosses += !win ? 1 : 0;

            this.sessionProfit = getRoundedNumber(Number(this.sessionProfit) + Number(profit), currency);

            accountStat.totalProfit = getRoundedNumber(Number(accountStat.totalProfit) + Number(profit), currency);

            accountStat.totalStake = getRoundedNumber(Number(accountStat.totalStake) + Number(buyPrice), currency);

            accountStat.totalPayout = getRoundedNumber(Number(accountStat.totalPayout) + Number(sellPrice), currency);

            info({
                profit,
                contract,
                accountID: this.accountInfo.loginid,
                totalProfit: accountStat.totalProfit,
                totalWins: accountStat.totalWins,
                totalLosses: accountStat.totalLosses,
                totalStake: accountStat.totalStake,
                totalPayout: accountStat.totalPayout,
            });

            log(win ? LogTypes.PROFIT : LogTypes.LOST, { currency, profit });
        }

        updateAndReturnTotalRuns() {
            this.sessionRuns++;
            const accountStat = this.getAccountStat();

            return ++accountStat.totalRuns;
        }

        /* eslint-disable class-methods-use-this */
        getTotalRuns() {
            const accountStat = this.getAccountStat();
            return accountStat.totalRuns;
        }

        getTotalProfit(toString, currency) {
            const accountStat = this.getAccountStat();

            return toString && accountStat.totalProfit !== 0
                ? getRoundedNumber(+accountStat.totalProfit, currency)
                : +accountStat.totalProfit;
        }

        /* eslint-enable */
        checkLimits(tradeOption) {
            if (!tradeOption.limitations) {
                return;
            }

            const {
                limitations: { maxLoss, maxTrades },
            } = tradeOption;

            if (maxLoss && maxTrades) {
                if (this.sessionRuns >= maxTrades) {
                    throw createError('CustomLimitsReached', getLocalizedErrorMessage('MaxTradesReached'));
                }
                if (this.sessionProfit <= -maxLoss) {
                    throw createError('CustomLimitsReached', getLocalizedErrorMessage('MaxLossReached'));
                }
            }
        }

        /* eslint-disable class-methods-use-this */
        validateTradeOptions(tradeOptions) {
            const take_profit = tradeOptions.take_profit;
            const stop_loss = tradeOptions.stop_loss;

            if (take_profit) {
                tradeOptions.limit_order.take_profit = take_profit;
            }
            if (stop_loss) {
                tradeOptions.limit_order.stop_loss = stop_loss;
            }

            this.validateDigitOptions(tradeOptions);
            this.validateParityDigit(tradeOptions);

            return tradeOptions;
        }

        // Convierte el resultado de validateDigitPrediction en un error comprensible.
        buildDigitError(result, contract_types, prediction) {
            const { min, max } = result.min !== undefined ? result : getCommonDigitRange(contract_types, undefined) ?? { min: 0, max: 9 };
            const params = { min, max };

            if (result.code === 'out_of_range') {
                return createError(
                    'OptionError',
                    localize(
                        'Prediction {{prediction}} is not valid for this contract. Choose a digit from {{min}} to {{max}}.',
                        { prediction, ...params }
                    )
                );
            }
            if (result.code === 'not_integer') {
                return createError(
                    'OptionError',
                    localize('Prediction must be a whole digit from {{min}} to {{max}}.', params)
                );
            }
            return createError('OptionError', localize('Prediction is required. Choose a digit from {{min}} to {{max}}.', params));
        }

        // Al iniciar (Bot.start) se piden cotizaciones para TODOS los tipos del bloque (p. ej. Over y Under),
        // por eso aquí la predicción debe ser un dígito entero válido para AL MENOS uno de ellos
        // (Over 0 o Under 9 siguen siendo válidos para uno solo). La comprobación estricta por tipo
        // se hace en validateDigitPurchase, justo antes de comprar.
        validateDigitOptions(tradeOptions) {
            const contract_types = this.options?.contractTypes ?? [];
            const { prediction } = tradeOptions;
            const results = contract_types
                .filter(type => digitContractNeedsPrediction(type))
                .map(type => validateDigitPrediction([type], prediction));

            if (results.length === 0 || results.some(result => result.valid)) return;

            throw this.buildDigitError(results[0], contract_types, prediction);
        }

        // Dígito de paridad (selector de Even/Odd): si se informó debe ser un entero 0-9.
        // Solo decide Even u Odd; jamás se envía como barrera.
        validateParityDigit(tradeOptions) {
            const { parity_digit } = tradeOptions;
            if (!hasParityDigit(parity_digit)) return;
            const result = validateDigitPrediction(['DIGITMATCH'], parity_digit);
            if (!result.valid) {
                throw createError(
                    'OptionError',
                    localize('The parity digit must be a whole digit from 0 to 9 (even digits use Even, odd digits use Odd).')
                );
            }
        }

        // Validación estricta del tipo concreto que se va a comprar. Devuelve un Error o null.
        validateDigitPurchase(contract_type) {
            if (!isDigitContract(contract_type) || !this.tradeOptions) return null;

            const result = validateDigitPrediction([contract_type], this.tradeOptions.prediction);

            return result.valid ? null : this.buildDigitError(result, [contract_type], this.tradeOptions.prediction);
        }

        getAccountStat() {
            const { loginid: accountID } = this.accountInfo;

            if (!(accountID in globalStat)) {
                globalStat[accountID] = { ...skeleton };
            }

            return globalStat[accountID];
        }
    };
