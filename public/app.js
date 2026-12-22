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
