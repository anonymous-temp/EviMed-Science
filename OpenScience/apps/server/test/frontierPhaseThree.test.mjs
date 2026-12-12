import assert from 'node:assert/strict';
import { test } from 'node:test';
import { FrontierWeekly, frontierWeeklyMarkdown, frontierWeekWindow, latestFrontierWeek, frontierWeeklyRows } from '../src/frontierWeekly.mjs';
import { FRONTIER_ARRIVAL, frontierNoticeHref } from '@evimed/domain';
import { notificationSwitches } from '../src/notificationService.mjs';
import { FrontierComposer } from '../src/frontierComposer.mjs';
test('completed calendar week respects Monday due time, year boundary and DST', () => {
    const config = { timeZone: 'Asia/Shanghai', dailyTime: '07:30' };
    assert.equal(latestFrontierWeek(new Date('2026-09-27T23:29:00Z'), config), '2026-09-14');
    assert.equal(latestFrontierWeek(new Date('2026-09-27T23:30:00Z'), config), '2026-09-21');
    assert.equal(latestFrontierWeek(new Date('2027-01-04T00:00:00Z'), config), '2026-12-28');
    const dst = frontierWeekWindow('2026-03-02', 'America/New_York');
    assert.equal(dst.end - dst.start, 167 * 3600000);
    assert.throws(() => frontierWeekWindow('2026-09-22', 'Asia/Shanghai'));
});
test('one event appears once, preferring primary verified material', () => {
    const rows = [{ id: '1', event_id: '1', primary: false, score_total: 99 }, { id: '2', event_id: '1', primary: true, score_total: 60 }, { id: '3', event_id: null }];
    assert.deepEqual(frontierWeeklyRows(rows).map(x => x.id), ['2', '3']);
});
test('the first weekly preview ends now and is excluded from publication readers', async () => {
    const now = new Date('2026-11-20T12:00:00Z');
    const source = { id: '1', public_id: 'fi_verified', title_raw: 'Verified news', title_zh: '已核验的动态', summary_zh: '带有原文的前沿动态。',
        lane: 'evidence', selected: true, safety_alert: false, visible_at: new Date('2026-11-20T11:00:00Z'), canonical_url: 'https://example.org/study',
        primary_source_id: 'journal', source_name: 'A journal', current_source_type: 'journal' };
    let archived = false;
    let composeReads = 0;
    const weekly = new FrontierWeekly({ now: () => now, database: { async query(sql, values) {
        if (sql.includes('FROM evimed_frontier.items')) {
            composeReads += 1;
            assert.match(sql, /i\.visible_at < \$2/);
            assert.match(sql, /i\.verification IN \('passed','repaired'\)/);
            assert.deepEqual(values, [new Date('2026-11-15T16:00:00Z'), now]);
            return { rows: [source] };
        }
        assert.match(sql, /^SELECT .*evimed_frontier\.weeklies/s);
        return { rows: archived ? [{ week_start: '2026-11-09', generated_at: now, items: 1 }] : [] };
    } } });
    weekly.ready = async () => {};
    const options = { includePreview: true };
    assert.deepEqual(await weekly.list(), []);
    assert.equal(await weekly.read('2026-11-16'), null);
    assert.equal(await weekly.read('2026-11-09', options), null);
    assert.deepEqual(await weekly.list(30, options), [{ weekStart: '2026-11-16', weekEnd: '2026-11-20', title: source.title_zh,
        itemCount: 1, generatedAt: null, preview: true }]);
    const detail = await weekly.read('2026-11-16', options);
    assert.equal(detail?.windowEnd, now.toISOString());
    assert.equal(detail?.lead.itemId, source.public_id);
    assert.match(frontierWeeklyMarkdown({ ...detail, timeZone: weekly.timeZone, window: { start: new Date(detail.windowStart), end: now },
        lead: null, sections: [], safety: [] }), /周报预览 · 2026年11月16日—2026年11月20日/);
    archived = true;
    assert.equal((await weekly.list(30, options))[0]?.weekStart, '2026-11-09');
    assert.equal(composeReads, 2);
});
test('optional frontier switches inherit legacy opt-out but remain independent', () => {
    assert.equal(notificationSwitches({ frontier: false }).frontierWeekly, false);
    assert.equal(notificationSwitches({ frontier: false }).frontierSafety, false);
    assert.equal(notificationSwitches({ frontier: false, frontierSafety: true }).frontierSafety, true);
});
test('closed notice targets route daily, weekly and safety to the frontier', () => {
    assert.equal(frontierNoticeHref({ type: 'digest', id: 'frontier-weekly:2026-09-21' }), '/app/frontier?view=weekly&week=2026-09-21&from=push');
    assert.equal(frontierNoticeHref({ type: 'system', id: 'frontier-safety:fi_123' }), '/app/frontier?item=fi_123&from=push');
    assert.equal(frontierNoticeHref({ type: 'digest', id: 'frontier-weekly:2026-02-31' }), null);
    assert.equal(frontierNoticeHref({ type: 'system', id: 'frontier-safety:../../private' }), null);
});
test('G12: every link a notification carries to the frontier page ends in the one arrival marker the tracking reads; a zone card has none', () => {
    const marker = `${FRONTIER_ARRIVAL.param}=${FRONTIER_ARRIVAL.push}`;
    assert.equal(marker, 'from=push');
    assert.equal(frontierNoticeHref({ type: 'digest', id: 'frontier-daily:2026-09-23' }), `/app/frontier?view=daily&day=2026-09-23&${marker}`);
    assert.equal(frontierNoticeHref({ type: 'digest', id: 'frontier-weekly:2026-09-21' }), `/app/frontier?view=weekly&week=2026-09-21&${marker}`);
    assert.equal(frontierNoticeHref({ type: 'system', id: 'frontier-safety:fi_123' }), `/app/frontier?item=fi_123&${marker}`);
    assert.equal(frontierNoticeHref({ type: 'system', id: 'frontier-zone:ez_1:ec_1' }), '/app/frontier/zones/ez_1/evidence/ec_1', 'a zone card is not a frontier item page');
});
test('new loops share maintenance admission, isolate failures and expose outcomes', async () => {
    const calls = [];
    let allowed = true;
    const composer = new FrontierComposer({ canRun: () => allowed, weekly: { runDue: async () => { calls.push('weekly'); throw new Error('failed'); } }, notifications: { queueWeekly: async () => calls.push('queue'), scanSafety: async () => calls.push('safety'), deliverDue: async () => calls.push('deliver') } });
    await assert.rejects(composer.tick());
    assert.deepEqual(new Set(calls), new Set(['weekly', 'queue', 'safety', 'deliver']));
    allowed = false;
    calls.length = 0;
    await composer.tick();
    assert.equal(calls.length, 0);
});
