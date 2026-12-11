// @ts-nocheck — vendored bot code with known upstream type gaps; see AGENTS.md
import { memo } from 'react';
import { ChartMode, DrawTools, Share, StudyLegend, ToolbarWidget, Views } from '@deriv-com/smartcharts-champion';
import { useDevice } from '@deriv-com/ui';

type TToolbarWidgetsProps = {
    updateChartType: (chart_type: string) => void;
    updateGranularity: (updateGranularity: number) => void;
    position?: string | null;
    isDesktop?: boolean;
};

// Únicos botones visibles encima de la gráfica: ChartMode (tipo de gráfica +
// intervalo) y DrawTools (herramienta de marcadores/dibujo). StudyLegend
// (indicadores), Views y Share se quitaron a propósito — no deben
// renderizarse ni en desktop ni en mobile.
const ToolbarWidgets = ({ updateChartType, updateGranularity, position }: TToolbarWidgetsProps) => {
    const { isMobile, isDesktop } = useDevice();
    const validPosition = position === 'top' || position === 'bottom' ? position : 'top';

    // COMPUTADOR: barra lateral original del Deriv Bot, en columna a la
    // izquierda de la gráfica — Chart types, Indicators, Templates,
    // Drawing tools y Download (íconos originales de la librería). Estilos
    // en chart.scss (bloque "SOLO COMPUTADOR"). Celular/tablet no cambia:
    // sigue usando el bloque de abajo, tal cual estaba.
    if (isDesktop) {
        return (
            <ToolbarWidget position={validPosition}>
                <ChartMode portalNodeId='modal_root' onChartType={updateChartType} onGranularity={updateGranularity} />
                <StudyLegend portalNodeId='modal_root' searchInputClassName='data-hj-whitelist' />
                <Views
                    portalNodeId='modal_root'
                    onChartType={updateChartType}
                    onGranularity={updateGranularity}
                    searchInputClassName='data-hj-whitelist'
                />
                <DrawTools portalNodeId='modal_root' />
                <Share portalNodeId='modal_root' />
            </ToolbarWidget>
        );
    }

    // CELULAR/TABLET: los 2 botones en columna (tipo de gráfica con la
    // etiqueta "1t" y debajo el lápiz de dibujo), iguales al Deriv de
    // referencia. Íconos originales de la librería. Estilos en chart.scss.
    return (
        <ToolbarWidget position={validPosition || (isMobile ? 'bottom' : null)}>
            <ChartMode portalNodeId='modal_root' onChartType={updateChartType} onGranularity={updateGranularity} />
            <DrawTools portalNodeId='modal_root' />
        </ToolbarWidget>
    );
};

export default memo(ToolbarWidgets);
