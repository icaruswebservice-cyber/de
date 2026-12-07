import { showBotAlert } from '../../../../../utils/bot-dialogs';
import { requestAlert, requestRuntimeInput, shouldUseMobileDialog } from '../../../../../utils/tl-window';
import TradeEngine from '../trade';
import getBotInterface from './BotInterface';
import getTicksInterface from './TicksInterface';
import getToolsInterface from './ToolsInterface';

const sleep = (observer, arg = 1) => {
    return new Promise(
        r =>
            // eslint-disable-next-line no-promise-executor-return
            setTimeout(() => {
                r();
                setTimeout(() => observer.emit('CONTINUE'), 0);
            }, arg * 1000),
        () => {}
    );
};

const Interface = $scope => {
    const tradeEngine = new TradeEngine($scope);
    const { observer } = $scope;
    const getInterface = () => {
        return {
            ...getBotInterface(tradeEngine),
            ...getToolsInterface(tradeEngine),
            getTicksInterface: getTicksInterface(tradeEngine),
            watch: (...args) => tradeEngine.watch(...args),
            sleep: (...args) => sleep(observer, ...args),
            // Ninguna de estas funciones usa ventanas nativas del navegador.
            // Móvil: cuadro de resultado configurable (Notificaciones > "Resultado del bot").
            // Escritorio (o móvil con ventanas personalizadas desactivadas): barra de
            // edición integrada en el Bot Builder, sin ventana emergente. La estrategia
            // queda en pausa hasta pulsar Aceptar (el intérprete las trata como async).
            alert: message => (shouldUseMobileDialog() ? showBotAlert(message) : requestAlert(message, 'runtime')),
            // Compatibilidad con código generado antes (window.prompt / prompt).
            prompt: message => requestRuntimeInput(message, 'TEXT'),
            // Bloque "Request an input" (text_prompt_ext.js).
            requestInput: (message, type) => requestRuntimeInput(message, type === 'NUMBER' ? 'NUMBER' : 'TEXT'),
            console: {
                log(...args) {
                    // eslint-disable-next-line no-console
                    console.log(new Date().toLocaleTimeString(), ...args);
                },
            },
        };
    };
    return { tradeEngine, observer, getInterface };
};

export default Interface;
