const TOURS = {"1136516": {"product": "temples-palace", "name": "Bangkok: Half-Day Guided: Grand Palace, Wat Pho & Wat Arun", "price": "700"}, "1187929": {"product": "chinatown-food", "name": "Bangkok Chinatown Street Food Tour at Night (10+ Tastings)", "price": "1300"}, "1222115": {"product": "wat-pho-wat-arun", "name": "Bangkok: Wat Pho & Wat Arun Guided Tour No Tickets Included", "price": "600"}, "1136605": {"product": "grand-palace", "name": "Bangkok’s Grand Palace & Wat Phra Kaew Guided Tour", "price": "550"}, "1136669": {"product": "wat-pho-evening-cats", "name": "Wat Pho Evening Visit with Temple Cats", "price": "1200"}, "1348039": {"product": "temples-chinatown", "name": "Bangkok Grand Palace, Wat Pho, Wat Arun & Chinatown Food Tour", "price": "1800"}};
// The half-day temple tour is sold three ways, and Bókun hides the private one behind
// a start time. Its booking buttons first open this choice, so guests see all three.
// Prices here are a summary: Bókun holds the real ones, so change both together.
const TEMPLE_TOUR_ID = '1136516';
const PRIVATE_TEMPLE_TOUR_ID = '1383545';
const BOOKING_BASE = 'https://widgets.bokun.io/online-sales/78e0ac95-4bbd-4098-b599-969fc480cb4d/experience/';
const TEMPLE_CHOICES = [
  { id: TEMPLE_TOUR_ID, product: 'temples-palace', title: 'Shared group', price: '\u0e3f700', unit: 'per person', value: '700',
    text: 'Join other travelers with a licensed guide. Entrance tickets not included.' },
  { id: TEMPLE_TOUR_ID, product: 'temples-palace-tickets', title: 'Guided tour with tickets', price: '\u0e3f2,500', unit: 'per person', value: '2500',
    text: 'All entrance tickets included.', hint: 'After picking a time, select \u201cGuided Tour with all entrance tickets\u201d.' },
  { id: PRIVATE_TEMPLE_TOUR_ID, product: 'temples-palace-private', title: 'Private tour', price: 'From \u0e3f4,500', unit: 'per group', value: '4500',
    text: 'Your own guide, only for your group of up to 15. Entrance tickets not included.' }
];
const addTempleChoice = () => {
  if (typeof HTMLDialogElement === 'undefined') return;
  const style = document.createElement('style');
  style.textContent = `
.tour-choice{width:min(560px,calc(100vw - 24px));max-height:calc(100dvh - 24px);margin:auto;padding:24px;box-sizing:border-box;border:0;border-radius:20px;background:#FFFCF2;color:#2B2622;font:400 16px/1.45 FolkDM,Arial,sans-serif;overflow:auto}
.tour-choice::backdrop{background:rgba(43,38,34,.6)}
.tour-choice-head{display:flex;align-items:flex-start;justify-content:space-between;gap:16px}
.tour-choice h2{margin:0;font:400 28px/1.2 FolkLora,Georgia,serif;color:inherit;letter-spacing:0;text-transform:none}
.tour-choice-sub{margin:6px 0 18px;color:#6A5F55;font-size:15px}
.tour-choice-close{flex:none;width:44px;height:44px;margin:-8px -8px 0 0;border:0;border-radius:50%;background:none;color:inherit;font:400 28px/1 system-ui,sans-serif;cursor:pointer}
.tour-choice-close:hover{background:#F6E9CC}
.tour-choice a{display:grid;grid-template-columns:1fr auto;gap:4px 16px;align-items:start;margin-top:12px;padding:16px 18px;border:1.5px solid #E3D6BC;border-radius:14px;background:#fff;color:inherit;text-decoration:none}
.tour-choice a:hover{border-color:#A7351E;background:#FFF7E3}
.tour-choice a:focus-visible,.tour-choice-close:focus-visible{outline:3px solid #A7351E;outline-offset:2px}
.tour-choice b{font-weight:600;font-size:18px}
.tour-choice .cost{text-align:right;color:#A7351E;font-weight:600;font-size:18px;white-space:nowrap}
.tour-choice .cost small{display:block;color:#6A5F55;font-weight:400;font-size:13px}
.tour-choice .info{grid-column:1/-1;color:#6A5F55;font-size:15px}
.tour-choice .info em{display:block;margin-top:4px;color:#2B2622;font-style:normal}
@media (max-width:420px){.tour-choice{padding:20px 16px}.tour-choice h2{font-size:24px}}`;
  document.head.append(style);
  const dialog = document.createElement('dialog');
  dialog.className = 'tour-choice';
  dialog.setAttribute('aria-labelledby', 'tour-choice-title');
  dialog.innerHTML = `<div class="tour-choice-head"><h2 id="tour-choice-title">Choose your tour</h2><button type="button" class="tour-choice-close" aria-label="Close">&times;</button></div>
<p class="tour-choice-sub">Grand Palace, Wat Pho &amp; Wat Arun, half day. Next, pick your date and time.</p>${TEMPLE_CHOICES.map((c) => `<a href="${BOOKING_BASE}${c.id}" target="_blank" rel="noopener noreferrer" data-tour-choice data-booking-event data-product="${c.product}" data-product-name="Half-Day Temples: ${c.title}" data-price="${c.value}" data-currency="THB"><b>${c.title}</b><span class="cost">${c.price}<small>${c.unit}</small></span><span class="info">${c.text}${c.hint ? `<em>${c.hint}</em>` : ''}</span></a>`).join('')}`;
  document.body.append(dialog);
  dialog.addEventListener('click', (event) => {
    // Close before Bókun opens: its pop-up would sit underneath an open dialog.
    if (event.target === dialog || event.target.closest('.tour-choice-close, a')) dialog.close();
  });
  // Capture phase, so this runs before Bókun's own click handler on the same button.
  document.addEventListener('click', (event) => {
    const link = event.target.closest?.(`a[href*="/experience/${TEMPLE_TOUR_ID}"]`);
    if (!link || link.dataset.tourChoice !== undefined || event.metaKey || event.ctrlKey || event.shiftKey) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    dialog.showModal();
  }, true);
};
const startSite = () => {
addTempleChoice();
// Tag the rendered links the same way the previous pages did. Runs again when the
// page re-draws itself (tour filters), so new buttons keep their price and pop-up.
const tagLinks = () => {
  document.querySelectorAll('a[href*="widgets.bokun.io/online-sales/"]').forEach((a) => {
    if (a.dataset.tourChoice !== undefined) return;
    const id = a.href.match(/experience\/(\d+)/)?.[1];
    const tour = TOURS[id];
    if (!tour) return;
    Object.assign(a.dataset, { bookingEvent: '', product: tour.product, productName: tour.name, price: tour.price, currency: 'THB' });
  });
  document.querySelectorAll('#fn-page a[href^="/tours/"]').forEach((a) => {
    const product = a.getAttribute('href').split('/')[2];
    if (product) Object.assign(a.dataset, { tourSelect: '', product });
  });
};
const here = Object.values(TOURS).find((t) => location.pathname === `/tours/${t.product}/`);
if (here) Object.assign(document.getElementById('fn-page').dataset, { tourView: '', product: here.product, productName: here.name, price: here.price, currency: 'THB' });
tagLinks();
const campaignParameterNames = ['gclid', 'gbraid', 'wbraid', 'utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content'];
const campaignParameters = new URLSearchParams();
const currentParameters = new URLSearchParams(window.location.search);
campaignParameterNames.forEach((name) => {
  const value = currentParameters.get(name);
  if (value) campaignParameters.set(name, value.slice(0, 300));
});

const decorateCampaignLink = (link) => {
  if (!campaignParameters.size || !link.href) return;
  const url = new URL(link.href, window.location.origin);
  campaignParameters.forEach((value, name) => url.searchParams.set(name, value));
  link.href = url.toString();
};

// Preserve ad attribution without cookies or local storage. Campaign parameters
// travel only with the visitor's links and remain available to Bókun checkout.
const decorateCampaignLinks = () => {
  document.querySelectorAll('a[href^="/"], a[data-booking-event]').forEach(decorateCampaignLink);
  document.querySelectorAll('[data-booking-event][data-src]').forEach((button) => {
    if (!campaignParameters.size) return;
    const url = new URL(button.dataset.src);
    campaignParameters.forEach((value, name) => url.searchParams.set(name, value));
    button.dataset.src = url.toString();
  });
};
decorateCampaignLinks();

// Bókun checkout opens in a pop-up on this page instead of sending the visitor
// to widgets.bokun.io. Each link keeps its normal href, so if the Bókun script
// is blocked or fails to load the button still opens the hosted checkout.
// Runs after decorateCampaignLink so the ad parameters travel into the pop-up.
const bokunSelector = 'a[data-booking-event][href*="widgets.bokun.io/online-sales/"]';
const preparePopup = (link) => {
  if (link.classList.contains('bokunButton')) return;
  const url = new URL(link.href);
  url.searchParams.set('partialView', '1');
  link.dataset.src = url.toString();
  link.classList.add('bokunButton');
};
const bokunLinks = [...document.querySelectorAll(bokunSelector)];
const bokunChannel = bokunLinks[0]?.href.match(/\/online-sales\/([0-9a-f-]{36})\//i)?.[1];
if (bokunChannel) {
  bokunLinks.forEach(preparePopup);
  const loader = document.createElement('script');
  loader.async = true;
  loader.src = `https://widgets.bokun.io/assets/javascripts/apps/build/BokunWidgetsLoader.js?bookingChannelUUID=${bokunChannel}`;
  // Only on the real domain: the Bokun widget script freezes pages on preview addresses,
  // where the buttons open the hosted checkout instead.
  if (/(^|\.)folkpaths\.com$/.test(location.hostname)) document.head.append(loader);
}

const pageRoot = document.getElementById('fn-page');
if (pageRoot) new MutationObserver(() => {
  tagLinks();
  decorateCampaignLinks();
  if (bokunChannel) document.querySelectorAll(bokunSelector).forEach(preparePopup);
}).observe(pageRoot, { childList: true, subtree: true });

document.querySelectorAll('[data-bokun-link]').forEach((link) => {
  const configured = document.documentElement.dataset.bokunUrl;
  const product = link.dataset.product;
  if (configured) {
    const url = new URL(configured);
    if (product) url.searchParams.set('product', product);
    link.href = url.toString();
    link.target = '_blank';
    link.rel = 'noopener';
    decorateCampaignLink(link);
  }
});

window.dataLayer = window.dataLayer || [];

// Page type for GA4 content groups. Pushed before GTM loads so the GA4 tag can
// read it as a Data Layer Variable on every page_view.
const contentGroupFor = (path) => {
  if (path === '/' || path === '/index.html') return 'home';
  if (path === '/tours/') return 'tour_list';
  if (path.startsWith('/tours/')) return 'tour';
  if (path === '/blog/') return 'guide_list';
  if (path.startsWith('/blog/')) return 'guide';
  if (path.startsWith('/private-tours/')) return 'private_tour';
  if (path.startsWith('/booking/')) return 'booking';
  return 'info';
};
const contentGroup = contentGroupFor(window.location.pathname);
window.dataLayer.push({ content_group: contentGroup, page_type: contentGroup });

// Staff devices: open any page once with ?internal=1 to mark this browser, so GA4's
// "Internal Traffic" filter leaves it out even when the IP address changes.
// ?internal=0 removes the mark.
try {
  const flag = new URLSearchParams(window.location.search).get('internal');
  if (flag === '1') window.localStorage.setItem('folkpaths-internal', '1');
  if (flag === '0') window.localStorage.removeItem('folkpaths-internal');
  if (window.localStorage.getItem('folkpaths-internal') === '1') window.gtag?.('set', { traffic_type: 'internal' });
} catch {}

const consentBanner = document.querySelector('[data-consent-banner]');
const consentKey = 'folkpaths-consent-v1';
let tagsLoaded = false;
let analyticsConsentGranted = false;
let tourViewSent = false;

const emitTourView = () => {
  const view = document.querySelector('[data-tour-view]');
  if (!analyticsConsentGranted || !view || tourViewSent) return;
  tourViewSent = true;
  const price = Number(view.dataset.price || 0);
  window.dataLayer.push({
    event: 'view_item',
    ecommerce: {
      currency: view.dataset.currency || 'THB',
      value: price,
      items: [{
        item_id: view.dataset.product || 'unknown',
        item_name: view.dataset.productName || document.title,
        price,
        quantity: 1
      }]
    }
  });
};

const loadGoogleTags = () => {
  if (tagsLoaded) return;
  tagsLoaded = true;
  const script = document.createElement('script');
  script.async = true;
  script.src = 'https://www.googletagmanager.com/gtm.js?id=GTM-TGXT7KCT';
  document.head.append(script);
  window.dataLayer.push({ 'gtm.start': Date.now(), event: 'gtm.js' });
};

const applyConsent = (choice) => {
  const granted = choice === 'accepted';
  analyticsConsentGranted = granted;
  window.gtag?.('consent', 'update', {
    ad_storage: granted ? 'granted' : 'denied',
    analytics_storage: granted ? 'granted' : 'denied',
    ad_user_data: granted ? 'granted' : 'denied',
    ad_personalization: granted ? 'granted' : 'denied'
  });
  if (granted) loadGoogleTags();
  if (consentBanner) consentBanner.hidden = true;
  document.body.dataset.consentOpen = 'false';
  emitTourView();
};

let savedConsent = null;
try { savedConsent = window.localStorage.getItem(consentKey); } catch {}
if (savedConsent === 'accepted' || savedConsent === 'necessary') applyConsent(savedConsent);
else if (consentBanner) {
  consentBanner.hidden = false;
  document.body.dataset.consentOpen = 'true';
}

const saveConsent = (choice) => {
  try { window.localStorage.setItem(consentKey, choice); } catch {}
  applyConsent(choice);
};
consentBanner?.querySelector('[data-consent-accept]')?.addEventListener('click', () => saveConsent('accepted'));
consentBanner?.querySelector('[data-consent-reject]')?.addEventListener('click', () => saveConsent('necessary'));
document.querySelectorAll('[data-consent-reset]').forEach((button) => button.addEventListener('click', () => {
  try { window.localStorage.removeItem(consentKey); } catch {}
  if (consentBanner) {
    consentBanner.hidden = false;
    document.body.dataset.consentOpen = 'true';
    consentBanner.querySelector('[data-consent-accept]')?.focus();
  }
}));

const trackEvent = (name, parameters = {}) => {
  if (!analyticsConsentGranted) return;
  window.dataLayer.push({ event: name, ...parameters });
};

document.addEventListener('click', (event) => {
  const bookingLink = event.target.closest('[data-booking-event]');
  if (bookingLink) {
    const parameters = {
      tour_id: bookingLink.dataset.product || 'all-tours',
      item_id: bookingLink.dataset.product || 'all-tours',
      item_name: bookingLink.dataset.productName || bookingLink.textContent.trim(),
      value: Number(bookingLink.dataset.price || 0),
      currency: bookingLink.dataset.currency || 'THB',
      link_url: bookingLink.href,
      page_path: window.location.pathname
    };
    trackEvent('book_now_click', parameters);
    if (bookingLink.hostname?.endsWith('bokun.io') || bookingLink.dataset.src?.includes('bokun.io')) {
      trackEvent('begin_checkout', {
        tour_id: parameters.tour_id,
        link_url: parameters.link_url,
        page_path: parameters.page_path,
        ecommerce: {
          currency: parameters.currency,
          value: parameters.value,
          items: [{ item_id: parameters.item_id, item_name: parameters.item_name, price: parameters.value, quantity: 1 }]
        }
      });
    }
  }

  const tourLink = event.target.closest('[data-tour-select]');
  if (tourLink) trackEvent('tour_select', {
    tour_id: tourLink.dataset.product || 'unknown',
    item_id: tourLink.dataset.product || 'unknown',
    link_url: tourLink.href,
    page_path: window.location.pathname
  });

  const whatsappLink = event.target.closest('a[href*="wa.me/"]');
  if (whatsappLink) {
    const parameters = {
      link_url: whatsappLink.href,
      link_text: whatsappLink.textContent.trim(),
      page_path: window.location.pathname
    };
    trackEvent('whatsapp_click', parameters);
    if (/private tour/i.test(whatsappLink.href) || window.location.pathname === '/private-tours/') {
      trackEvent('private_tour_contact', parameters);
    }
  }

  const chatLink = event.target.closest('a[href^="https://m.me/"], a[href^="https://ig.me/"]');
  if (chatLink) trackEvent('chat_click', {
    link_url: chatLink.href,
    link_text: new URL(chatLink.href).hostname === 'm.me' ? 'Messenger' : 'Instagram',
    page_path: window.location.pathname
  });

  const contactLink = event.target.closest('a[href^="tel:"], a[href^="mailto:"]');
  if (contactLink) trackEvent(contactLink.href.startsWith('tel:') ? 'phone_click' : 'email_click', {
    link_url: contactLink.href,
    page_path: window.location.pathname
  });

  const link = event.target.closest('a[href]');
  if (!link || bookingLink || whatsappLink || chatLink || contactLink) return;
  let url;
  try { url = new URL(link.href, window.location.origin); } catch { return; }
  const host = url.hostname.replace(/^www\./, '');
  const linkParameters = {
    link_url: url.href,
    link_text: link.textContent.trim().slice(0, 100),
    page_path: window.location.pathname,
    content_group: contentGroup,
    tour_id: link.closest('[data-product]')?.dataset.product
      || document.querySelector('[data-tour-view]')?.dataset.product
      || 'none'
  };

  // Review requests (Google "write a review", Tripadvisor review form).
  if (link.matches('[data-review-link]') || /writereview|UserReviewEdit|g\.page\/r\//i.test(url.href)) {
    trackEvent('review_click', { ...linkParameters, platform: host.split('.')[0] });
    return;
  }

  // Meeting-point and other map links.
  if ((host.endsWith('google.com') && url.pathname.startsWith('/maps')) || host === 'maps.app.goo.gl' || host === 'goo.gl') {
    trackEvent('map_click', linkParameters);
    return;
  }

  // Visitors leaving for an OTA listing: bookings there never reach GA4.
  const otaPlatform = ['getyourguide', 'viator', 'tripadvisor', 'klook'].find((name) => host.includes(name));
  if (otaPlatform) {
    trackEvent('ota_click', { ...linkParameters, ota_platform: otaPlatform });
    return;
  }

  // Blog guides sending readers to a tour page.
  if (contentGroup === 'guide' && url.origin === window.location.origin && url.pathname.startsWith('/tours/')) {
    trackEvent('guide_to_tour_click', {
      ...linkParameters,
      guide_path: window.location.pathname,
      tour_path: url.pathname
    });
  }
});

};
if (window.fpReady) startSite();
else document.addEventListener('fp:ready', startSite, { once: true });
