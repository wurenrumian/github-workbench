/**
 * api.js — 同源抓页面 + 缓存 + 分发。
 *
 * 每个数据源独立加载：某个页面挂了只影响那一张卡片，其它照常渲染。
 */
var GHW = (window.GHW = window.GHW || {});

GHW.api = (function () {
  'use strict';

  var P = GHW.parse;
  var STORE = GHW.store;
  var inflight = {};

  // 通知归档表单（action + authenticity_token）。点收件箱里的条目时页面马上会跳走，
  // 没时间现抓 token，所以随 /notifications 一起缓存，并在页面打开时提前读回内存。
  var notifBulk = null;
  var NOTIF_BULK_CACHE = 'notificationsBulk';
  var NOTIF_BULK_TTL = 24 * 60; // 分钟；token 是会话级的，失效后会在归档失败时重新抓

  function getLogin() {
    var meta = document.querySelector('meta[name="user-login"]');
    var v = meta && meta.getAttribute('content');
    return v ? v.trim() : '';
  }

  function fetchHtml(path) {
    var controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    var timer = controller ? setTimeout(function () { controller.abort(); }, 20000) : null;

    return fetch(path, {
      credentials: 'same-origin',
      headers: { Accept: 'text/html', 'X-Requested-With': 'GitHubWorkbench' },
      cache: 'no-store',
      signal: controller ? controller.signal : undefined
    })
      .then(function (res) {
        if (res.redirected && /\/login/.test(res.url)) {
          var err = new Error('未登录，或这次请求被 GitHub 拦到了登录页');
          err.code = 'NOT_LOGGED_IN';
          throw err;
        }
        if (!res.ok) {
          var e = new Error('HTTP ' + res.status + ' · ' + path);
          e.code = 'HTTP_' + res.status;
          throw e;
        }
        return res.text();
      })
      .then(function (text) {
        if (!/^\s*</.test(text)) {
          var err = new Error('返回的不是 HTML（可能是 GitHub 改了响应格式）');
          err.code = 'NOT_HTML';
          throw err;
        }
        return new DOMParser().parseFromString(text, 'text/html');
      })
      .then(function (doc) {
        if (timer) clearTimeout(timer);
        return doc;
      })
      .catch(function (err) {
        if (timer) clearTimeout(timer);
        throw err;
      });
  }

  /**
   * issue / PR 列表唯一还能拿到服务端渲染数据的入口是 /search。
   * /issues/assigned、/pulls、/pulls/review-requested 在 2026 版里都变成了
   * 纯 React 壳：SSR 的 HTML 里一个 /owner/repo/pull/123 链接都没有，
   * 数据要等客户端 GraphQL 拉回来，而我们拿不到那个请求。
   */
  function searchUrl(query, type) {
    return '/search?q=' + query + '&type=' + type + '&s=updated&o=desc';
  }

  /**
   * 提交通知页的批量操作表单。GitHub 对这类 POST 返回 200 + 空 body，
   * 不跟随跳转也不回 JSON，所以成功只看状态码。
   *
   * keepalive 用于「用户点了链接、页面马上要跳走」的场景：
   * 普通 fetch 会随页面卸载被取消，keepalive 的请求会继续发完。
   */
  function postForm(path, token, ids, opts) {
    var body = new URLSearchParams();
    body.set('authenticity_token', token);
    (ids || []).forEach(function (id) {
      body.append('notification_ids[]', id);
    });

    var keepalive = !!(opts && opts.keepalive);
    var controller = !keepalive && typeof AbortController !== 'undefined' ? new AbortController() : null;
    var timer = controller ? setTimeout(function () { controller.abort(); }, 20000) : null;

    return fetch(path, {
      method: 'POST',
      credentials: 'same-origin',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
        Accept: 'text/html'
      },
      cache: 'no-store',
      keepalive: keepalive,
      body: body.toString(),
      signal: controller ? controller.signal : undefined
    })
      .then(function (res) {
        if (res.redirected && /\/login/.test(res.url)) {
          var err = new Error('未登录，或这次请求被 GitHub 拦到了登录页');
          err.code = 'NOT_LOGGED_IN';
          throw err;
        }
        if (!res.ok) {
          var e = new Error('HTTP ' + res.status + ' · ' + path);
          e.code = 'HTTP_' + res.status;
          throw e;
        }
        return res.text();
      })
      .then(function (text) {
        if (timer) clearTimeout(timer);
        return text;
      })
      .catch(function (err) {
        if (timer) clearTimeout(timer);
        throw err;
      });
  }

  var SOURCES = {
    contributions: function (login) {
      return fetchHtml('/users/' + encodeURIComponent(login) + '/contributions').then(function (doc) {
        var raw = P.parseContributions(doc);
        var summary = P.summarizeContributions(raw);
        if (!summary) throw new Error('贡献日历解析失败');
        return summary;
      });
    },

    profile: function (login) {
      return fetchHtml('/' + encodeURIComponent(login)).then(function (doc) {
        return {
          meta: P.parseProfile(doc),
          pinned: P.parsePinned(doc)
        };
      });
    },

    // 指派给我
    assigned: function () {
      return fetchHtml(searchUrl('is%3Aissue+is%3Aopen+assignee%3A%40me', 'issues')).then(function (doc) {
        return P.parseIssueList(doc);
      });
    },

    // 我创建的 issue
    created: function () {
      return fetchHtml(searchUrl('is%3Aissue+is%3Aopen+author%3A%40me', 'issues')).then(function (doc) {
        return P.parseIssueList(doc);
      });
    },

    review: function () {
      return fetchHtml(searchUrl('is%3Apr+is%3Aopen+review-requested%3A%40me', 'pullrequests')).then(function (doc) {
        return P.parseIssueList(doc);
      });
    },

    opened: function () {
      return fetchHtml(searchUrl('is%3Apr+is%3Aopen+author%3A%40me', 'pullrequests')).then(function (doc) {
        return P.parseIssueList(doc);
      });
    },

    // 关注的项目：/watching 是空壳，/stars 还是老的 SSR 列表
    starred: function () {
      return fetchHtml('/stars?tab=stars').then(function (doc) {
        return P.parseStarredRepos(doc, 60);
      });
    },

    /**
     * 通知：/notifications 仍然是服务端渲染的列表（2026-11 实测）。
     * 三个文件夹对应三个 URL，各自独立缓存、按需加载：
     *   收件箱 /notifications
     *   已保存 ?query=is:saved
     *   已完成 ?query=is:done
     */
    notifications: function () {
      return fetchHtml('/notifications').then(function (doc) {
        rememberBulk(P.parseNotificationBulk(doc));
        return P.parseNotifications(doc, 60);
      });
    },

    savedNotifications: function () {
      return fetchHtml('/notifications?query=is%3Asaved').then(function (doc) {
        return P.parseNotifications(doc, 60);
      });
    },

    doneNotifications: function () {
      return fetchHtml('/notifications?query=is%3Adone').then(function (doc) {
        return P.parseNotifications(doc, 60);
      });
    },

    repos: function (login) {
      return fetchHtml('/' + encodeURIComponent(login) + '?tab=repositories&sort=updated').then(function (doc) {
        return P.parseRepoList(doc, 20);
      });
    }
  };

  /**
   * 记住归档表单，并顺手写进缓存。点收件箱链接时要同步可用，
   * 所以同一个 token 也会在页面打开时由 hydrateNotificationBulk() 读回内存。
   */
  function rememberBulk(bulk) {
    if (!bulk || !bulk.archive || !bulk.archive.token) return null;
    notifBulk = bulk.archive;
    STORE.cacheSet(NOTIF_BULK_CACHE, notifBulk);
    return notifBulk;
  }

  /** 页面打开时把上次缓存的 token 读回内存；失败也不影响正常加载 */
  function hydrateNotificationBulk() {
    return STORE.cacheGet(NOTIF_BULK_CACHE, NOTIF_BULK_TTL).then(function (hit) {
      if (!hit || hit.stale || !hit.data || !hit.data.token) return null;
      if (!notifBulk) notifBulk = hit.data;
      return notifBulk;
    });
  }

  /** 拿到可用的归档表单；缓存的 token 失效时 force 重新抓一次页面 */
  function ensureBulk(force) {
    if (!force && notifBulk && notifBulk.token) return Promise.resolve(notifBulk);
    return fetchHtml('/notifications').then(function (doc) {
      var bulk = rememberBulk(P.parseNotificationBulk(doc));
      if (!bulk) {
        var err = new Error('没拿到 GitHub 的归档表单，可能是页面结构变了');
        err.code = 'NO_FORM';
        throw err;
      }
      return bulk;
    });
  }

  /** 收件箱来自缓存、内存里又没有 token 时，在后台补一次（失败就等下次加载） */
  function prefetchNotificationBulk() {
    if (notifBulk && notifBulk.token) return Promise.resolve(notifBulk);
    return ensureBulk(false).catch(function () {
      return null;
    });
  }

  /**
   * 归档单条通知（收件箱里点开链接时自动调用）。
   * 页面可能立刻跳走，所以 POST 用 keepalive；缓存的 token 过期（422）时重抓一次再试。
   */
  function archiveNotification(id) {
    if (!id) return Promise.resolve({ archived: 0 });

    function send(force) {
      return ensureBulk(force).then(function (bulk) {
        return postForm(bulk.action, bulk.token, [id], { keepalive: true });
      });
    }

    return send(false)
      .catch(function (err) {
        if (err && err.code === 'HTTP_422') return send(true);
        throw err;
      })
      .then(function () {
        return Promise.all([STORE.cacheClear('notifications'), STORE.cacheClear('doneNotifications')]).then(function () {
          return { archived: 1 };
        });
      });
  }

  /**
   * 清空收件箱：把当前收件箱里的通知全部标为 Done（移到「已完成」）。
   *
   * 这不是删除——GitHub 的完成/归档可以在 /notifications?query=is:done 找回。
   * 刻意只处理这次页面里拿到的 ID（最多 60 条），不做「全部历史」，
   * 避免一次请求动到看不见的数据。
   */
  function clearNotifications() {
    return fetchHtml('/notifications').then(function (doc) {
      var items = P.parseNotifications(doc, 60);
      var bulk = P.parseNotificationBulk(doc);
      rememberBulk(bulk);
      var ids = items
        .map(function (it) {
          return it.id;
        })
        .filter(Boolean);

      if (!ids.length) return { cleared: 0 };
      if (!bulk.archive || !bulk.archive.token) {
        var err = new Error('没拿到 GitHub 的归档表单，可能是页面结构变了');
        err.code = 'NO_FORM';
        throw err;
      }

      return postForm(bulk.archive.action, bulk.archive.token, ids).then(function () {
        return Promise.all([STORE.cacheClear('notifications'), STORE.cacheClear('doneNotifications')]).then(function () {
          return { cleared: ids.length };
        });
      });
    });
  }

  /**
   * 取一个数据源。有新鲜缓存就直接用，过期则回源，失败时退回过期缓存。
   * @returns {Promise<{data:any, fromCache:boolean, stale?:boolean, at:number, error?:Error}>}
   */
  function load(name, settings, opts) {
    var force = !!(opts && opts.force);
    var ttl = (settings && settings.refreshMinutes) || STORE.DEFAULTS.refreshMinutes;

    if (inflight[name]) return inflight[name];

    var login = getLogin();
    if (!login) {
      return Promise.reject(new Error('当前不是登录状态'));
    }
    if (!SOURCES[name]) {
      return Promise.reject(new Error('未知数据源 ' + name));
    }

    var task = STORE.cacheGet(name, ttl)
      .then(function (hit) {
        if (hit && !hit.stale && !force) {
          return { data: hit.data, fromCache: true, at: hit.at };
        }
        return SOURCES[name](login).then(
          function (data) {
            STORE.cacheSet(name, data);
            return { data: data, fromCache: false, at: Date.now() };
          },
          function (err) {
            if (hit) {
              return { data: hit.data, fromCache: true, stale: true, at: hit.at, error: err };
            }
            throw err;
          }
        );
      })
      .finally(function () {
        delete inflight[name];
      });

    inflight[name] = task;
    return task;
  }

  /**
   * 单个仓库的元信息（手动添加的关注项目、补 topics 用），单独缓存 1 小时。
   *
   * 2026-11 版仓库页不再 SSR 语言，所以：
   *   - 仓库页：描述 / topics / star / fork
   *   - 搜索结果页：语言、颜色、更新时间（已知语言时省掉这次请求）
   */
  function repoMeta(fullName, known) {
    var key = 'repo:' + fullName;
    return STORE.cacheGet(key, 60).then(function (hit) {
      if (hit && !hit.stale && hit.data) return hit.data;
      return fetchMeta(fullName, known).then(
        function (meta) {
          if (meta) {
            STORE.cacheSet(key, meta);
            return meta;
          }
          if (hit && hit.data) return hit.data;
          throw new Error('没解析出 ' + fullName + ' 的仓库信息');
        },
        function (err) {
          if (hit && hit.data) return hit.data;
          throw err;
        }
      );
    });
  }

  function fetchMeta(fullName, known) {
    var jobs = [
      fetchHtml('/' + fullName).then(function (doc) {
        return P.parseRepoHeader(doc);
      })
    ];

    var needSearch = !known || !known.language || !known.languageColor;
    if (needSearch) {
      jobs.push(
        fetchHtml(searchUrl('repo%3A' + encodeURIComponent(fullName), 'repositories')).then(function (doc) {
          return P.parseRepoSearch(doc, fullName);
        })
      );
    }

    return Promise.all(
      jobs.map(function (job) {
        return job.catch(function () {
          return null;
        });
      })
    ).then(function (parts) {
      var head = parts[0] || {};
      var search = parts[1] || {};
      var meta = {
        fullName: fullName,
        owner: fullName.split('/')[0],
        name: fullName.split('/')[1],
        href: '/' + fullName,
        description: head.description || search.description || '',
        language: (known && known.language) || search.language || '',
        languageColor: (known && known.languageColor) || search.languageColor || null,
        stars: head.stars || search.stars || '',
        forks: head.forks || search.forks || '',
        topics: head.topics && head.topics.length ? head.topics : search.topics || [],
        starredAt: (known && known.starredAt) || null,
        updated: search.updated || null,
        visibility: (known && known.visibility) || ''
      };
      if (!meta.description && !meta.stars && !meta.forks && !meta.topics.length && !meta.updated) return null;
      return meta;
    });
  }

  return {
    getLogin: getLogin,
    load: load,
    repoMeta: repoMeta,
    clearNotifications: clearNotifications,
    archiveNotification: archiveNotification,
    hydrateNotificationBulk: hydrateNotificationBulk,
    prefetchNotificationBulk: prefetchNotificationBulk,
    sources: Object.keys(SOURCES)
  };
})();
