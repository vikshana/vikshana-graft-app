import { exploreLink } from './exploreLink';

it('replays the exact Prometheus query, datasource and absolute range', () => {
    const from = '2026-01-01T10:00:00Z';
    const url = exploreLink('query_prometheus', {
        datasourceUid: 'prom', expr: 'up{job="api"}', startTime: from, endTime: '2026-01-01T11:00:00Z', queryType: 'range',
    });
    const params = new URL(url!, 'http://localhost').searchParams;
    const pane = JSON.parse(params.get('panes')!).A;
    expect(pane).toMatchObject({ datasource: 'prom', range: { from: String(Date.parse(from)) },
        queries: [{ expr: 'up{job="api"}', datasource: { uid: 'prom', type: 'prometheus' }, range: true }] });
});

it('does not invent a time range for a Loki call', () => {
    expect(exploreLink('query_loki_logs', { datasourceUid: 'loki', logql: '{job="api"}' })).toBeUndefined();
});
