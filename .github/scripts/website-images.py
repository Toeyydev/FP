"""Makes the small copies of the website photos and points every page at them.

Run from the repo root after adding or replacing a photo:
    python3 .github/scripts/website-images.py
Needs: pip install pillow playwright. Originals are never changed. A photo that has
no small copies (or whose ?v= changed) simply shows its original.
"""
import glob, hashlib, json, os, re, sys
from PIL import Image, ImageOps
from playwright.sync_api import sync_playwright

ROOT = 'Folkpaths Website'
WIDTHS = (320, 480, 640, 800, 1080, 1400)
JS = f'{ROOT}/assets/v2/folkpaths.js'
OUT = f'{ROOT}/assets/v2/r'
js = open(JS, encoding='utf8').read()
css = open(JS[:-2] + 'css', encoding='utf8').read()
urls = set(re.findall(r'(/assets/(?:v2|tours)/[^"\'?)\s\\]+\.(?:jpe?g|png|webp)(?:\?v=[\w.-]+)?)', js))
pages = sorted(glob.glob(f'{ROOT}/**/*.html', recursive=True))
for p in pages:
    urls |= set(re.findall(r'<img[^>]*\ssrc="(/assets/(?:v2|tours)/[^"]+\.(?:jpe?g|png|webp)(?:\?v=[\w.-]+)?)"', open(p, encoding='utf8').read()))
used = set(re.findall(r'/assets/v2/r/[^)]+\.webp', css))
os.makedirs(OUT, exist_ok=True)
manifest, keep = {}, set()
for u in sorted(urls):
    if '/v2/r/' in u: continue
    path = ROOT + u.split('?')[0]
    if not os.path.exists(path): print('missing', u); continue
    raw = open(path, 'rb').read()
    im = ImageOps.exif_transpose(Image.open(path))
    alpha = im.mode in ('RGBA', 'LA', 'P')
    im = im.convert('RGBA' if alpha else 'RGB')
    if im.width < 200 or 'badge' in path or 'favicon' in path: continue
    widths = [w for w in ((160,) if alpha else WIDTHS) if w < im.width * .92]
    if not alpha: widths.append(min(im.width, 1400))
    widths = sorted(set(widths))
    stem = os.path.splitext(os.path.basename(path))[0] + '-' + hashlib.sha1(raw + b'q80').hexdigest()[:6]
    done = []
    for w in widths:
        f = f'{OUT}/{stem}-{w}.webp'
        if not os.path.exists(f):
            im.resize((w, round(im.height * w / im.width)), Image.LANCZOS).save(f, 'WEBP', quality=80, method=6)
        if os.path.getsize(f) >= len(raw) * .95: os.remove(f); continue
        keep.add(f); done.append(w)
    if done: manifest[u] = [stem, *done]
for f in glob.glob(f'{OUT}/*.webp'):
    if f not in keep and f[len(ROOT):] not in used: os.remove(f)
js, n = re.subn(r'const small=\{.*\}\n', lambda m: 'const small=' + json.dumps(manifest, separators=(',', ':')) + '\n', js, count=1)
assert n == 1, 'small= line not found'
open(JS, 'w', encoding='utf8').write(js)

tuner = js.split('/* images:start */')[1].split('/* images:end */')[0]
with sync_playwright() as p:
    page = p.chromium.launch().new_page()
    for path in pages:
        html = open(path, encoding='utf8').read()
        tags = re.findall(r'<img\b[^>]*>', html)
        if not tags or 'id="fn-page"' not in html: continue
        new = page.evaluate('([h,t])=>{const tune=new Function(t+";return tune")();const d=new DOMParser().parseFromString(h,"text/html");const n=d.querySelectorAll("img").length;for(const i of d.querySelectorAll("img")){i.removeAttribute("srcset");i.removeAttribute("sizes");if(i.dataset.src){i.setAttribute("src",i.dataset.src);delete i.dataset.src;delete i.dataset.sizes}}tune(d);return [...d.querySelectorAll("img")].map(i=>i.outerHTML)}', [html, tuner])
        if len(new) != len(tags): sys.exit(f'{path}: {len(tags)} images in file, {len(new)} parsed')
        it = iter(new)
        open(path, 'w', encoding='utf8').write(re.sub(r'<img\b[^>]*>', lambda m: next(it), html))
print(len(manifest), 'photos,', len(keep), 'small copies,', sum(map(os.path.getsize, keep)) // 1024, 'KB on disk')
