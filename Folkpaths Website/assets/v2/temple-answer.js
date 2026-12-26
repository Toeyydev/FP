/* Temple answer carries the dress guide link, on Home and on the FAQ page */
(function(){
  var page=document.getElementById('fn-page');
  function tidy(){
    var q=[].find.call(page.querySelectorAll('details'),function(d){var s=d.querySelector('summary');return s&&/wear to a temple/i.test(s.textContent)});
         if(!q)return;
     var p=q.querySelector('p');
     if(!p||p.querySelector('a'))return;
     var dress=[].find.call(page.querySelectorAll('a'),function(a){return a.textContent.trim()==='Palace Dress Guide'});
     var a=document.createElement('a');
     a.href='/blog/grand-palace-dress-code/';
     a.textContent='what to wear guide';
    a.style.cssText='display:inline;font:inherit;color:var(--clay);text-decoration:underline;text-underline-offset:3px';
    p.append(' Find more details in our ',a,'.');
         if(dress)dress.parentNode.remove();
  }
  new MutationObserver(tidy).observe(page,{childList:true,subtree:true});
  tidy();
})();
