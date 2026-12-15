import React from 'react';
import { config } from '@grafana/runtime';
import type { ToolExecution } from '../../../../types/llm.types';

export function ToolOutput({ execution }: { execution: ToolExecution }) {
    return (
        <>
            {execution.explorePath && (
                <a href={`${config.appSubUrl}${execution.explorePath}`} target="_blank" rel="noreferrer">Open in Explore</a>
            )}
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
