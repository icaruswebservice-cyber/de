/**
 * @typedef {Object} VerifiedSettlement
 * @property {true} verified
 * @property {string} withdrawalId Provider-issued withdrawal identifier.
 * @property {string} settlementId Provider-issued settlement identifier.
 * @property {string} amount Exact settled amount as a decimal string.
 * @property {string} currency ISO currency code.
 * @property {string} receivedAt Provider timestamp with an explicit UTC offset.
 */

/** @typedef {VerifiedSettlement | { verified: false, reason: string }} Verification */

export const adapters = Object.freeze({
    simulation: {
        parseWithdrawal(input) {
            if (input?.mode !== 'simulation' ||
                typeof input.requestId !== 'string' || !/^[a-z0-9-]{16,80}$/i.test(input.requestId) ||
                typeof input.amount !== 'string' || !/^(0|[1-9]\d{0,5})\.\d{2}$/.test(input.amount) ||
                input.amount === '0.00') {
                return null;
            }
            return { requestId: input.requestId, amount: input.amount };
        },
    },
    provider: {
        /**
         * Replace with an authorized connector that verifies the provider's API
         * or webhook evidence and correlates it with the expected withdrawal.
         * @returns {Promise<Verification>}
         */
        async verifySettlement() {
            return { verified: false, reason: 'provider_not_configured' };
        },
    },
});
