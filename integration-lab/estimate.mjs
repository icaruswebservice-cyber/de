const ratePattern = /^(?:0|[1-9]\d{0,5})(?:\.\d{1,6})?$/;

export function estimateSimulatedWithdrawal(amount, rate) {
    const grossCents = Number(amount.replace('.', ''));
    const feeCents = Math.floor((grossCents * 15 + 50) / 100);
    const netCents = grossCents - feeCents;
    const usd = cents => (cents / 100).toFixed(2);
    let estimatedCop = null;
    if (rate) {
        const [units, decimals = ''] = rate.split('.');
        const micros = BigInt(units + decimals.padEnd(6, '0'));
        estimatedCop = Number((BigInt(netCents) * micros + 50_000_000n) / 100_000_000n);
    }
    return { feeUsd: usd(feeCents), netUsd: usd(netCents), usdCopRate: rate, estimatedCop };
}

export function parseSimulatedRate(rate) {
    if (rate == null || rate === '') return null;
    if (!ratePattern.test(rate) || Number(rate) <= 0) throw new Error('LAB_USD_COP_RATE debe ser una tasa positiva');
    return rate;
}
