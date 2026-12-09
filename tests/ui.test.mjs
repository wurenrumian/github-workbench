/**
 * ui.test.mjs — 渲染层的冒烟测试。
 *
 * 把 ui.js 挂到 jsdom 里，依次灌入每种数据源，确认：
 *   1. 不抛异常（覆盖最容易被写错的那批 DOM 代码）；
 *   2. 渲染出的节点数量/文案符合预期；
 *   3. 用户可控文本走的是 textContent（不会被当成 HTML 执行）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { JSDOM } from 'jsdom';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');

let failures = 0;
function check(name, fn) {
  try {
    fn();
    console.log(`  ok  ${name}`);
  } catch (err) {
    failures++;
    console.log(`  FAIL ${name}\n       ${err.message}`);
  }
}
function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}

const dom = new JSDOM('<!doctype html><html><body></body></html>', {
  runScripts: 'outside-only',
  url: 'https://github.com/'
});
const { window } = dom;
for (const f of ['util.js', 'store.js', 'parse.js']) {
  window.eval(fs.readFileSync(path.join(root, 'src/core', f), 'utf8'));
}
window.eval(fs.readFileSync(path.join(root, 'src/content/icons.js'), 'utf8'));
window.eval(fs.readFileSync(path.join(root, 'src/content/ui.js'), 'utf8'));

const { document } = window;
const GHW = window.GHW;

const settings = {
  enabled: true,
  keepChrome: false,
  refreshMinutes: 10,
  listLimit: 8,
  repoCount: 4,
  starredCount: 2,
  panels: {
    contributions: true,
    notifications: true,
    issues: true,
    review: true,
    opened: true,
    starred: true,
    repos: true,
    pinned: true
  }
};

const calls = [];
calls.picks = [];
const app = GHW.ui.create({
  login: 'octocat',
  settings,
  onRefresh: () => calls.push('refresh'),
  onRetry: (n) => calls.push('retry:' + n),
  onLoadTab: (n) => calls.push('load:' + n),
  onClearNotifications: () => calls.push('clear'),
  onArchiveNotification: (id) => calls.push('archive:' + id),
  onSavePicks: (picks) => (calls.picks = picks)
});
document.body.appendChild(app.el);

const q = (sel) => document.querySelectorAll(sel);

console.log('\n[骨架]');
check('渲染出根容器', () => assert(document.querySelector('#ghw-root-inner'), '没有根节点'));
check('8 个面板都建好了', () => assert(q('.ghw-panel').length === 8, `实际 ${q('.ghw-panel').length}`));
check('面板初始都是骨架屏', () => assert(q('.ghw-skel').length > 0, '没有骨架'));
check('快捷入口有 7 个', () => assert(q('.ghw-quick-link').length === 7, `实际 ${q('.ghw-quick-link').length}`));
check('Issues 面板有 2 个 tab', () => assert(q('[data-panel="issues"] .ghw-tab').length === 2, 'tab 数量不对'));
check('默认激活「指派给我」', () =>
  assert(document.querySelector('[data-panel="issues"] .ghw-tab.is-active').dataset.tab === 'assigned', '默认 tab 不对'));

console.log('\n[贡献日历]');
{
  const doc = new window.DOMParser().parseFromString(
    fs.readFileSync(path.join(__dirname, 'fixtures/contributions.html'), 'utf8'),
    'text/html'
  );
  const summary = GHW.parse.summarizeContributions(GHW.parse.parseContributions(doc));
  check('apply 不抛异常', () => app.apply('contributions', { data: summary }));
  check('渲染出 365 个每日贡献格子', () => {
    assert(q('[data-panel="contributions"] .ghw-heat-cell:not(.is-pad)').length === 365, `实际 ${q('[data-panel="contributions"] .ghw-heat-cell:not(.is-pad)').length}`);
  });
  check('月份标签不超过 13 个', () => assert(q('.ghw-heat-month').length <= 13, `实际 ${q('.ghw-heat-month').length}`));
  check('有 5 个统计块', () => assert(q('.ghw-stat').length === 5, `实际 ${q('.ghw-stat').length}`));
  check('横向热力图有无障碍标签和键盘焦点', () => {
    const chart = document.querySelector('.ghw-heat-frame');
    assert(chart.getAttribute('role') === 'img', '缺少 role=img');
    assert(chart.getAttribute('tabindex') === '0', '滚动区域不能键盘聚焦');
    assert(/贡献热力图/.test(chart.getAttribute('aria-label') || ''), '缺少无障碍说明');
  });
  check('格子上带日期和贡献次数', () => {
    const cell = document.querySelector('.ghw-heat-cell[data-level="1"]');
    assert(/^\d{4}-\d{2}-\d{2}$/.test(cell.dataset.date), 'data-date 缺失');
    assert(/^\d+$/.test(cell.dataset.count), 'data-count 缺失');
    assert(!cell.hasAttribute('title'), '还有原生 title，会和悬浮提示重复');
  });
  const hoverCell = document.querySelector('.ghw-heat-cell[data-level="1"]');
  check('刚悬浮时不立刻弹提示', () => {
    hoverCell.dispatchEvent(new window.MouseEvent('mouseover', { bubbles: true }));
    assert(!document.querySelector('.ghw-heat-tip'), '提示没有延迟就出现了');
  });
  // 提示是 hover 约 1 秒后才出现，等计时到点再断言
  await new Promise((r) => setTimeout(r, 1150));
  check('停留约 1 秒后显示日期和贡献次数', () => {
    const tip = document.querySelector('.ghw-heat-tip.is-on');
    assert(tip, '没有悬浮提示');
    assert(/次贡献|没有贡献/.test(tip.textContent), `缺少次数：${tip.textContent}`);
    assert(/\d{4}年\d{1,2}月\d{1,2}日/.test(tip.textContent), `缺少日期：${tip.textContent}`);
  });
  check('移开格子后悬浮提示收起', () => {
    document.body.dispatchEvent(new window.MouseEvent('mouseover', { bubbles: true }));
    assert(!document.querySelector('.ghw-heat-tip'), '提示没收起');
  });
}

console.log('\n[身份信息 / 置顶]');
{
  app.apply('profile', {
    data: {
      meta: {
        name: 'The Octocat',
        bio: 'hi',
        followers: '16k',
        following: '9',
        location: 'Hangzhou',
        avatar: 'https://avatars.githubusercontent.com/u/583231?v=4',
        achievements: 3
      },
      pinned: [
        { fullName: 'octocat/Hello-World', href: '/octocat/Hello-World', description: 'demo', language: 'Ruby', languageColor: '#701516', stars: '2k' }
      ]
    }
  });
  check('昵称写进 hero', () => assert(document.querySelector('.ghw-name').textContent === 'The Octocat', document.querySelector('.ghw-name').textContent));
  check('bio 显示出来', () => assert(!document.querySelector('.ghw-bio').classList.contains('is-hidden'), 'bio 还藏着'));
  check('粉丝数进了 chip', () => assert(document.querySelector('.ghw-chips').textContent.includes('16k'), '没有粉丝数'));
  check('地点进了 chip', () => assert(document.querySelector('.ghw-chips').textContent.includes('Hangzhou'), '没有地点'));
  check('头像 / 昵称都指向个人主页', () => {
    assert(document.querySelector('.ghw-avatar-link').getAttribute('href') === 'https://github.com/octocat', 'avatar href');
    assert(document.querySelector('.ghw-name-link').getAttribute('href') === 'https://github.com/octocat', 'name href');
    assert(
      document.querySelector('.ghw-avatar').getAttribute('src') === 'https://avatars.githubusercontent.com/u/583231?v=4',
      'avatar src'
    );
  });
  check('关注者 / 正在关注 / 成就都是链接', () => {
    const chips = [...document.querySelectorAll('.ghw-chips a.ghw-chip-link')].map((a) => a.getAttribute('href'));
    assert(chips.some((h) => /tab=followers$/.test(h)), chips.join(','));
    assert(chips.some((h) => /tab=following$/.test(h)), chips.join(','));
    assert(chips.some((h) => /tab=achievements$/.test(h)), chips.join(','));
    assert(document.querySelector('.ghw-chips').textContent.includes('3 项成就'), '没有成就数');
  });
  check('置顶仓库渲染成卡片', () => assert(q('[data-panel="pinned"] .ghw-repo').length === 1, '置顶卡片数量不对'));
}

console.log('\n[Issues 双 tab]');
{
  const assigned = [
    { type: 'issue', owner: 'a', repo: 'b', number: 1, title: '指派的', href: '/a/b/issues/1', repoFullName: 'a/b', updated: '2026-11-20T10:00:00Z', state: 'open', labels: ['bug'] },
    { type: 'issue', owner: 'a', repo: 'b', number: 2, title: '第二条', href: '/a/b/issues/2', repoFullName: 'a/b', updated: '2026-11-19T10:00:00Z', state: 'open', labels: [] }
  ];
  const created = [
    { type: 'issue', owner: 'm', repo: 'n', number: 3, title: '我创建的', href: '/m/n/issues/3', repoFullName: 'm/n', updated: null, state: 'open', labels: [] }
  ];

  check('assign 数据不抛异常', () => app.apply('assigned', { data: assigned }));
  check('created 数据不抛异常', () => app.apply('created', { data: created }));

  const tabs = document.querySelectorAll('[data-panel="issues"] .ghw-tab');
  check('tab 上显示各自数量', () =>
    assert(tabs[0].textContent.includes('2') && tabs[1].textContent.includes('1'), `实际: ${tabs[0].textContent} / ${tabs[1].textContent}`));
  check('面板头显示总数 3', () =>
    assert(document.querySelector('[data-panel="issues"] .ghw-count').textContent === '3', '总数不对'));
  check('当前只显示 assigned 的内容', () => {
    assert(document.querySelectorAll('[data-panel="issues"] .ghw-tab-pane.is-active .ghw-row').length === 2, '激活 pane 行数不对');
    assert(document.querySelectorAll('[data-panel="issues"] .ghw-tab-pane:not(.is-active) .ghw-row').length === 1, '另一个 pane 行数不对');
  });

  check('点击「我创建的」切换 tab', () => {
    tabs[1].click();
    const active = document.querySelector('[data-panel="issues"] .ghw-tab-pane.is-active');
    assert(active.querySelector('.ghw-row-title-text').textContent.includes('我创建的'), '切换后内容不对');
  });
  check('切换后「全部」链接跟着变', () =>
    assert(/author%3A%40me/.test(document.querySelector('[data-panel="issues"] .ghw-panel-more').getAttribute('href')), '链接没跟着切'));
  tabs[0].click();

  check('空列表走空状态', () => {
    app.apply('review', { data: [] });
    assert(document.querySelector('[data-panel="review"] .ghw-empty'), '没有空状态');
  });
}

console.log('\n[通知面板]');
{
  const panel = document.querySelector('[data-panel="notifications"]');
  check('有 3 个 tab', () => assert(panel.querySelectorAll('.ghw-tab').length === 3, 'tab 数量不对'));
  check('默认激活收件箱', () =>
    assert(panel.querySelector('.ghw-tab.is-active').dataset.tab === 'notifications', '默认 tab 不对'));

  app.apply('notifications', {
    data: [
      {
        id: 'NT_1',
        type: 'pr',
        state: 'open',
        title: '修正时区换算',
        href: '/a/b/pull/1',
        repo: 'a/b',
        repoFullName: 'a/b',
        number: 1,
        unread: true,
        reason: 'review requested',
        reasonText: '等你评审',
        updated: '2026-11-22T08:10:00Z'
      },
      {
        id: 'NT_2',
        type: 'issue',
        state: 'open',
        title: '白屏问题',
        href: '/a/b/issues/2',
        repo: 'a/b',
        repoFullName: 'a/b',
        number: 2,
        unread: false,
        reason: 'mention',
        reasonText: '提到了你',
        updated: '2026-11-21T09:00:00Z'
      }
    ]
  });

  check('渲染出 2 行', () => assert(panel.querySelectorAll('.ghw-tab-pane.is-active .ghw-row').length === 2, '行数不对'));
  check('未读行有蓝点，已读没有', () => {
    const rows = panel.querySelectorAll('.ghw-tab-pane.is-active .ghw-row');
    assert(rows[0].classList.contains('is-unread'), '未读 class 缺失');
    assert(rows[0].querySelector('.ghw-notif-dot.is-on'), '未读蓝点缺失');
    assert(rows[1].classList.contains('is-read'), '已读 class 缺失');
    assert(!rows[1].querySelector('.ghw-notif-dot.is-on'), '已读不该有蓝点');
  });
  check('原因和时间都在页脚', () => {
    const foot = panel.querySelector('.ghw-row-foot');
    assert(foot.textContent.includes('等你评审'), foot.textContent);
    assert(/\d+ 天前/.test(foot.textContent), foot.textContent);
  });
  check('面板头显示未读数 1', () =>
    assert(panel.querySelector('.ghw-count').textContent === '1', '未读计数不对'));
  check('tab 上显示条数', () => {
    const tabs = panel.querySelectorAll('.ghw-tab');
    assert(tabs[0].textContent.includes('2'), tabs[0].textContent);
  });

  check('点「已保存」按需加载', () => {
    panel.querySelectorAll('.ghw-tab')[1].click();
    assert(calls.includes('load:savedNotifications'), calls.join(','));
  });
  check('切换后「全部」链接跟着变', () =>
    assert(/query=is%3Asaved/.test(panel.querySelector('.ghw-panel-more').getAttribute('href')), '链接没跟着切'));

  app.apply('savedNotifications', {
    data: [
      {
        type: 'issue',
        state: 'closed',
        title: '保存的 issue',
        href: '/a/b/issues/3',
        repo: 'a/b',
        repoFullName: 'a/b',
        number: 3,
        unread: false,
        reason: 'manual',
        reasonText: '你订阅了',
        updated: '2026-11-20T09:00:00Z'
      }
    ]
  });
  check('已保存 tab 渲染自己的数据', () =>
    assert(panel.querySelector('.ghw-tab-pane.is-active .ghw-row-title-text').textContent === '保存的 issue', '内容不对'));

  check('回到收件箱后显示「清空」', () => {
    panel.querySelectorAll('.ghw-tab')[0].click();
    const btn = panel.querySelector('.ghw-link-btn');
    assert(btn && !btn.classList.contains('is-hidden'), '清空按钮没显示');
    assert(btn.textContent === '清空', `按钮文案是 ${btn.textContent}`);
  });
  check('第一次点「清空」直接触发，不再二次确认', () => {
    const btn = panel.querySelector('.ghw-link-btn');
    const before = calls.filter((c) => c === 'clear').length;
    btn.click();
    assert(calls.filter((c) => c === 'clear').length === before + 1, calls.join(','));
    assert(btn.textContent === '清空中…', `按钮文案是 ${btn.textContent}`);
    assert(btn.disabled, '清空中按钮应禁用');
  });
  check('清空成功后列表归零、按钮收起', () => {
    app.notificationsCleared({ cleared: 2 });
    const inbox = panel.querySelectorAll('.ghw-tab-pane')[0];
    assert(inbox.querySelector('.ghw-empty'), '没有空状态');
    assert(/收件箱已清空/.test(inbox.textContent), inbox.textContent);
    assert(panel.querySelectorAll('.ghw-tab')[0].textContent.includes('0'), 'tab 计数没归零');
    assert(panel.querySelector('.ghw-link-btn').classList.contains('is-hidden'), '清空按钮还露着');
  });
  check('清空失败后可以重试', () => {
    app.apply('notifications', {
      data: [
        {
          id: 'NT_9',
          type: 'issue',
          state: 'open',
          title: '失败后重试',
          href: '/a/b/issues/9',
          repo: 'a/b',
          repoFullName: 'a/b',
          number: 9,
          unread: true,
          reason: 'mention',
          reasonText: '提到了你',
          updated: '2026-11-20T09:00:00Z'
        }
      ]
    });
    panel.querySelectorAll('.ghw-tab')[0].click();
    const btn = panel.querySelector('.ghw-link-btn');
    btn.click();
    app.notificationsClearFailed(new Error('boom'));
    assert(btn.textContent === '重试清空', `按钮文案是 ${btn.textContent}`);
    assert(!btn.disabled, '按钮还禁用着');
    assert(!btn.classList.contains('is-hidden'), '按钮被藏起来了');
  });

  check('点收件箱里的链接会自动归档并原地移除', () => {
    const inbox = panel.querySelectorAll('.ghw-tab-pane')[0];
    const row = inbox.querySelector('.ghw-row');
    assert(row.getAttribute('data-notif-id') === 'NT_9', `行上的 id 是 ${row.getAttribute('data-notif-id')}`);
    row.dispatchEvent(new window.MouseEvent('click', { bubbles: true, cancelable: true, button: 0 }));
    assert(calls.includes('archive:NT_9'), calls.join(','));
    assert(!inbox.querySelector('.ghw-row'), '点击后该行还在');
    assert(inbox.querySelector('.ghw-empty'), '移除唯一一条后没有空状态');
    assert(panel.querySelectorAll('.ghw-tab')[0].textContent.includes('0'), 'tab 计数没减');
  });
  check('归档失败后把该行放回去', () => {
    app.apply('notifications', {
      data: [
        {
          id: 'NT_10',
          type: 'issue',
          state: 'open',
          title: '归档失败',
          href: '/a/b/issues/10',
          repo: 'a/b',
          repoFullName: 'a/b',
          number: 10,
          unread: true,
          reason: 'mention',
          reasonText: '提到了你',
          updated: '2026-11-20T09:00:00Z'
        }
      ]
    });
    const inbox = panel.querySelectorAll('.ghw-tab-pane')[0];
    inbox.querySelector('.ghw-row').dispatchEvent(
      new window.MouseEvent('click', { bubbles: true, cancelable: true, button: 0 })
    );
    assert(!inbox.querySelector('.ghw-row'), '点击后该行还在');
    app.notificationArchiveFailed('NT_10');
    assert(inbox.querySelector('.ghw-row'), '失败后没有放回该行');
    assert(inbox.querySelector('.ghw-row').getAttribute('data-notif-id') === 'NT_10', '放回的条目不对');
  });

  check('空收件箱走空状态', () => {
    app.apply('notifications', { data: [] });
    const inbox = panel.querySelectorAll('.ghw-tab-pane')[0];
    assert(inbox.querySelector('.ghw-empty'), '没有空状态');
  });
}

console.log('\n[仓库 / 关注的项目]');
{
  const repos = Array.from({ length: 6 }, (_, i) => ({
    fullName: `o/r${i}`,
    href: `/o/r${i}`,
    description: 'desc',
    language: 'Go',
    languageColor: '#00ADD8',
    stars: '12',
    forks: '3',
    updated: '2026-11-01T00:00:00Z',
    visibility: i % 2 ? 'Private' : 'Public'
  }));
  app.apply('repos', { data: repos });
  check('repoCount=4 时只渲染 4 个', () => assert(q('[data-panel="repos"] .ghw-repo').length === 4, `实际 ${q('[data-panel="repos"] .ghw-repo').length}`));
  check('私有仓库有徽章', () => assert(q('[data-panel="repos"] .ghw-badge').length === 2, '私有徽章数量不对'));
  check('卡片带 star / fork 图标', () => {
    const card = document.querySelector('[data-panel="repos"] .ghw-repo');
    const stats = card.querySelectorAll('.ghw-repo-stat');
    assert(stats.length === 2, `实际 ${stats.length} 个 stat`);
    assert(card.querySelectorAll('.ghw-repo-stat svg').length === 2, '图标缺失');
  });

  app.apply('starred', { data: repos });
  check('关注的项目受 starredCount 限制', () =>
    assert(q('[data-panel="starred"] .ghw-repo').length === 2, `实际 ${q('[data-panel="starred"] .ghw-repo').length}`));

  check('点「编辑」进入挑选模式', () => {
    document.querySelector('[data-panel="starred"] .ghw-link-btn').click();
    assert(q('[data-panel="starred"] .ghw-pick').length === 6, `选项数 ${q('[data-panel="starred"] .ghw-pick').length}`);
  });
  check('默认勾选当前显示的那几个', () =>
    assert(q('[data-panel="starred"] .ghw-pick input:checked').length === 2, '默认勾选数不对'));
  check('挑选后保存回调', () => {
    const boxes = [...q('[data-panel="starred"] .ghw-pick input')];
    boxes.forEach((b) => {
      if (b.checked && b.value !== 'o/r4') b.click();
    });
    const target = boxes.find((b) => b.value === 'o/r4');
    if (!target.checked) target.click();
    document.querySelector('[data-panel="starred"] .ghw-picker-foot .is-primary').click();
    assert(JSON.stringify(calls.picks) === JSON.stringify(['o/r4']), `回调收到 ${JSON.stringify(calls.picks)}`);
  });
  check('保存后只显示挑中的那个', () =>
    assert(q('[data-panel="starred"] .ghw-repo').length === 1, '筛选没生效'));
}

console.log('\n[Issue 行的信息量]');
{
  app.apply('created', {
    data: [
      {
        type: 'issue',
        owner: 'a',
        repo: 'b',
        number: 7,
        title: '信息更全的一行',
        href: '/a/b/issues/7',
        repoFullName: 'a/b',
        updated: null,
        openedText: '2 days ago',
        state: 'open',
        labels: [],
        author: 'someone',
        comments: 12,
        excerpt: '这里是正文摘要，应该显示在标题下面'
      }
    ]
  });
  document.querySelectorAll('[data-panel="issues"] .ghw-tab')[1].click();
  const row = document.querySelector('[data-panel="issues"] .ghw-tab-pane.is-active .ghw-row');
  check('仓库名单独一行', () =>
    assert(row.querySelector('.ghw-row-repo').textContent === 'a/b', row.querySelector('.ghw-row-repo').textContent));
  check('显示作者', () => assert(/someone/.test(row.querySelector('.ghw-row-foot').textContent), row.textContent));
  check('评论数带图标的显示', () => {
    const comment = row.querySelector('.ghw-foot-item--icon');
    assert(comment && comment.textContent.trim() === '12', row.textContent);
    assert(comment.querySelector('svg'), '没有评论图标');
  });
  check('英文相对时间转成中文', () => assert(/2 天前/.test(row.textContent), row.textContent));
  check('显示编号', () => assert(/#7/.test(row.textContent), row.textContent));
  check('显示正文摘要', () => assert(row.querySelector('.ghw-row-excerpt'), '没有摘要'));
}

console.log('\n[关注的项目 · 手动添加]');
{
  app.apply('starred', {
    data: [
      { fullName: 'o/r0', href: '/o/r0', description: '', language: 'Go', languageColor: null, stars: '1', updated: null, visibility: '' },
      { fullName: 'o/r1', href: '/o/r1', description: '', language: 'Go', languageColor: null, stars: '1', updated: null, visibility: '' }
    ]
  });
  document.querySelector('[data-panel="starred"] .ghw-link-btn').click();
  const input = document.querySelector('[data-panel="starred"] .ghw-pick-input');
  check('输入框存在', () => assert(!!input, '没有输入框'));
  check('添加任意仓库', () => {
    input.value = 'https://github.com/foo/bar/';
    input.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    const names = [...document.querySelectorAll('[data-panel="starred"] .ghw-pick-name')].map((n) => n.textContent);
    assert(names.includes('foo/bar'), names.join(','));
    assert(!!document.querySelector('[data-panel="starred"] .ghw-pick-tag'), '没有「手动」标记');
  });
  check('非法输入会被拒绝', () => {
    const before = document.querySelectorAll('[data-panel="starred"] .ghw-pick').length;
    input.value = 'not a repo';
    input.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    assert(document.querySelectorAll('[data-panel="starred"] .ghw-pick').length === before, '非法输入被加进去了');
    assert(input.classList.contains('is-bad'), '没有错误态');
  });
  document.querySelector('[data-panel="starred"] .ghw-picker-foot .is-primary').click();

  check('手动添加的仓库即使没拉到元信息也显示出来', () => {
    const cards = [...document.querySelectorAll('[data-panel="starred"] .ghw-repo')];
    const bar = cards.find((c) => c.textContent.includes('foo/bar'));
    assert(!!bar, cards.map((c) => c.textContent).join(' | '));
    assert(/正在读取/.test(bar.textContent), bar.textContent);
  });
  check('mergeStarredMeta 补上元信息和 topics', () => {
    app.mergeStarredMeta({
      fullName: 'foo/bar',
      owner: 'foo',
      name: 'bar',
      href: '/foo/bar',
      description: '示例仓库',
      language: 'Rust',
      languageColor: '#dea584',
      stars: '8',
      forks: '2',
      topics: ['cli', 'rust'],
      starredAt: null,
      updated: null,
      visibility: ''
    });
    const bar = [...document.querySelectorAll('[data-panel="starred"] .ghw-repo')].find((c) => c.textContent.includes('foo/bar'));
    assert(/示例仓库/.test(bar.textContent), bar.textContent);
    assert(bar.querySelectorAll('.ghw-topic').length === 2, 'topic 数量不对');
    assert(bar.querySelectorAll('.ghw-repo-stat').length === 2, 'stat 数量不对');
  });
}

console.log('\n[关注的项目 · 拖拽排序]');
{
  const s = JSON.parse(JSON.stringify(settings));
  s.starredPicks = ['d/a', 'd/b', 'd/c'];
  const saved = [];
  const dragApp = GHW.ui.create({
    login: 'octocat',
    settings: s,
    onRefresh: () => {},
    onRetry: () => {},
    onSavePicks: (picks) => saved.push(picks)
  });
  document.body.appendChild(dragApp.el);
  dragApp.apply('starred', {
    data: [
      { fullName: 'd/a', href: '/d/a', description: '', language: 'Go', languageColor: null, stars: '1', updated: null, visibility: '' },
      { fullName: 'd/b', href: '/d/b', description: '', language: 'Go', languageColor: null, stars: '1', updated: null, visibility: '' },
      { fullName: 'd/c', href: '/d/c', description: '', language: 'Go', languageColor: null, stars: '1', updated: null, visibility: '' }
    ]
  });

  const cards = [...dragApp.el.querySelectorAll('[data-panel="starred"] .ghw-repo')];
  check('卡片可拖动且带仓库名', () => {
    assert(cards.length === 3, `实际 ${cards.length} 张`);
    assert(cards.every((c) => c.draggable), 'draggable 没打开');
    assert(cards.every((c) => c.getAttribute('data-repo')), '缺少 data-repo');
  });
  check('拖到末尾后顺序被保存', () => {
    const grid = cards[0].parentElement;
    cards[0].dispatchEvent(new window.Event('dragstart', { bubbles: true }));
    grid.insertBefore(cards[0], cards[2].nextSibling);
    cards[0].dispatchEvent(new window.Event('dragend', { bubbles: true }));
    assert(saved.length === 1, '没有触发 onSavePicks');
    assert(saved[0].join(',') === 'd/b,d/c,d/a', `保存的顺序是 ${saved[0].join(',')}`);
    assert(s.starredPicks.join(',') === 'd/b,d/c,d/a', `settings 里是 ${s.starredPicks.join(',')}`);
  });
  dragApp.el.remove();
}

console.log('\n[面板顺序]');
{
  const s2 = JSON.parse(JSON.stringify(settings));
  s2.layout = {
    feature: ['contributions'],
    main: ['pinned', 'starred'],
    side: ['notifications', 'opened'],
    third: ['repos', 'review', 'issues']
  };
  const app2 = GHW.ui.create({
    login: 'octocat',
    settings: s2,
    onRefresh: () => {},
    onRetry: () => {},
    onSavePicks: () => {}
  });
  document.body.appendChild(app2.el);
  const featureOrder = [...app2.el.querySelectorAll('.ghw-col-feature > .ghw-panel')].map((p) => p.dataset.panel);
  const mainOrder = [...app2.el.querySelectorAll('.ghw-col-main > .ghw-panel')].map((p) => p.dataset.panel);
  const sideOrder = [...app2.el.querySelectorAll('.ghw-col-side > .ghw-panel')].map((p) => p.dataset.panel);
  const thirdOrder = [...app2.el.querySelectorAll('.ghw-col-third > .ghw-panel')].map((p) => p.dataset.panel);
  check('跨两列区按保存的顺序渲染', () =>
    assert(featureOrder.join(',') === 'contributions', featureOrder.join(',')));
  check('主列按保存的顺序渲染', () =>
    assert(mainOrder.join(',') === 'pinned,starred', mainOrder.join(',')));
  check('侧列按保存的顺序渲染', () =>
    assert(sideOrder.join(',') === 'notifications,opened', sideOrder.join(',')));
  check('第三列按保存的顺序渲染', () =>
    assert(thirdOrder.join(',') === 'repos,review,issues', thirdOrder.join(',')));
  app2.el.remove();

  // 跨列拖动：贡献日历被拖到侧列顶部
  const s3 = JSON.parse(JSON.stringify(settings));
  s3.layout = {
    feature: ['repos'],
    main: ['starred'],
    side: ['contributions', 'issues', 'review'],
    third: ['opened', 'notifications', 'pinned']
  };
  const app3 = GHW.ui.create({
    login: 'octocat',
    settings: s3,
    onRefresh: () => {},
    onRetry: () => {},
    onSavePicks: () => {}
  });
  document.body.appendChild(app3.el);
  const f3 = [...app3.el.querySelectorAll('.ghw-col-feature > .ghw-panel')].map((p) => p.dataset.panel);
  const m3 = [...app3.el.querySelectorAll('.ghw-col-main > .ghw-panel')].map((p) => p.dataset.panel);
  const s3o = [...app3.el.querySelectorAll('.ghw-col-side > .ghw-panel')].map((p) => p.dataset.panel);
  const t3 = [...app3.el.querySelectorAll('.ghw-col-third > .ghw-panel')].map((p) => p.dataset.panel);
  check('跨列顺序正确且没有丢面板', () => {
    assert(f3.join(',') === 'repos', `feature=${f3.join(',')}`);
    assert(m3.join(',') === 'starred', `main=${m3.join(',')}`);
    assert(s3o.join(',') === 'contributions,issues,review', `side=${s3o.join(',')}`);
    assert(t3.join(',') === 'opened,notifications,pinned', `third=${t3.join(',')}`);
    assert(f3.length + m3.length + s3o.length + t3.length === 8, `总面板数 ${f3.length + m3.length + s3o.length + t3.length}`);
  });
  app3.el.remove();
}

console.log('\n[错误与安全]');
{
  app.setError('opened', new Error('boom'));
  check('错误信息渲染出来', () => assert(/boom/.test(document.querySelector('[data-panel="opened"]').textContent), '没有错误文案'));
  check('重试按钮触发回调', () => {
    document.querySelector('[data-panel="opened"] .ghw-btn').click();
    assert(calls.includes('retry:opened'), '回调没触发');
  });

  app.apply('assigned', {
    data: [{ type: 'issue', owner: 'x', repo: 'y', number: 3, title: '<img src=x onerror=alert(1)>', href: '/x/y/issues/3', repoFullName: 'x/y', updated: null, state: 'open', labels: ['<b>x</b>'] }]
  });
  check('标题里的 HTML 不会被解析', () => assert(q('[data-panel="issues"] img').length === 0, '出现了 img 节点，说明用了 innerHTML'));
}

console.log('\n[刷新]');
{
  const refresh = [...document.querySelectorAll('.ghw-hero-btns .ghw-btn')].find((b) => /刷新/.test(b.textContent));
  refresh.click();
  check('刷新按钮触发回调', () => assert(calls.includes('refresh'), '回调没触发'));
  check('hero 动作区有编辑资料 / 新仓库 / 复制链接 / 刷新', () =>
    assert(document.querySelectorAll('.ghw-hero-btns .ghw-btn').length === 4, '按钮数量不对'));
  check('编辑资料 / 新仓库指向原生页面', () => {
    const hrefs = [...document.querySelectorAll('.ghw-hero-btns a.ghw-btn')].map((a) => a.getAttribute('href'));
    assert(hrefs.includes('https://github.com/settings/profile'), hrefs.join(','));
    assert(hrefs.includes('https://github.com/new'), hrefs.join(','));
  });
}

console.log('');
if (failures) {
  console.log(`✗ ${failures} 个用例失败\n`);
  process.exit(1);
}
console.log('✓ 全部通过\n');


