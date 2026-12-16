(() => {
  const q = sel => document.querySelector(sel);
  q('[data-skip]').addEventListener('click', () => {
    q('#main').focus({preventScroll:true});
    q('#main').scrollIntoView();
  });
  const menu = q('[data-primary-nav]');
  const button = q('[data-nav-toggle]');
  // Production uses the existing site navigation listener.
  function setMenu(open) {
    menu.dataset.open = String(open);
    button.setAttribute('aria-expanded', String(open));
  }
  if (!q('[data-consent-banner]')) {
    button.addEventListener('click', () => setMenu(menu.dataset.open !== 'true'));
    menu.addEventListener('click', () => setMenu(false));
  }
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape' && menu.dataset.open === 'true') {
      setMenu(false);
      button.focus();
    }
  });
  if (!q('.copy')) return;
  const estimate = q('#estimate');
  if (estimate) {
    const controls = [q('#adults'),q('#tip'),q('#fee')];
    const totals = q('#totals');
    function update() {
      if (!controls.every(field => field.validity.valid)) {
        totals.textContent = 'Enter a whole number of adults and a price of zero or more.';
        return;
      }
      const [n,tip,fee] = controls.map(field => field.valueAsNumber);
      const costs = [['On your own',1000],['With a tip',1000+tip],['Fixed-price tour',fee+(q('#included').checked ? 0 : 1000)]];
      totals.replaceChildren(...costs.map(([label,cost]) => {
        const row = document.createElement('div');
        const price = document.createElement('strong');
        price.textContent = '฿'+(cost*n).toLocaleString('en-US');
        row.append(label,price);
        return row;
      }));
    }
    estimate.hidden = false;
    estimate.addEventListener('input',update);
    update();
  }
  const links = Array.from(document.querySelectorAll('.jump a'));
  const headings = links.map(a => q(a.hash));
  const progress = q('#progress');
  const article = q('article');
  let queued = false;
  function refresh() {
    queued = false;
    const end = article.getBoundingClientRect().bottom + window.scrollY - window.innerHeight;
    progress.style.transform = 'scaleX('+Math.min(1,window.scrollY/Math.max(1,end))+')';
    let active = -1;
    headings.forEach((h,i) => { if (h.getBoundingClientRect().top < 130) active=i; });
    links.forEach((a,i) => i === active ? a.setAttribute('aria-current','location') : a.removeAttribute('aria-current'));
  }
  function queue() {
    if (!queued) requestAnimationFrame(refresh);
    queued = true;
  }
  window.addEventListener('scroll',queue,{passive:true});
  window.addEventListener('resize',queue);
  refresh();
})();
