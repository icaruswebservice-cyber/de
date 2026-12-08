import Interpreter from './interpreter';
import { showBotAlert, showBotPrompt } from '../../../../../utils/bot-dialogs';

jest.mock('@/components/shared', () => ({ isMultiplierContract: () => false }));
jest.mock('../../api/api-base', () => ({ api_base: { clearSubscriptions: jest.fn() } }));
jest.mock('../trade', () => jest.fn());
jest.mock('../Interface/BotInterface', () => () => ({}));
jest.mock('../Interface/TicksInterface', () => () => ({}));
jest.mock('../Interface/ToolsInterface', () => () => ({}));
jest.mock('./cliTools', () => ({
    createScope: () => ({
        observer: { register: jest.fn(), emit: jest.fn() },
        ticksService: { unsubscribeFromTicksService: () => Promise.resolve() },
    }),
}));
jest.mock('../../../../../utils/bot-dialogs', () => ({
    showBotAlert: jest.fn(),
    showBotPrompt: jest.fn(),
}));

beforeEach(() => jest.resetAllMocks());

test('pauses the strategy and resumes it with the entered decimal', async () => {
    let respond;
    showBotPrompt.mockImplementation(() => new Promise(resolve => { respond = resolve; }));
    showBotAlert.mockResolvedValue(undefined);

    const result = Interpreter().run(
        'var stake = parseFloat(BinaryBotPrivateInput("Monto", "decimal")); alert(stake * 2);'
    );

    expect(showBotPrompt).toHaveBeenCalledWith('Monto', 'decimal', expect.any(AbortSignal));
    expect(showBotAlert).not.toHaveBeenCalled();
    respond('2.75');
    await result;
    expect(showBotAlert).toHaveBeenCalledWith(5.5, expect.any(AbortSignal));
});

test('preserves the cancellation result for text and legacy numeric blocks', async () => {
    showBotPrompt.mockResolvedValue(null);
    const result = await Interpreter().run(`
        var text = BinaryBotPrivateInput("Texto", "text");
        var number = parseFloat(BinaryBotPrivateInput("Número", "decimal"));
        var legacy = Number(BinaryBotPrivateInput("Número", "decimal"));
        text === null && isNaN(number) && legacy === 0;
    `);
    expect(result).toBe(true);
});

test('closing the session aborts pending input without executing the next instruction', async () => {
    showBotPrompt.mockImplementation((message, kind, signal) => new Promise(resolve => {
        signal.addEventListener('abort', () => resolve(null), { once: true });
    }));

    const bot = Interpreter();
    const result = bot.run('BinaryBotPrivateInput("Texto", "text"); alert("after stop");');
    await bot.terminateSession();
    await result;

    expect(showBotPrompt.mock.calls[0][2].aborted).toBe(true);
    expect(showBotAlert).not.toHaveBeenCalled();
});
