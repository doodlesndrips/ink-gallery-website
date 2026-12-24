/* ink. — cookie consent + small form enhancements. No analytics or ad
   code runs before consent; the server gates those snippets on the
   ink_consent cookie, this file only records the choice. */
(function(){
  function getConsent(){ var m = document.cookie.match(/(?:^|;\s*)ink_consent=(accepted|rejected)/); return m ? m[1] : null; }
  var banner = document.getElementById('cookie-banner');
  if (banner && !getConsent()){
    banner.hidden = false;
    function choose(v){
      document.cookie = 'ink_consent=' + v + '; Path=/; Max-Age=31536000; SameSite=Lax';
      banner.hidden = true;
      if (v === 'accepted') location.reload(); /* let the server emit the consented snippets */
    }
    document.getElementById('consent-accept').addEventListener('click', function(){ choose('accepted'); });
    document.getElementById('consent-reject').addEventListener('click', function(){ choose('rejected'); });
  }
  /* PWA: register the service worker (shell/static caching only; pages
     stay network-first inside the worker itself). */
  if ('serviceWorker' in navigator){
    window.addEventListener('load', function(){
      navigator.serviceWorker.register('/sw.js').catch(function(){});
    });
  }
  /* Install strip: promote adding ink. to the home screen. Hidden for
     good once the site runs installed (standalone) or the visitor
     dismisses it; the button fires the real install prompt on
     Android/Chrome and shows the Share-sheet steps on iOS. */
  var strip = document.getElementById('install-strip');
  if (strip){
    var standalone = (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches)
      || window.navigator.standalone === true;
    var dismissed = false;
    try { dismissed = window.localStorage.getItem('ink_install_dismissed') === '1'; } catch (e) {}
    if (!standalone && !dismissed){
      strip.hidden = false;
      var deferredPrompt = null;
      window.addEventListener('beforeinstallprompt', function(e){
        e.preventDefault();
        deferredPrompt = e;
      });
      window.addEventListener('appinstalled', function(){ strip.hidden = true; });
      var help = document.getElementById('install-help');
      document.getElementById('install-btn').addEventListener('click', function(){
        if (deferredPrompt){
          deferredPrompt.prompt();
          deferredPrompt.userChoice.then(function(choice){
            if (choice && choice.outcome === 'accepted') strip.hidden = true;
            deferredPrompt = null;
          });
          return;
        }
        if (help){
          var isIOS = /iphone|ipad|ipod/i.test(window.navigator.userAgent)
            || (window.navigator.platform === 'MacIntel' && window.navigator.maxTouchPoints > 1);
          if (!isIOS) help.innerHTML = 'Use your browser&rsquo;s menu and choose <strong>Install app</strong> or <strong>Add to Home screen</strong> — ink. then sits on your phone like an app.';
          help.hidden = false;
        }
      });
      document.getElementById('install-dismiss').addEventListener('click', function(){
        strip.hidden = true;
        try { window.localStorage.setItem('ink_install_dismissed', '1'); } catch (e) {}
      });
    }
  }
  /* Ad slots: never leave an empty dashed box on show. Real slots are
     collapsed whenever AdSense reports them unfilled (and restored if a
     late fill arrives); if AdSense never reports a fill at all — blocked
     or failed script — the slot collapses once the load window passes.
     The pre-consent placeholder variant is hidden by CSS, as it can
     never fill in the current view. */
  document.querySelectorAll('.ad ins.adsbygoogle').forEach(function(ins){
    var box = ins.closest ? ins.closest('.ad') : null;
    if (!box) return;
    function apply(){
      var status = ins.getAttribute('data-ad-status');
      if (status === 'filled') box.classList.remove('ad-unfilled');
      else if (status === 'unfilled') box.classList.add('ad-unfilled');
    }
    apply();
    if (window.MutationObserver)
      new MutationObserver(apply).observe(ins, { attributes: true, attributeFilter: ['data-ad-status'] });
    setTimeout(function(){
      if (ins.getAttribute('data-ad-status') !== 'filled' && !ins.querySelector('iframe'))
        box.classList.add('ad-unfilled');
    }, 5000);
  });
  /* Book form: the email field only exists when the marketing box is ticked. */
  var mk = document.getElementById('bk-marketing'), row = document.getElementById('bk-email-row');
  if (mk && row){
    mk.addEventListener('change', function(){
      row.hidden = !mk.checked;
      var input = row.querySelector('input');
      if (input){ input.required = mk.checked; if (!mk.checked) input.value = ''; }
    });
  }
})();
