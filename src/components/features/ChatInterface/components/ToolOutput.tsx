import React from 'react';
import type { ToolExecution } from '../../../../types/llm.types';

export function ToolOutput({ execution }: { execution: ToolExecution }) {
    return (
        <>
            {execution.inputPreview && <>
                <div>Arguments</div>
                <pre style={{ maxHeight: 240, overflow: 'auto', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
                    {execution.inputPreview}
                </pre>
            </>}
            {execution.outputPreview && <>
                <div>Result preview</div>
                <pre style={{ maxHeight: 240, overflow: 'auto', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
                    {execution.outputPreview}
                </pre>
            </>}
        </>
    );
}
