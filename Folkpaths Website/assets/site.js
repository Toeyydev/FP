const toggle = document.querySelector('[data-nav-toggle]');
const nav = document.querySelector('[data-primary-nav]');

if (toggle && nav) {
  toggle.addEventListener('click', () => {
    const open = nav.dataset.open !== 'true';
    nav.dataset.open = String(open);
    toggle.setAttribute('aria-expanded', String(open));
  });

  nav.addEventListener('click', (event) => {
    if (event.target.closest('a')) {
      nav.dataset.open = 'false';
      toggle.setAttribute('aria-expanded', 'false');
    }
  });
}

const campaignParameterNames = ['gclid', 'gbraid', 'wbraid', 'utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content', 'oppref'];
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
document.querySelectorAll('a[href^="/"], a[data-booking-event]').forEach(decorateCampaignLink);
document.querySelectorAll('[data-booking-event][data-src]').forEach((button) => {
  if (!campaignParameters.size) return;
  const url = new URL(button.dataset.src);
  campaignParameters.forEach((value, name) => url.searchParams.set(name, value));
  button.dataset.src = url.toString();
});

// Bókun checkout opens in a pop-up on this page instead of sending the visitor
// to widgets.bokun.io. Each link keeps its normal href, so if the Bókun script
// is blocked or fails to load the button still opens the hosted checkout.
// Runs after decorateCampaignLink so the ad parameters travel into the pop-up.
const bokunLinks = [...document.querySelectorAll('a[data-booking-event][href*="widgets.bokun.io/online-sales/"]')];
const bokunChannel = bokunLinks[0]?.href.match(/\/online-sales\/([0-9a-f-]{36})\//i)?.[1];
if (bokunChannel) {
  bokunLinks.forEach((link) => {
    const url = new URL(link.href);
    url.searchParams.set('partialView', '1');
    link.dataset.src = url.toString();
    link.classList.add('bokunButton');
  });
  const loader = document.createElement('script');
  loader.async = true;
  loader.src = `https://widgets.bokun.io/assets/javascripts/apps/build/BokunWidgetsLoader.js?bookingChannelUUID=${bokunChannel}`;
  document.head.append(loader);
}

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

// OpenAI (ChatGPT) Ads Measurement Pixel. Loads only after the visitor accepts
// analytics, like the Google tags. The pixel reads `oppref` from the URL, which
// campaignParameterNames keeps on internal links so attribution survives a click
// to another page before the visitor answers the consent banner.
const openAiPixelId = 'XSjYiQMkykEB5qrMS66H9A';
let openAiPixelLoaded = false;
const loadOpenAiPixel = () => {
  if (openAiPixelLoaded) return;
  openAiPixelLoaded = true;
  (function (w, d, s, u) {
    if (w.oaiq) return;
    const q = function () { q.q.push(arguments); };
    q.q = [];
    w.oaiq = q;
    const js = d.createElement(s);
    js.async = true;
    js.src = u;
    d.head.append(js);
  })(window, document, 'script', 'https://bzrcdn.openai.com/sdk/oaiq.min.js');
  window.oaiq('init', { pixelId: openAiPixelId });
  window.oaiq('measure', 'page_viewed', {
    type: 'contents',
    contents: [{ id: window.location.pathname, name: document.title, content_type: contentGroup }]
  });
  const view = document.querySelector('[data-tour-view]');
  if (view) {
    window.oaiq('measure', 'contents_viewed', {
      type: 'contents',
      contents: [{ id: view.dataset.product || 'unknown', name: view.dataset.productName || document.title, content_type: 'product' }]
    });
  }
};
// OpenAI amounts are integers in minor units (satang for THB), like cents in its USD examples.
const measureOpenAi = (name, data) => {
  if (!analyticsConsentGranted || !openAiPixelLoaded) return;
  window.oaiq?.('measure', name, data);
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
  if (granted) {
    loadGoogleTags();
    loadOpenAiPixel();
  }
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
      measureOpenAi('checkout_started', {
        type: 'contents',
        amount: Math.round(parameters.value * 100),
        currency: parameters.currency,
        contents: [{ id: parameters.item_id, name: parameters.item_name, content_type: 'product', quantity: 1 }]
      });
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

  const contactLink = event.target.closest('a[href^="tel:"], a[href^="mailto:"]');
  if (contactLink) trackEvent(contactLink.href.startsWith('tel:') ? 'phone_click' : 'email_click', {
    link_url: contactLink.href,
    page_path: window.location.pathname
  });

  const link = event.target.closest('a[href]');
  if (!link || bookingLink || whatsappLink || contactLink) return;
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

document.querySelectorAll('[data-hero-carousel]').forEach((carousel) => {
  const slides = [...carousel.querySelectorAll('[data-hero-slide]')];
  const previous = carousel.querySelector('[data-hero-prev]');
  const next = carousel.querySelector('[data-hero-next]');
  const toggleAutoplay = carousel.querySelector('[data-hero-toggle]');
  const position = carousel.querySelector('[data-hero-position]');
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  const narrowViewport = window.matchMedia('(max-width: 56rem)');
  let index = 0;
  let timer;
  let manuallyPaused = false;
  let interactionPaused = false;

  if (narrowViewport.matches) {
    manuallyPaused = true;
    toggleAutoplay.textContent = 'Play';
    toggleAutoplay.setAttribute('aria-pressed', 'true');
    toggleAutoplay.setAttribute('aria-label', 'Play automatic photo rotation');
  } else {
    slides.forEach((slide) => { slide.hidden = false; });
  }

  const show = (nextIndex) => {
    index = (nextIndex + slides.length) % slides.length;
    slides.forEach((slide, slideIndex) => {
      const active = slideIndex === index;
      slide.dataset.active = String(active);
      slide.setAttribute('aria-hidden', String(!active));
      if (narrowViewport.matches) slide.hidden = !active;
    });
    if (position) position.textContent = `${index + 1} / ${slides.length}`;
  };

  const stop = () => window.clearInterval(timer);
  const start = () => {
    stop();
    if (manuallyPaused || interactionPaused || reducedMotion.matches || document.hidden) return;
    timer = window.setInterval(() => show(index + 1), 5500);
  };

  previous?.addEventListener('click', () => { show(index - 1); start(); });
  next?.addEventListener('click', () => { show(index + 1); start(); });
  toggleAutoplay?.addEventListener('click', () => {
    manuallyPaused = !manuallyPaused;
    toggleAutoplay.textContent = manuallyPaused ? 'Play' : 'Pause';
    toggleAutoplay.setAttribute('aria-pressed', String(manuallyPaused));
    toggleAutoplay.setAttribute('aria-label', manuallyPaused ? 'Play automatic photo rotation' : 'Pause automatic photo rotation');
    start();
  });
  carousel.addEventListener('pointerenter', () => { interactionPaused = true; stop(); });
  carousel.addEventListener('pointerleave', () => { interactionPaused = false; start(); });
  carousel.addEventListener('focusin', () => { interactionPaused = true; stop(); });
  carousel.addEventListener('focusout', (event) => { if (!carousel.contains(event.relatedTarget)) { interactionPaused = false; start(); } });
  document.addEventListener('visibilitychange', start);
  reducedMotion.addEventListener?.('change', start);
  start();
});

document.querySelectorAll('[data-review-carousel]').forEach((carousel) => {
  const track = carousel.querySelector('[data-review-track]');
  const slides = [...carousel.querySelectorAll('[data-review-slide]')];
  const previous = carousel.querySelector('[data-review-prev]');
  const next = carousel.querySelector('[data-review-next]');
  const toggleAutoplay = carousel.querySelector('[data-review-toggle]');
  const position = carousel.querySelector('[data-review-position]');
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  let index = 0;
  let timer;
  let manuallyPaused = false;

  const show = (nextIndex, behavior = 'smooth') => {
    index = (nextIndex + slides.length) % slides.length;
    track.scrollTo({ left: slides[index].offsetLeft - track.offsetLeft, behavior: reducedMotion.matches ? 'auto' : behavior });
    if (position) position.textContent = `${index + 1} / ${slides.length}`;
  };

  const stop = () => window.clearInterval(timer);
  const start = () => {
    stop();
    if (manuallyPaused || reducedMotion.matches || document.hidden) return;
    timer = window.setInterval(() => show(index + 1), 6000);
  };

  previous?.addEventListener('click', () => { show(index - 1); start(); });
  next?.addEventListener('click', () => { show(index + 1); start(); });
  toggleAutoplay?.addEventListener('click', () => {
    manuallyPaused = !manuallyPaused;
    toggleAutoplay.textContent = manuallyPaused ? 'Play' : 'Pause';
    toggleAutoplay.setAttribute('aria-pressed', String(manuallyPaused));
    toggleAutoplay.setAttribute('aria-label', manuallyPaused ? 'Play automatic review rotation' : 'Pause automatic review rotation');
    start();
  });
  track?.addEventListener('keydown', (event) => {
    if (event.key === 'ArrowLeft') { event.preventDefault(); show(index - 1); start(); }
    if (event.key === 'ArrowRight') { event.preventDefault(); show(index + 1); start(); }
  });
  carousel.addEventListener('pointerenter', stop);
  carousel.addEventListener('pointerleave', start);
  carousel.addEventListener('focusin', stop);
  carousel.addEventListener('focusout', (event) => { if (!carousel.contains(event.relatedTarget)) start(); });
  document.addEventListener('visibilitychange', start);
  reducedMotion.addEventListener?.('change', start);
  start();
});

const communityReviews = document.querySelector('[data-published-reviews]');
if (communityReviews) {
  const escapeText = (value) => String(value ?? '').replace(/[&<>"']/g, (character) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]);
  fetch('/api/reviews', { headers: { Accept: 'application/json' } })
    .then((response) => response.ok ? response.json() : Promise.reject(new Error('Reviews unavailable')))
    .then(({ reviews = [] }) => {
      if (!reviews.length) {
        communityReviews.innerHTML = '<p class="empty-reviews">No direct-booking reviews have been published yet.</p>';
        return;
      }
      communityReviews.innerHTML = reviews.map((review) => `<article class="community-review-card"><div class="review-source"><strong>Verified direct booking</strong><span aria-label="Rated ${review.rating} out of 5">${review.rating} / 5</span></div><blockquote><p>${escapeText(review.reviewText)}</p></blockquote><p class="review-meta">${escapeText(review.displayName)} · ${escapeText(review.tourName)} · ${escapeText(review.tourMonth)}</p></article>`).join('');
      const schema = {
        '@context': 'https://schema.org',
        '@graph': reviews.map((review) => ({
          '@type': 'Review',
          itemReviewed: { '@type': 'TouristTrip', name: review.tourName },
          author: { '@type': 'Person', name: review.displayName },
          datePublished: review.publishedAt,
          reviewBody: review.reviewText,
          reviewRating: { '@type': 'Rating', ratingValue: review.rating, bestRating: 5, worstRating: 1 }
        }))
      };
      const script = document.createElement('script');
      script.type = 'application/ld+json';
      script.textContent = JSON.stringify(schema).replaceAll('<', '\\u003c');
      document.head.append(script);
    })
    .catch(() => { communityReviews.innerHTML = '<p class="empty-reviews">Verified reviews cannot be loaded right now. Please try again later.</p>'; });
}

document.querySelectorAll('[data-review-form]').forEach((form) => {
  const verifyPanel = form.querySelector('[data-review-verify]');
  const composePanel = form.querySelector('[data-review-compose]');
  const status = form.querySelector('[data-review-status]');
  let verificationToken = '';
  let turnstileToken = '';
  const turnstileSiteKey = document.documentElement.dataset.turnstileSiteKey;
  const turnstileContainer = form.querySelector('[data-turnstile-container]');

  if (turnstileSiteKey && turnstileContainer) {
    const script = document.createElement('script');
    script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
    script.async = true;
    script.defer = true;
    script.addEventListener('load', () => window.turnstile?.render(turnstileContainer, { sitekey: turnstileSiteKey, callback: (token) => { turnstileToken = token; }, 'expired-callback': () => { turnstileToken = ''; } }));
    document.head.append(script);
  }

  const setBusy = (busy) => {
    form.setAttribute('aria-busy', String(busy));
    form.querySelectorAll('button').forEach((button) => { button.disabled = busy; });
  };
  const showStatus = (message, isError = false) => {
    status.textContent = message;
    status.dataset.error = String(isError);
  };

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (!form.reportValidity()) return;
    setBusy(true);
    showStatus(form.dataset.step === 'verify' ? 'Checking your booking securely…' : 'Sending your review for moderation…');
    try {
      if (form.dataset.step === 'verify') {
        const response = await fetch('/api/reviews/verify', {
          method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify({ bookingCode: form.elements.bookingCode.value, email: form.elements.email.value, turnstileToken })
        });
        const result = await response.json();
        if (!response.ok || !result.verificationToken) throw new Error(result.message || 'We could not verify those details. Check the complete code and booking email, then try again after the tour.');
        verificationToken = result.verificationToken;
        form.dataset.step = 'compose';
        verifyPanel.hidden = true;
        composePanel.hidden = false;
        showStatus(`Booking verified for ${result.tourName}. Your booking details will stay private.`);
        form.elements.displayName.focus();
      } else {
        const response = await fetch('/api/reviews', {
          method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify({
            verificationToken,
            displayName: form.elements.displayName.value,
            rating: Number(form.elements.rating.value),
            reviewText: form.elements.reviewText.value,
            displayConsent: form.elements.displayConsent.checked
          })
        });
        const result = await response.json();
        if (!response.ok) throw new Error(result.message || 'The review could not be submitted. Please try again.');
        composePanel.hidden = true;
        showStatus('Thank you. Your review was received and is awaiting moderation before publication.');
      }
    } catch (error) {
      showStatus(error.message || 'Something went wrong. Please try again.', true);
    } finally {
      setBusy(false);
    }
  });
});

// Typical Bangkok conditions by month from long-term climate averages. This is
// static guidance, not a forecast, so it needs no third-party weather service.
const bangkokWeather = [
  { low: 22, high: 32, rain: 'little rain', tip: 'Cool season and the most comfortable month for walking.' },
  { low: 24, high: 33, rain: 'little rain', tip: 'Dry and warm, with pleasant mornings.' },
  { low: 26, high: 34, rain: 'occasional showers', tip: 'The hot season begins, so bring water and a hat.' },
  { low: 27, high: 35, rain: 'occasional storms', tip: 'The hottest month. Morning tours are the coolest choice.' },
  { low: 27, high: 34, rain: 'rain becoming frequent', tip: 'Hot and humid, with afternoon storms starting.' },
  { low: 27, high: 33, rain: 'frequent showers', tip: 'Rainy season. Showers are usually short, often in the afternoon.' },
  { low: 26, high: 33, rain: 'frequent showers', tip: 'Rainy season. Carry an umbrella; showers usually pass quickly.' },
  { low: 26, high: 32, rain: 'frequent showers', tip: 'Rainy season. Carry an umbrella; showers usually pass quickly.' },
  { low: 25, high: 32, rain: 'the wettest month', tip: 'Carry an umbrella. Tours continue in light rain.' },
  { low: 25, high: 32, rain: 'frequent showers', tip: 'Rain usually eases toward the end of the month.' },
  { low: 24, high: 32, rain: 'little rain', tip: 'The cool, dry season begins.' },
  { low: 22, high: 31, rain: 'little rain', tip: 'Cool, dry, and peak season, so book early.' }
];

document.querySelectorAll('[data-weather-note]').forEach((note) => {
  const now = new Date();
  const month = Number(new Intl.DateTimeFormat('en', { month: 'numeric', timeZone: 'Asia/Bangkok' }).format(now)) - 1;
  const monthName = new Intl.DateTimeFormat('en', { month: 'long', timeZone: 'Asia/Bangkok' }).format(now);
  const weather = bangkokWeather[month];
  if (!weather) return;
  note.querySelector('[data-weather-title]').textContent = `Bangkok in ${monthName}`;
  note.querySelector('[data-weather-text]').textContent = `Usually ${weather.low}–${weather.high}°C with ${weather.rain}. ${weather.tip}`;
});

// The Tripadvisor rating is refreshed daily by the tripadvisor-rating GitHub
// workflow into /data/ratings.json. The built page already shows the last known
// numbers, so a failed or missing fetch simply leaves them in place.
const tripadvisorTargets = document.querySelectorAll('[data-tripadvisor-rating]');
if (tripadvisorTargets.length) {
  fetch('/data/ratings.json', { cache: 'no-cache' })
    .then((response) => (response.ok ? response.json() : null))
    .then((ratings) => {
      const rating = ratings?.tripadvisor;
      if (!rating || !(rating.value >= 1 && rating.value <= 5) || !(rating.count > 0)) return;
      tripadvisorTargets.forEach((target) => {
        target.querySelector('[data-rating-value]').textContent = `${rating.value.toFixed(1)}/5 ★`;
        const count = target.querySelector('[data-rating-count]');
        count.value = String(rating.count);
        count.textContent = rating.count.toLocaleString('en-US');
      });
    })
    .catch(() => {});
}

// Floating "Chat with us" button: WhatsApp, Messenger and Instagram DMs.
// Messenger and Instagram messages arrive in the Meta Business Suite inbox.
(() => {
  if (document.querySelector('[data-chat-widget]')) return;
  const icon = (path) => `<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true" focusable="false"><path fill="currentColor" d="${path}"/></svg>`;
  const channels = [
    { platform: 'whatsapp', label: 'WhatsApp', note: '+66 63 858 1555', href: 'https://wa.me/66638581555?text=' + encodeURIComponent('Hello Folkpaths, I have a question about your tours.'), path: 'M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51-.173-.008-.371-.01-.57-.01-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347m-5.421 7.403h-.004a9.87 9.87 0 01-5.031-1.378l-.361-.214-3.741.982.998-3.648-.235-.374a9.86 9.86 0 01-1.51-5.26c.001-5.45 4.436-9.884 9.888-9.884 2.64 0 5.122 1.03 6.988 2.898a9.825 9.825 0 012.893 6.994c-.003 5.45-4.437 9.884-9.885 9.884m8.413-18.297A11.815 11.815 0 0012.05 0C5.495 0 .16 5.335.157 11.892c0 2.096.547 4.142 1.588 5.945L.057 24l6.305-1.654a11.882 11.882 0 005.683 1.448h.005c6.554 0 11.89-5.335 11.893-11.893a11.821 11.821 0 00-3.48-8.413Z' },
    { platform: 'messenger', label: 'Messenger', note: 'Facebook', href: 'https://m.me/61585673884335', path: 'M12 0C5.24 0 0 4.952 0 11.64c0 3.499 1.434 6.521 3.769 8.61a.96.96 0 0 1 .323.683l.065 2.135a.96.96 0 0 0 1.347.85l2.381-1.053a.96.96 0 0 1 .641-.046A13 13 0 0 0 12 23.28c6.76 0 12-4.952 12-11.64S18.76 0 12 0m6.806 7.44c.522-.03.971.567.63 1.094l-4.178 6.457a.707.707 0 0 1-.977.208l-3.87-2.504a.44.44 0 0 0-.49.007l-4.363 3.01c-.637.438-1.415-.317-.995-.966l4.179-6.457a.706.706 0 0 1 .977-.21l3.87 2.505c.15.097.344.094.491-.007l4.362-3.008a.7.7 0 0 1 .364-.13' },
    { platform: 'instagram', label: 'Instagram', note: '@folkpathsbangkok', href: 'https://ig.me/m/folkpathsbangkok', path: 'M7.0301.084c-1.2768.0602-2.1487.264-2.911.5634-.7888.3075-1.4575.72-2.1228 1.3877-.6652.6677-1.075 1.3368-1.3802 2.127-.2954.7638-.4956 1.6365-.552 2.914-.0564 1.2775-.0689 1.6882-.0626 4.947.0062 3.2586.0206 3.6671.0825 4.9473.061 1.2765.264 2.1482.5635 2.9107.308.7889.72 1.4573 1.388 2.1228.6679.6655 1.3365 1.0743 2.1285 1.38.7632.295 1.6361.4961 2.9134.552 1.2773.056 1.6884.069 4.9462.0627 3.2578-.0062 3.668-.0207 4.9478-.0814 1.28-.0607 2.147-.2652 2.9098-.5633.7889-.3086 1.4578-.72 2.1228-1.3881.665-.6682 1.0745-1.3378 1.3795-2.1284.2957-.7632.4966-1.636.552-2.9124.056-1.2809.0692-1.6898.063-4.948-.0063-3.2583-.021-3.6668-.0817-4.9465-.0607-1.2797-.264-2.1487-.5633-2.9117-.3084-.7889-.72-1.4568-1.3876-2.1228C21.2982 1.33 20.628.9208 19.8378.6165 19.074.321 18.2017.1197 16.9244.0645 15.6471.0093 15.236-.005 11.977.0014 8.718.0076 8.31.0215 7.0301.0839m.1402 21.6932c-1.17-.0509-1.8053-.2453-2.2287-.408-.5606-.216-.96-.4771-1.3819-.895-.422-.4178-.6811-.8186-.9-1.378-.1644-.4234-.3624-1.058-.4171-2.228-.0595-1.2645-.072-1.6442-.079-4.848-.007-3.2037.0053-3.583.0607-4.848.05-1.169.2456-1.805.408-2.2282.216-.5613.4762-.96.895-1.3816.4188-.4217.8184-.6814 1.3783-.9003.423-.1651 1.0575-.3614 2.227-.4171 1.2655-.06 1.6447-.072 4.848-.079 3.2033-.007 3.5835.005 4.8495.0608 1.169.0508 1.8053.2445 2.228.408.5608.216.96.4754 1.3816.895.4217.4194.6816.8176.9005 1.3787.1653.4217.3617 1.056.4169 2.2263.0602 1.2655.0739 1.645.0796 4.848.0058 3.203-.0055 3.5834-.061 4.848-.051 1.17-.245 1.8055-.408 2.2294-.216.5604-.4763.96-.8954 1.3814-.419.4215-.8181.6811-1.3783.9-.4224.1649-1.0577.3617-2.2262.4174-1.2656.0595-1.6448.072-4.8493.079-3.2045.007-3.5825-.006-4.848-.0608M16.953 5.5864A1.44 1.44 0 1 0 18.39 4.144a1.44 1.44 0 0 0-1.437 1.4424M5.8385 12.012c.0067 3.4032 2.7706 6.1557 6.173 6.1493 3.4026-.0065 6.157-2.7701 6.1506-6.1733-.0065-3.4032-2.771-6.1565-6.174-6.1498-3.403.0067-6.156 2.771-6.1496 6.1738M8 12.0077a4 4 0 1 1 4.008 3.9921A3.9996 3.9996 0 0 1 8 12.0077' }
  ];
  const widget = document.createElement('div');
  widget.className = 'chat-widget';
  widget.dataset.chatWidget = '';
  widget.innerHTML = `
    <div class="chat-panel" id="chat-panel" hidden>
      <p class="chat-panel-title">Message us</p>
      <p class="chat-panel-note">Questions about a tour, a date or a private route? Pick an app.</p>
      <ul>${channels.map((c) => `<li><a class="chat-link chat-link--${c.platform}" href="${c.href}" target="_blank" rel="noopener" data-chat-platform="${c.platform}">${icon(c.path)}<span><strong>${c.label}</strong><small>${c.note}</small></span></a></li>`).join('')}</ul>
    </div>
    <button class="chat-launcher" type="button" aria-expanded="false" aria-controls="chat-panel">${icon(channels[0].path)}<span>Chat with us</span></button>`;
  document.body.append(widget);
  const launcher = widget.querySelector('.chat-launcher');
  const panel = widget.querySelector('.chat-panel');
  const setOpen = (open) => {
    panel.hidden = !open;
    launcher.setAttribute('aria-expanded', String(open));
    widget.dataset.open = String(open);
    if (open) trackEvent('chat_open', { page_path: window.location.pathname, content_group: contentGroup });
  };
  launcher.addEventListener('click', () => setOpen(panel.hidden));
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && !panel.hidden) { setOpen(false); launcher.focus(); }
  });
  document.addEventListener('click', (event) => {
    if (!panel.hidden && !widget.contains(event.target)) setOpen(false);
  });
  panel.addEventListener('click', (event) => {
    const link = event.target.closest('[data-chat-platform]');
    if (!link || link.dataset.chatPlatform === 'whatsapp') return; // WhatsApp is tracked as whatsapp_click above.
    trackEvent('chat_click', {
      platform: link.dataset.chatPlatform,
      link_url: link.href,
      page_path: window.location.pathname,
      content_group: contentGroup
    });
  });
})();
