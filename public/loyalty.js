/* Loyalty stamp card: join / lookup against /api/loyalty, render the card
   with a QR-style pattern derived from the member code (decorative — staff
   type or scan the code itself). */
(function(){
  var cardEl = document.getElementById('loyalty-card');
  if (!cardEl) return;
  function esc(s){ return String(s == null ? '' : s).replace(/[&<>"']/g, function(c){ return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function pattern(code){
    var h = 0; for (var i = 0; i < code.length; i++) h = (h * 31 + code.charCodeAt(i)) >>> 0;
    var cells = '';
    for (var j = 0; j < 81; j++){ h = (h * 1103515245 + 12345) >>> 0; cells += '<i class="' + ((h >> 16) % 2 ? 'on' : '') + '"></i>'; }
    return '<div class="qr-pattern" aria-hidden="true">' + cells + '</div>';
  }
  function render(member, note){
    var stamps = '';
    for (var i = 0; i < 6; i++) stamps += '<span class="stamp' + (i < member.stamps ? ' filled' : '') + '">' + (i < member.stamps ? 'ink' : (i + 1)) + '</span>';
    var left = 6 - member.stamps;
    cardEl.innerHTML = '<div class="stamp-card"><p class="small" style="color:#f6f1ea">stamp card</p>' +
      '<p>Member<br><strong>' + esc(member.name) + '</strong></p>' +
      '<div class="stamp-row">' + stamps + '</div>' +
      '<p>' + (left > 0 ? left + ' more stamp' + (left === 1 ? '' : 's') + ' till a free drink.' : 'Free drink ready — show this at the bar!') + '</p>' +
      '<p class="small" style="color:#f6f1ea">' + member.stamps + ' stamps collected' + (member.freeDrinks ? ' · ' + member.freeDrinks + ' free drink' + (member.freeDrinks === 1 ? '' : 's') + ' claimed' : '') + '</p>' +
      pattern(member.code) +
      '<p class="member-code">' + esc(member.code) + '</p>' +
      '<p class="small" style="color:#f6f1ea">Show at the bar — staff scan or type your code</p>' +
      (note ? '<p>' + esc(note) + '</p>' : '') +
      '<p><button type="button" class="btn btn-yellow" id="lc-refresh">Refresh stamps</button> <button type="button" class="btn btn-ghost" id="lc-other" style="color:#f6f1ea;border-color:#f6f1ea">Use a different card</button></p></div>';
    document.getElementById('lc-refresh').addEventListener('click', function(){ lookup(member.code); });
    document.getElementById('lc-other').addEventListener('click', function(){ cardEl.innerHTML = ''; });
  }
  function post(url, data){
    return fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(data) })
      .then(function(r){ return r.json().then(function(j){ if (!r.ok) throw new Error(j.error || 'Something went wrong.'); return j; }); });
  }
  function lookup(q){ post('/api/loyalty/lookup', { lookup: q }).then(function(j){ render(j.member); }).catch(function(e){ cardEl.innerHTML = '<div class="notice err">' + esc(e.message) + '</div>'; }); }
  var join = document.getElementById('loyalty-join');
  join.addEventListener('submit', function(ev){
    ev.preventDefault();
    var fd = new FormData(join);
    post('/api/loyalty/join', { name: fd.get('name'), phone: fd.get('phone') })
      .then(function(j){ render(j.member, j.returning ? 'Welcome back — here\'s your card.' : 'You\'re in! Show your code at the bar to collect stamps.'); })
      .catch(function(e){ cardEl.innerHTML = '<div class="notice err">' + esc(e.message) + '</div>'; });
  });
  var look = document.getElementById('loyalty-lookup');
  look.addEventListener('submit', function(ev){
    ev.preventDefault();
    var fd = new FormData(look);
    lookup(fd.get('lookup'));
  });
})();
