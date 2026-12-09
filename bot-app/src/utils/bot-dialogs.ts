import { requestEditor } from '../../public/assets/sim/js/bot-value-editor';
import '../../public/assets/sim/css/bot-value-editor.css';

function getPrintPosition() {
    try {
        return localStorage.getItem('tradelab-bot-alert-style') === 'top' ? 'top' : 'center';
    } catch {
        return 'center';
    }
}

export function showBotAlert(message: unknown, signal: AbortSignal) {
    return requestEditor({
        action: 'notice',
        variant: 'bot-result',
        title: 'Resultado del bot',
        message: message === undefined ? '' : String(message),
        position: getPrintPosition(),
        signal,
    });
}

export function showBotPrompt(message: unknown, kind: 'text' | 'decimal', signal: AbortSignal) {
    return requestEditor({ message: message === undefined ? '' : String(message), kind, signal });
}
