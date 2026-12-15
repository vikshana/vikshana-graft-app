function exploreTime(value: unknown): string | undefined {
    if (typeof value !== 'string' || value.length === 0) {
        return;
    }
    if (/^now(?:-\d+[smhdwMy])?$/.test(value) || /^\d{13}$/.test(value)) {
        return value;
    }
    if (/^-\d+[smhdwMy]$/.test(value)) {
        return `now${value}`;
    }
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? String(parsed) : undefined;
}

export function exploreLink(name: string, args: Record<string, unknown>, appSubUrl = ''): string | undefined {
    const type = name === 'query_prometheus' ? 'prometheus' : name === 'query_loki_logs' ? 'loki' : undefined;
    if (!type || typeof args.datasourceUid !== 'string' || !args.datasourceUid) {
        return;
    }
    const prometheus = type === 'prometheus';
    const expr = prometheus ? args.expr : args.logql;
    const from = exploreTime(prometheus ? args.startTime : args.startRfc3339);
    const instant = args.queryType === 'instant';
    const to = instant ? from : exploreTime(prometheus ? args.endTime : args.endRfc3339);
    if (typeof expr !== 'string' || !expr || !from || !to) {
        return;
    }
    const uid = args.datasourceUid;
    const query = {
        refId: 'A', datasource: { uid, type }, expr,
        ...(prometheus ? { instant, range: !instant } : { queryType: instant ? 'instant' : 'range' }),
    };
    const panes = JSON.stringify({ A: { datasource: uid, queries: [query], range: { from, to } } });
    return `${appSubUrl}/explore?${new URLSearchParams({ schemaVersion: '1', panes })}`;
}
