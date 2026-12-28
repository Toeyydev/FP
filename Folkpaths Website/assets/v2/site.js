const TOURS = {"1136516": {"product": "temples-palace", "name": "Bangkok: Half-Day Guided: Grand Palace, Wat Pho & Wat Arun", "price": "700"}, "1187929": {"product": "chinatown-food", "name": "Bangkok Chinatown Street Food Tour at Night (10+ Tastings)", "price": "1300"}, "1222115": {"product": "wat-pho-wat-arun", "name": "Bangkok: Wat Pho & Wat Arun Guided Tour No Tickets Included", "price": "600"}, "1136605": {"product": "grand-palace", "name": "Bangkok’s Grand Palace & Wat Phra Kaew Guided Tour", "price": "550"}, "1136669": {"product": "wat-pho-evening-cats", "name": "Wat Pho Evening Visit with Temple Cats", "price": "1200"}, "1348039": {"product": "temples-chinatown", "name": "Bangkok Grand Palace, Wat Pho, Wat Arun & Chinatown Food Tour", "price": "1800"}};
const startSite = () => {
// Tag the rendered links the same way the previous pages did. Runs again when the
// page re-draws itself (tour filters), so new buttons keep their price and pop-up.
const tagLinks = () => {
  document.querySelectorAll('a[href*="widgets.bokun.io/online-sales/"]').forEach((a) => {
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

  const chatLink = event.target.closest('a[href^="https://m.me/"], a[href^="https://ig.me/"], a[href^="sms:"]');
  if (chatLink) trackEvent('chat_click', {
    link_url: chatLink.href,
    link_text: chatLink.protocol === 'sms:' ? 'iMessage' : chatLink.hostname === 'm.me' ? 'Messenger' : 'Instagram',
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

// Partnership enquiry (B2B). Kept apart from tour bookings: its own endpoint and
// its own generate_lead event, sent once and only after the office email went out.
const ENQUIRY_URL = 'https://ops.folkpaths.com/api/public/partner-enquiry';
const enquiryChecks = {
  company: (v) => v !== '',
  website: (v) => /^\S+\.\S{2,}$/.test(v),
  country: (v) => v !== '',
  email: (v) => /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v),
  requirements: (v) => v !== ''
};
const checkEnquiryField = (form, name) => {
  const input = form.elements[name];
  const ok = enquiryChecks[name](input.value.trim());
  input.setAttribute('aria-invalid', String(!ok));
  form.querySelector(`#pt-${name}-error`).hidden = ok;
  return ok;
};
document.addEventListener('input', (event) => {
  const input = event.target;
  const form = input.closest?.('[data-partner-form]');
  if (form && input.getAttribute('aria-invalid') === 'true' && enquiryChecks[input.name]) checkEnquiryField(form, input.name);
});
document.addEventListener('submit', async (event) => {
  const form = event.target.closest('[data-partner-form]');
  if (!form) return;
  event.preventDefault();
  const button = form.querySelector('[type="submit"]');
  if (button.disabled) return;
  const invalid = Object.keys(enquiryChecks).filter((name) => !checkEnquiryField(form, name));
  if (invalid.length) { form.elements[invalid[0]].focus(); return; }
  const data = Object.fromEntries(new FormData(form));
  ['utm_source', 'utm_medium', 'utm_campaign', 'utm_content'].forEach((name) => {
    const value = campaignParameters.get(name);
    if (value) data[name] = value.slice(0, 100);
  });
  const label = form.querySelector('[data-send-label]');
  const failed = form.querySelector('.pt-failed');
  failed.hidden = true;
  button.disabled = true;
  label.textContent = 'Sending…';
  try {
    const response = await fetch(ENQUIRY_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
      signal: AbortSignal.timeout?.(20000)
    });
    if (!response.ok) throw new Error('not_sent');
    const sent = form.parentElement.querySelector('.pt-sent');
    form.hidden = true;
    sent.hidden = false;
    sent.focus();
    trackEvent('generate_lead', { form_name: 'partner_enquiry', lead_type: 'b2b', lead_country: data.country, page_path: window.location.pathname });
  } catch {
    failed.hidden = false;
    button.disabled = false;
    label.textContent = 'Become a Partner';
  }
});

};
if (window.fpReady) startSite();
else document.addEventListener('fp:ready', startSite, { once: true });
