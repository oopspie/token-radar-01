/* Token Radar dashboard logic: render, filter, sort and detail views.
 *
 * The data comes from ../data.js (window.RADAR), written by the entry's own
 * program from the sealed snapshot. This file only presents it: it never
 * fetches anything, so the page renders with no network.
 *
 * Deep links, used by the entry's screenshots:
 *   #detail=<slug>   open one protocol's detail view on load
 *   #watchlist        show only the 40 watchlist protocols on load
 *   #filter=cat:<category>  filter to one category on load
 */
(function () {
  'use strict';
  var R = window.RADAR;
  var rows = R.rows;
  var meta = R.meta;

  function $(id) { return document.getElementById(id); }
  function money(v) {
    if (v >= 1e9) return '$' + (v / 1e9).toFixed(2) + 'B';
    if (v >= 1e6) return '$' + (v / 1e6).toFixed(1) + 'M';
    if (v >= 1e3) return '$' + Math.round(v / 1e3) + 'K';
    return '$' + Math.round(v);
  }
  function pct(v) {
    if (v === null || v === undefined) return '—';
    var s = (v > 0 ? '+' : '') + v.toFixed(1) + '%';
    return '<span class="' + (v > 0 ? 'up' : v < 0 ? 'down' : '') + '">' + s + '</span>';
  }
  function age(v) { return v === null ? '—' : v.toFixed(1) + 'y'; }
  function esc(s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  /* Header numbers and the multiples table. */
  $('asof').textContent = meta.as_of;
  $('stats').innerHTML =
    '<b>' + meta.board_rows + '</b> protocols ranked &middot; <b>' + meta.watchlist +
    '</b> on the watchlist &middot; <b>' + meta.protocols + '</b> in the snapshot &middot; ' +
    meta.excluded_not_candidates + ' wrapped / staked / bridged / exchange products not ranked &middot; floor $' +
    (meta.floor_usd / 1e6) + 'M TVL';
  $('excluded-count').textContent = meta.excluded_not_candidates;
  $('global-mult').textContent = meta.global_multiple.toFixed(3);
  var mt = document.querySelector('#mult-table tbody');
  Object.keys(meta.multiples).sort().forEach(function (cat) {
    var tr = document.createElement('tr');
    tr.innerHTML = '<td>' + esc(cat) + '</td><td>' + meta.multiples[cat].toFixed(3) + '</td>';
    mt.appendChild(tr);
  });

  /* Filter controls. */
  var cats = [];
  var chains = [];
  rows.forEach(function (r) {
    if (cats.indexOf(r.category) < 0) cats.push(r.category);
    r.chains.forEach(function (c) { if (chains.indexOf(c) < 0) chains.push(c); });
  });
  cats.sort(function (a, b) { return (a || '').localeCompare(b || ''); });
  chains.sort();
  cats.forEach(function (c) {
    var o = document.createElement('option');
    o.value = c || ''; o.textContent = c || '(no category)'; $('cat').appendChild(o);
  });
  chains.forEach(function (c) {
    var o = document.createElement('option');
    o.value = c; o.textContent = c; $('chain').appendChild(o);
  });

  var state = { q: '', cat: '', chain: '', watch: false, sort: 'rank' };
  var selected = null;

  function filtered() {
    var q = state.q.trim().toLowerCase();
    var out = rows.filter(function (r) {
      if (state.watch && !r.watchlist) return false;
      if (state.cat && (r.category || '') !== state.cat) return false;
      if (state.chain && r.chains.indexOf(state.chain) < 0) return false;
      if (q && r.name.toLowerCase().indexOf(q) < 0 && r.slug.indexOf(q) < 0) return false;
      return true;
    });
    if (state.sort === 'tvl') out.sort(function (a, b) { return b.tvl_usd - a.tvl_usd; });
    else if (state.sort === 'growth') out.sort(function (a, b) { return (b.change_7d || 0) - (a.change_7d || 0); });
    else if (state.sort === 'age') out.sort(function (a, b) { return (b.age_years || 0) - (a.age_years || 0); });
    else out.sort(function (a, b) { return a.rank - b.rank; });
    return out;
  }

  function renderBoard() {
    var list = filtered();
    var tb = document.querySelector('#board tbody');
    tb.innerHTML = '';
    list.forEach(function (r) {
      var tr = document.createElement('tr');
      if (selected === r.slug) tr.className = 'sel';
      tr.dataset.slug = r.slug;
      tr.innerHTML =
        '<td class="num">' + r.rank + '</td>' +
        '<td><b>' + esc(r.name) + '</b>' + (r.watchlist ? '<span class="badge">WATCHLIST</span>' : '') + '</td>' +
        '<td>' + esc(r.category || '—') + '</td>' +
        '<td>' + esc(r.chains.slice(0, 2).join(', ')) + (r.chains.length > 2 ? ' +' + (r.chains.length - 2) : '') + '</td>' +
        '<td class="num">' + money(r.tvl_usd) + '</td>' +
        '<td class="num">' + pct(r.change_7d) + '</td>' +
        '<td class="num">' + age(r.age_years) + '</td>' +
        '<td class="num">' + r.multiple.toFixed(3) + '&times;</td>' +
        '<td class="num"><b>' + money(r.implied_value_usd) + '</b></td>';
      tr.addEventListener('click', function () { openDetail(r.slug); });
      tb.appendChild(tr);
    });
    $('count').textContent = list.length + ' of ' + rows.length + ' shown';
    $('empty').hidden = list.length > 0;
  }

  function factor(label, value, detail) {
    return '<div class="factor"><div class="k">' + label + '</div><div class="v">' + value +
      '</div><div class="d">' + detail + '</div></div>';
  }

  function openDetail(slug) {
    var r = null;
    rows.forEach(function (x) { if (x.slug === slug) r = x; });
    if (!r) return;
    selected = slug;
    var body = $('detail-body');
    body.innerHTML =
      '<h3>' + esc(r.name) + (r.watchlist ? '<span class="badge">WATCHLIST</span>' : '') + '</h3>' +
      '<p class="sub">Rank #' + r.rank + ' &middot; ' + esc(r.category || 'No category') + ' &middot; ' +
      esc(r.chains.join(', ')) + ' &middot; tracked since ' + (r.age_years === null ? 'unknown' : r.age_years.toFixed(1) + ' years') + '</p>' +
      '<div class="factors">' +
      factor('TVL', money(r.tvl_usd), '7-day change ' + (r.change_7d === null ? 'not reported' : (r.change_7d > 0 ? '+' : '') + r.change_7d.toFixed(1) + '%')) +
      factor('Multiple', r.multiple.toFixed(3) + '&times;', 'median mcap / TVL of traded ' + esc(r.category || 'peers') + ', shrunk to global') +
      factor('Growth', '&times;' + r.growth_factor.toFixed(3), 'from the 7-day TVL change') +
      factor('Age', '&times;' + r.age_factor.toFixed(3), '1 + 0.12 ln(1 + years with no token)') +
      factor('Reach', '&times;' + r.reach_factor.toFixed(3), r.chains.length + ' chain' + (r.chains.length === 1 ? '' : 's')) +
      factor('Implied value', money(r.implied_value_usd), 'TVL &times; multiple &times; growth &times; age &times; reach') +
      '</div>' +
      '<h4>How to farm it</h4><ol class="farm">' +
      r.farm_steps.map(function (s) { return '<li>' + esc(s) + '</li>'; }).join('') +
      '</ol>';
    $('detail').hidden = false;
    renderBoard();
    document.getElementById('detail').scrollIntoView({ block: 'start' });
    if (location.hash !== '#detail=' + slug) history.replaceState(null, '', '#detail=' + slug);
  }

  function closeDetail() {
    selected = null;
    $('detail').hidden = true;
    renderBoard();
    history.replaceState(null, '', location.pathname + location.search);
  }
  $('detail-close').addEventListener('click', closeDetail);

  /* Live reference table: token already trading, real market cap. */
  var lt = document.querySelector('#live-table tbody');
  R.live.forEach(function (p) {
    var tr = document.createElement('tr');
    tr.innerHTML =
      '<td><b>' + esc(p.name) + '</b></td>' +
      '<td>' + esc(p.category || '—') + '</td>' +
      '<td>' + esc(p.chains.slice(0, 3).join(', ')) + '</td>' +
      '<td class="num">' + money(p.tvl_usd) + '</td>' +
      '<td class="num">' + money(p.mcap_usd) + '</td>' +
      '<td class="num">' + (p.mcap_usd / p.tvl_usd).toFixed(2) + '&times;</td>';
    lt.appendChild(tr);
  });

  /* Controls. */
  $('q').addEventListener('input', function (e) { state.q = e.target.value; renderBoard(); });
  $('cat').addEventListener('change', function (e) { state.cat = e.target.value; renderBoard(); });
  $('chain').addEventListener('change', function (e) { state.chain = e.target.value; renderBoard(); });
  $('watch').addEventListener('change', function (e) { state.watch = e.target.checked; renderBoard(); });
  $('sort').addEventListener('change', function (e) { state.sort = e.target.value; renderBoard(); });

  /* Deep links for the entry's screenshots. */
  function routeFromHash() {
    var hash = location.hash || '';
    if (hash.indexOf('#detail=') !== 0) {
      selected = null;
      $('detail').hidden = true;
    }
    if (hash.indexOf('#detail=') === 0) {
      openDetail(decodeURIComponent(hash.slice(8)));
    } else if (hash === '#watchlist') {
      state.watch = true; $('watch').checked = true;
      renderBoard();
      document.getElementById('board').scrollIntoView({ block: 'start' });
    } else if (hash === '#board') {
      renderBoard();
      document.getElementById('board').scrollIntoView({ block: 'start' });
    } else if (hash.indexOf('#filter=cat:') === 0) {
      state.cat = decodeURIComponent(hash.slice(12));
      $('cat').value = state.cat;
      renderBoard();
    } else {
      renderBoard();
    }
  }
  window.addEventListener('hashchange', routeFromHash);
  routeFromHash();
})();
